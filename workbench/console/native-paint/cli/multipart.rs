//! Stream only files explicitly supplied by the caller.
use std::{
    collections::VecDeque,
    fs::File,
    io::{Cursor, Read},
    path::PathBuf,
};

#[derive(Default)]
struct Stream(VecDeque<Box<dyn Read>>);
impl Read for Stream {
    fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
        if b.is_empty() {
            return Ok(0);
        }
        while let Some(part) = self.0.front_mut() {
            let n = part.read(b)?;
            if n > 0 {
                return Ok(n);
            }
            self.0.pop_front();
        }
        Ok(0)
    }
}
pub fn encode(
    files: Vec<(&str, PathBuf)>,
) -> Result<(String, impl Read), Box<dyn std::error::Error>> {
    let boundary = uuid::Uuid::new_v4().simple().to_string();
    let mut body = Stream::default();
    for (kind, path) in files {
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("无效文件名")?;
        if name.contains(['"', '\r', '\n', '\\']) || !path.is_file() {
            return Err("请选择普通文件".into());
        }
        let header=format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{kind}\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n");
        body.0.push_back(Box::new(Cursor::new(header)));
        body.0.push_back(Box::new(File::open(path)?));
        body.0.push_back(Box::new(Cursor::new(b"\r\n")));
    }
    body.0
        .push_back(Box::new(Cursor::new(format!("--{boundary}--\r\n"))));
    Ok((boundary, body))
}
