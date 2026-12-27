use crate::upload_body::{UploadResult, has_more};
use futures_util::stream::poll_fn;
use multer::Multipart;
use serde::Serialize;
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::task::Poll;

const CHUNK_BYTES: usize = 64 * 1024;
const MAX_BYTES_WITHOUT_PROGRESS: usize = 4 * CHUNK_BYTES;

#[derive(Serialize)]
struct Upload {
    name: String,
    bytes: usize,
}

struct Group<'a> {
    field: &'a str,
    prefix: &'a str,
    limit: usize,
    files: Vec<Option<Upload>>,
}

impl<'a> Group<'a> {
    fn new(field: &'a str, prefix: &'a str, limit: usize) -> Self {
        Self {
            field,
            prefix,
            limit,
            files: Vec::new(),
        }
    }

    fn push(
        &mut self,
        directory: &Path,
        name: Option<&str>,
    ) -> io::Result<Option<(File, &mut Upload)>> {
        let index = self.files.len();
        if index > self.limit {
            return Ok(None);
        }
        let Some(name) = name.filter(|name| !name.is_empty() && index < self.limit) else {
            self.files.push(None);
            return Ok(None);
        };
        // Browser form-data escapes these characters inside the filename parameter.
        let name = name
            .replace("%22", "\"")
            .replace("%0D", "\r")
            .replace("%0d", "\r")
            .replace("%0A", "\n")
            .replace("%0a", "\n");
        let relative = if self.field == "model" {
            self.prefix.to_owned()
        } else {
            format!("{}{index}", self.prefix)
        };
        let file = File::create_new(directory.join(relative))?;
        self.files.push(None);
        Ok(Some((
            file,
            self.files[index].insert(Upload { name, bytes: 0 }),
        )))
    }
}

async fn stage(
    directory: &Path,
    content_type: &str,
    groups: &mut [Group<'_>],
    input: &mut (impl Read + Send),
) -> io::Result<bool> {
    let Ok(boundary) = multer::parse_boundary(content_type) else {
        return Ok(false);
    };
    let unprocessed = AtomicUsize::new(0);
    let mut pause = false;
    let chunks = poll_fn(|cx| {
        // Multer reads until Pending. Give it a chance to consume each block first.
        pause = !pause;
        if !pause {
            cx.waker().wake_by_ref();
            return Poll::Pending;
        }
        // Bound an unterminated preamble or field header as well as file data.
        if unprocessed.load(Relaxed) >= MAX_BYTES_WITHOUT_PROGRESS {
            return Poll::Ready(Some(Err(io::Error::from(io::ErrorKind::InvalidData))));
        }
        let mut bytes = vec![0; CHUNK_BYTES];
        match input.read(&mut bytes) {
            Ok(0) => Poll::Ready(None),
            Ok(count) => {
                unprocessed.fetch_add(count, Relaxed);
                bytes.truncate(count);
                Poll::Ready(Some(Ok(bytes)))
            }
            Err(error) => Poll::Ready(Some(Err(error))),
        }
    });
    let mut multipart = Multipart::new(chunks, boundary);
    loop {
        unprocessed.store(0, Relaxed);
        let mut field = match multipart.next_field().await {
            Ok(Some(field)) => field,
            Ok(None) => return Ok(true),
            Err(_) => return Ok(false),
        };
        let group = groups
            .iter_mut()
            .find(|group| field.name() == Some(group.field));
        let mut file = match group {
            Some(group) => group.push(directory, field.file_name())?,
            None => None,
        };
        loop {
            unprocessed.store(0, Relaxed);
            let bytes = match field.chunk().await {
                Ok(Some(bytes)) => bytes,
                Ok(None) => break,
                Err(_) => return Ok(false),
            };
            if let Some((output, upload)) = &mut file {
                output.write_all(&bytes)?;
                upload.bytes += bytes.len();
            }
        }
    }
}

pub fn run(
    directory: &Path,
    content_type: &str,
    kind: &str,
    limit: usize,
    max_bytes: u64,
    input: &mut (impl Read + Send),
    output: impl Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut groups = match kind {
        "mmd" => vec![
            Group::new("model", "model.pmx", 1),
            Group::new("motion", "motion-", 1),
            Group::new("pose", "pose-", 1),
            Group::new("camera", "camera-", 1),
            Group::new("sound", "sound-", 1),
            Group::new("audio", "audio-", 1),
            Group::new("attachment", "attachment-", limit),
        ],
        "projection" => vec![Group::new("model", "detail.glb", 1),Group::new("cage","cage-",1)],
        "gltf" => vec![
            Group::new("model", "incoming.gltf", 1),
            Group::new("attachment", "attachment-", limit),
        ],
        "obj" => vec![
            Group::new("model", "incoming.obj", 1),
            Group::new("attachment", "attachment-", limit),
        ],
        "material" => vec![Group::new("image", "source-", limit)],
        _ => return Err("未知的上传用途".into()),
    };
    let mut body = input.take(max_bytes);
    let staged = futures_executor::block_on(stage(directory, content_type, &mut groups, &mut body));
    // Count the entire HTTP body, including any epilogue the parser did not consume.
    io::copy(&mut body, &mut io::sink())?;
    let result = if has_more(body)? {
        UploadResult::TooLarge
    } else if staged? {
        let value = groups
            .into_iter()
            .map(|group| (group.field, group.files))
            .collect::<std::collections::BTreeMap<_, _>>();
        UploadResult::Ready { value }
    } else {
        UploadResult::Invalid
    };
    serde_json::to_writer(output, &result)?;
    Ok(())
}
