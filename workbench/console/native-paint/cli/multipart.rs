//! Stream only files explicitly supplied by the caller.
#[path = "../file_stamp.rs"]
mod stamp;

use stamp::{file_stamp, FileStamp};
use std::{
    collections::VecDeque,
    fs::File,
    io::{Cursor, Read},
    path::PathBuf,
};

// Multipart requests can contain thousands of texture maps. Preflight all
// inputs before sending, but keep only the current attachment open. Verify
// its identity again before streaming and at EOF to catch changed sources.
struct Attachment {
    path: PathBuf,
    expected: FileStamp,
    active: Option<File>,
}

impl Attachment {
    fn prepare(path: PathBuf) -> std::io::Result<Self> {
        let expected = file_stamp(&File::open(&path)?)?;
        Ok(Self {
            path,
            expected,
            active: None,
        })
    }

    fn verify(&self, file: &File) -> std::io::Result<()> {
        if file_stamp(file)? != self.expected {
            return Err(std::io::Error::other("导入时源文件已更改，请重新选择"));
        }
        Ok(())
    }
}

impl Read for Attachment {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        if self.active.is_none() {
            let file = File::open(&self.path)?;
            self.verify(&file)?;
            self.active = Some(file);
        }
        let mut file = self.active.as_ref().unwrap();
        let n = file.read(buf)?;
        if n == 0 {
            self.verify(file)?;
        }
        Ok(n)
    }
}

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
        body.0.push_back(Box::new(Attachment::prepare(path)?));
        body.0.push_back(Box::new(Cursor::new(b"\r\n")));
    }
    body.0
        .push_back(Box::new(Cursor::new(format!("--{boundary}--\r\n"))));
    Ok((boundary, body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn many_parts_keep_only_one_file_open_and_preserve_upload_order() -> std::io::Result<()> {
        let dir = std::env::temp_dir().join(format!("arachne-upload-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir)?;
        let first = dir.join("上.png");
        let second = dir.join("下.png");
        std::fs::write(&first, b"first")?;
        std::fs::write(&second, b"second")?;
        let files = (0..256)
            .map(|i| {
                (
                    "attachment",
                    if i % 2 == 0 {
                        first.clone()
                    } else {
                        second.clone()
                    },
                )
            })
            .collect();
        let (boundary, mut stream) = encode(files).unwrap();
        let mut bytes = String::new();
        stream.read_to_string(&mut bytes)?;
        let parts: Vec<_> = bytes.split(&format!("--{boundary}")).collect();
        assert_eq!(parts.len(), 258);
        for (i, part) in parts[1..257].iter().enumerate() {
            let (name, value) = if i % 2 == 0 {
                ("上.png", "first")
            } else {
                ("下.png", "second")
            };
            assert!(part.contains(&format!("filename=\"{name}\"")));
            assert!(part.ends_with(&format!("\r\n\r\n{value}\r\n")));
        }
        assert_eq!(parts.last(), Some(&"--\r\n"));
        std::fs::remove_dir_all(dir)
    }

    #[test]
    fn changed_or_replaced_files_abort_the_request() -> std::io::Result<()> {
        let dir = std::env::temp_dir().join(format!("arachne-upload-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir)?;
        let path = dir.join("model.obj");
        std::fs::write(&path, b"first")?;
        let mut pending = Attachment::prepare(path.clone())?;
        assert!(pending.active.is_none());
        std::fs::rename(&path, dir.join("saved.obj"))?;
        std::fs::write(&path, b"other")?;
        assert!(pending.read_to_end(&mut Vec::new()).is_err());
        let mut reading = Attachment::prepare(path.clone())?;
        reading.read_exact(&mut [0])?;
        std::fs::write(&path, b"edited")?;
        assert!(reading.read_to_end(&mut Vec::new()).is_err());
        drop(reading);
        std::fs::remove_dir_all(dir)
    }
}
