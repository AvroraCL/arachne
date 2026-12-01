//! Streaming SHA-256 and the lowercase hexadecimal representation used on disk.

use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::Path;

pub(crate) fn valid_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn digest_hex(bytes: impl AsRef<[u8]>) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let bytes = bytes.as_ref();
    let mut result = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        result.push(char::from(HEX[usize::from(byte >> 4)]));
        result.push(char::from(HEX[usize::from(byte & 15)]));
    }
    result
}

pub fn update_sha256(
    mut reader: impl Read,
    hash: &mut Sha256,
    buffer: &mut [u8],
) -> io::Result<()> {
    loop {
        match reader.read(buffer) {
            Ok(0) => return Ok(()),
            Ok(count) => hash.update(&buffer[..count]),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
}

pub(crate) fn sha256_digest(reader: impl Read) -> io::Result<[u8; 32]> {
    let mut hash = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    update_sha256(reader, &mut hash, &mut buffer)?;
    Ok(hash.finalize().into())
}

pub(crate) fn sha256_reader(reader: impl Read) -> io::Result<String> {
    Ok(digest_hex(sha256_digest(reader)?))
}

pub fn file_sha256(path: &Path) -> io::Result<String> {
    sha256_reader(File::open(path)?)
}

pub struct HashWriter<W> {
    output: W,
    hash: Sha256,
}

impl<W: Write> HashWriter<W> {
    pub fn new(output: W) -> Self {
        Self {
            output,
            hash: Sha256::new(),
        }
    }

    pub fn finish(mut self) -> io::Result<String> {
        self.flush()?;
        Ok(digest_hex(self.hash.finalize()))
    }
}

impl<W: Write> Write for HashWriter<W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let count = self.output.write(bytes)?;
        self.hash.update(&bytes[..count]);
        Ok(count)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.output.flush()
    }
}

pub fn copy_verified_file(source: &Path, destination: &Path, expected: &str) -> io::Result<bool> {
    let mut input = File::open(source)?;
    let mut output = HashWriter::new(File::create_new(destination)?);
    io::copy(&mut input, &mut output)?;
    Ok(output.finish()? == expected)
}
