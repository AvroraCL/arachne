//! Wrap the browser's compressed RGBA scanlines without recompressing the pixels.

use crate::{
    file_hash::{digest_hex, update_sha256, HashWriter},
    icc::profile_bytes,
};
use flate2::{write::ZlibEncoder, Compression};
use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::io::{self, BufWriter, Read, Write};
use std::path::Path;

struct ColorTags {
    xy: [u32; 8],
    cicp: Option<[u8; 4]>,
}

pub fn png_size_matches(header: &[u8], [width, height]: [u32; 2]) -> bool {
    header.len() >= 24
        && &header[..8] == b"\x89PNG\r\n\x1a\n"
        && &header[12..16] == b"IHDR"
        && header[16..20] == width.to_be_bytes()
        && header[20..24] == height.to_be_bytes()
}

pub(crate) fn fingerprint_render_png(
    path: &Path,
    resolution: [u32; 2],
    depth: Option<u8>,
    rgba: bool,
) -> io::Result<Option<String>> {
    let mut file = File::open(path)?;
    let mut header = [0; 26];
    if let Err(error) = file.read_exact(&mut header) {
        return if error.kind() == io::ErrorKind::UnexpectedEof {
            Ok(None)
        } else {
            Err(error)
        };
    }
    if !png_size_matches(&header, resolution)
        || depth.is_some_and(|depth| header[24] != depth)
        || rgba && header[25] != 6
    {
        return Ok(None);
    }
    let mut digest = Sha256::new();
    digest.update(header);
    update_sha256(file, &mut digest, &mut [0; 64 * 1024])?;
    Ok(Some(digest_hex(digest.finalize())))
}

fn color_tags(space: &str) -> Option<ColorTags> {
    // PNG cHRM lists white followed by red, green and blue in units of 1/100000.
    let rec709 = [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000];
    let (xy, cicp) = match space {
        "srgb" => (rec709, Some([1, 13, 0, 1])),
        "display-p3" => (
            [31270, 32900, 68000, 32000, 26500, 69000, 15000, 6000],
            Some([12, 13, 0, 1]),
        ),
        "adobe-rgb" => (
            [31270, 32900, 64000, 33000, 21000, 71000, 15000, 6000],
            None,
        ),
        "prophoto-rgb" => ([34570, 35850, 73470, 26530, 15960, 84040, 3660, 10], None),
        "rec709" => (rec709, Some([1, 1, 0, 1])),
        "rec709-g24" => (rec709, None),
        "rec2020" => (
            [31270, 32900, 70800, 29200, 17000, 79700, 13100, 4600],
            None,
        ),
        _ => return None,
    };
    Some(ColorTags { xy, cicp })
}

fn write_chunk(
    output: &mut impl Write,
    kind: &[u8; 4],
    mut data: impl Read,
    length: u32,
) -> io::Result<()> {
    output.write_all(&length.to_be_bytes())?;
    output.write_all(kind)?;
    let mut crc = crc32fast::Hasher::new();
    crc.update(kind);
    let mut buffer = [0; 64 * 1024];
    let mut remaining = length as usize;
    while remaining > 0 {
        let count = remaining.min(buffer.len());
        let bytes = &mut buffer[..count];
        data.read_exact(bytes)?;
        crc.update(bytes);
        output.write_all(bytes)?;
        remaining -= count;
    }
    output.write_all(&crc.finalize().to_be_bytes())
}

pub fn write_render_png(
    scanlines: &Path,
    output: &Path,
    [width, height]: [u32; 2],
    depth: u8,
    space: &str,
) -> Result<String, Box<dyn std::error::Error>> {
    if width == 0 || height == 0 || !matches!(depth, 8 | 16) {
        return Err("PNG 输出尺寸或位深无效".into());
    }
    let tags = color_tags(space).ok_or("未知的 PNG 输出颜色空间")?;
    let input = File::open(scanlines)?;
    let length = input.metadata()?.len();
    if length == 0 || length > i32::MAX as u64 {
        return Err("PNG 压缩扫描线长度无效".into());
    }
    let mut profile = ZlibEncoder::new(Vec::new(), Compression::default());
    profile.write_all(profile_bytes(space)?)?;
    let mut icc = space.as_bytes().to_vec();
    icc.extend_from_slice(&[0, 0]);
    icc.extend(profile.finish()?);

    let mut header = [0; 13];
    header[..4].copy_from_slice(&width.to_be_bytes());
    header[4..8].copy_from_slice(&height.to_be_bytes());
    header[8] = depth;
    header[9] = 6;
    let mut xy = [0; 32];
    for (slot, value) in xy.chunks_exact_mut(4).zip(tags.xy) {
        slot.copy_from_slice(&value.to_be_bytes());
    }

    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(output)?;
    let mut out = HashWriter::new(BufWriter::new(file));
    out.write_all(b"\x89PNG\r\n\x1a\n")?;
    write_chunk(&mut out, b"IHDR", &header[..], header.len() as u32)?;
    write_chunk(&mut out, b"cHRM", &xy[..], xy.len() as u32)?;
    if let Some(cicp) = tags.cicp {
        write_chunk(&mut out, b"cICP", &cicp[..], cicp.len() as u32)?;
    }
    write_chunk(&mut out, b"iCCP", &icc[..], icc.len() as u32)?;
    write_chunk(&mut out, b"IDAT", input, length as u32)?;
    write_chunk(&mut out, b"IEND", &[][..], 0)?;
    Ok(out.finish()?)
}
