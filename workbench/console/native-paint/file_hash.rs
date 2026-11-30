//! Streaming SHA-256 and the lowercase hexadecimal representation used on disk.

use sha2::{Digest, Sha256};
use std::io::{self, Read};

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
