//! Stream a single render's registered assets to its headless browser.

use serde::Deserialize;
use std::{
    collections::HashMap,
    fs::File,
    io::{self, BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    path::PathBuf,
    thread,
    time::Duration,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const HEADER_BYTES: u64 = 16 * 1024;
const CONNECTIONS: usize = 8;

#[derive(Deserialize)]
struct Manifest {
    token: String,
    files: HashMap<String, PathBuf>,
    oidn: Option<Denoise>,
}

#[derive(Deserialize)]
struct Denoise {
    width: usize,
    height: usize,
    cpu: bool,
    #[serde(skip)]
    started: std::sync::atomic::AtomicBool,
}

fn content_type(url: &str) -> Option<&'static str> {
    let name = url.strip_prefix("/input/")?;
    if name == "model.glb" {
        return Some("model/gltf-binary");
    }
    let stem = name.strip_suffix(".png")?;
    (!stem.is_empty()
        && stem
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'))
    .then_some("image/png")
}

fn send_status(stream: &mut TcpStream, status: &str) -> io::Result<()> {
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    )
}

fn serve(mut stream: TcpStream, host: &str, manifest: &Manifest) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_secs(30)))?;
    let mut message = Vec::new();
    let mut reader = BufReader::new(&mut stream);
    let mut header = (&mut reader).take(HEADER_BYTES);
    loop {
        let start = message.len();
        if header.read_until(b'\n', &mut message)? == 0 {
            return Ok(());
        }
        if &message[start..] == b"\r\n" {
            break;
        }
    }

    let mut headers = [httparse::EMPTY_HEADER; 64];
    let mut request = httparse::Request::new(&mut headers);
    if !matches!(request.parse(&message), Ok(httparse::Status::Complete(_))) {
        return send_status(&mut stream, "400 Bad Request");
    }
    let has_header = |name: &str, value: &str| {
        request.headers.iter().any(|header| {
            header.name.eq_ignore_ascii_case(name) && header.value == value.as_bytes()
        })
    };
    if !has_header("host", host) || !has_header("x-arachne-render-key", &manifest.token) {
        return send_status(&mut stream, "403 Forbidden");
    }
    if request.method == Some("POST") && request.path == Some("/denoise-oidn") {
        if let Some(config) = &manifest.oidn {
            let size = config.width * config.height * 16;
            if !has_header("content-length", &size.to_string())
                || config
                    .started
                    .swap(true, std::sync::atomic::Ordering::Relaxed)
            {
                return send_status(&mut stream, "400 Bad Request");
            }
            let mut pixels = vec![0; size];
            reader.read_exact(&mut pixels)?;
            let mut run = |bytes: &mut [u8], cpu| {
                crate::oidn::denoise(
                    bytes,
                    config.width,
                    config.height,
                    cpu,
                    |output| -> io::Result<()> {
                        write!(stream,"HTTP/1.1 200 OK\r\nContent-Length: {size}\r\nContent-Type: application/octet-stream\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n")?;
                        stream.write_all(output)
                    },
                )
            };
            // Never retry a network failure after sending response headers.
            return match run(&mut pixels, config.cpu).or_else(|error| {
                if config.cpu {
                    Err(error)
                } else {
                    run(&mut pixels, true)
                }
            }) {
                Ok(sent) => sent,
                Err(error) => {
                    let text = format!("OIDN 降噪失败：{error}");
                    write!(stream,"HTTP/1.1 500 Internal Server Error\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",text.len())
                }
            };
        }
    }
    if request.method != Some("GET") {
        return send_status(&mut stream, "405 Method Not Allowed");
    }
    let route = request.path.unwrap_or_default();
    let Some(path) = manifest.files.get(route) else {
        return send_status(&mut stream, "404 Not Found");
    };
    let file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return send_status(&mut stream, "404 Not Found");
        }
        Err(_) => return send_status(&mut stream, "500 Internal Server Error"),
    };
    let Ok(metadata) = file.metadata() else {
        return send_status(&mut stream, "500 Internal Server Error");
    };
    if !metadata.is_file() {
        return send_status(&mut stream, "404 Not Found");
    }
    let size = metadata.len();
    let media = content_type(route).expect("checked when reading the manifest");
    write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Length: {size}\r\nContent-Type: {media}\r\n\
         Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n"
    )?;
    io::copy(&mut file.take(size), &mut stream)?;
    Ok(())
}

pub(crate) fn run() -> Result<()> {
    let mut request = String::new();
    io::stdin().lock().read_line(&mut request)?;
    let manifest: Manifest = serde_json::from_str(&request)?;
    if let Some(config) = &manifest.oidn {
        if !(1..=8192).contains(&config.width) || !(1..=8192).contains(&config.height) {
            return Err("降噪尺寸无效".into());
        }
        if !crate::oidn::library_path()?.is_file() {
            return Err("未安装 OIDN，请运行 npm run install:oidn 或关闭出图 AI 降噪".into());
        }
    }
    if manifest.token.len() != 64
        || !manifest.token.bytes().all(|byte| byte.is_ascii_hexdigit())
        || manifest
            .files
            .iter()
            .any(|(url, path)| content_type(url).is_none() || !path.is_absolute())
    {
        return Err("渲染输入清单无效".into());
    }

    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let address = listener.local_addr()?;
    // The parent leaves stdin open while this render owns the listener.
    crate::watch_owner();
    {
        let mut ready = io::stdout().lock();
        writeln!(ready, "{}", address.port())?;
        ready.flush()?;
    }
    let host = address.to_string();
    // Accept only when a worker is free. Bursts wait in the TCP backlog
    // instead of losing an already accepted texture request at the limit.
    thread::scope(|scope| {
        for _ in 0..CONNECTIONS {
            scope.spawn(|| {
                for stream in listener.incoming() {
                    match stream {
                        Ok(stream) => {
                            // The browser may cancel an individual transfer.
                            let _ = serve(stream, &host, &manifest);
                        }
                        // A disconnected client must not terminate the entire job.
                        Err(_) => thread::sleep(Duration::from_millis(50)),
                    }
                }
            });
        }
    });
    Ok(())
}
