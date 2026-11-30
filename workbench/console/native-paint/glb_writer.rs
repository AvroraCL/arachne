//! glTF binary framing shared by native and browser exporters.

use std::io::{self, Error, ErrorKind, Write};

pub(crate) fn write_glb_stream(
    output: &mut impl Write,
    json: &[u8],
    binary: &[u8],
) -> io::Result<()> {
    write_glb_chunks(output, json, binary, glb_lengths(json, binary.len())?)
}

pub(crate) fn glb_lengths(json: &[u8], binary_length: usize) -> io::Result<(usize, u32)> {
    let too_large = || {
        Error::new(
            ErrorKind::InvalidInput,
            "GLB exceeds the 32-bit length fields",
        )
    };
    let padding = (4 - json.len() % 4) % 4;
    let json_length = json.len().checked_add(padding).ok_or_else(too_large)?;
    let total = 28usize
        .checked_add(json_length)
        .and_then(|bytes| bytes.checked_add(binary_length))
        .and_then(|bytes| u32::try_from(bytes).ok())
        .ok_or_else(too_large)?;
    Ok((json_length, total))
}

pub(crate) fn write_glb_chunks(
    output: &mut impl Write,
    json: &[u8],
    binary: &[u8],
    lengths: (usize, u32),
) -> io::Result<()> {
    write_glb_header(output, json, binary.len(), lengths)?;
    output.write_all(binary)
}

pub(crate) fn write_glb_header(
    output: &mut impl Write,
    json: &[u8],
    binary_length: usize,
    (json_length, total): (usize, u32),
) -> io::Result<()> {
    output.write_all(b"glTF")?;
    output.write_all(&2_u32.to_le_bytes())?;
    output.write_all(&total.to_le_bytes())?;
    output.write_all(&(json_length as u32).to_le_bytes())?;
    output.write_all(b"JSON")?;
    output.write_all(json)?;
    output.write_all(&b"   "[..json_length - json.len()])?;
    output.write_all(&(binary_length as u32).to_le_bytes())?;
    output.write_all(b"BIN\0")
}
