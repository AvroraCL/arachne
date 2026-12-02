use serde::Serialize;
use std::fs::File;
use std::io::{self, Read, Take, Write};
use std::path::Path;

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum UploadResult<T> {
    Ready { value: T },
    Invalid,
    TooLarge,
}

pub fn has_more(reader: Take<impl Read>) -> io::Result<bool> {
    if reader.limit() != 0 {
        return Ok(false);
    }
    match reader.into_inner().read_exact(&mut [0]) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
        Err(error) => Err(error),
    }
}

pub fn stage_file(
    file: &Path,
    max_bytes: u64,
    input: impl Read,
    output: impl Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut body = input.take(max_bytes);
    io::copy(&mut body, &mut File::create_new(file)?)?;
    let result = if has_more(body)? {
        UploadResult::TooLarge
    } else {
        UploadResult::Ready { value: () }
    };
    serde_json::to_writer(output, &result)?;
    Ok(())
}
