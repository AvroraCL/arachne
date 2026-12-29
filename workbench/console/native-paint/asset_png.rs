//! Validate a content-addressed PNG without loading the encoded image into memory.

pub mod upload;

use crate::file_hash::digest_hex;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::Path;

// Project members must accommodate a full 8192² RGBA16 frame, PNG chunk
// framing, deflate overhead and an embedded profile. Network uploads and
// multi-image imports have separate (smaller) admission budgets.
pub const ASSET_LIMIT: u64 = 8192 * 8192 * 8 + 16 * 1024 * 1024;
pub(crate) fn png_budget(width: u32, height: u32) -> u64 {
    let raw = u64::from(width.min(8192)) * u64::from(height.min(8192)) * 8;
    (raw + 16 * 1024 * 1024).max(64 * 1024 * 1024)
}
pub const PNG_UPLOAD_LIMIT: u64 = crate::icc_upload::UPLOAD_LIMIT as u64;
const PNG_UPLOAD_ERROR: &str = "素材须为完整的 PNG，且不超过 24 MiB 和 8192 像素宽高";
pub const INVALID_ASSET_PNG: &str = "素材须为完整的 PNG，且不超过 8192 像素宽高及对应的 PNG 容量";
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn require(condition: bool, message: &'static str) -> Result<()> {
    if condition {
        Ok(())
    } else {
        Err(message.into())
    }
}

pub fn asset_png_dimensions(
    reader: impl Read,
    size: u64,
    buffer: &mut [u8],
) -> Result<(u32, u32)> {
    validate_png(reader, size, buffer, io::sink())
}

/// Copy one native paint output into an unpublished file or ZIP entry. Bound
/// its encoded size by the actual depth and channels before accepting any
/// payload. Never consume bytes from the next entry in a board archive.
pub fn copy_export_png(mut reader: impl Read, size: u64, out: impl Write) -> Result<u64> {
    require((45..=ASSET_LIMIT).contains(&size), INVALID_ASSET_PNG)?;
    let mut header = [0; 33];
    reader.read_exact(&mut header).map_err(|_| INVALID_ASSET_PNG)?;
    upload::check_size(header.as_slice(), size)?;
    let mut writer = BufWriter::with_capacity(64 * 1024, out);
    validate_png(
        header.as_slice().chain(reader),
        size,
        &mut vec![0; 64 * 1024],
        &mut writer,
    )?;
    writer.flush()?;
    Ok(size)
}

pub(crate) fn validate_png(
    mut reader: impl Read,
    size: u64,
    buffer: &mut [u8],
    mut out: impl Write,
) -> Result<(u32, u32)> {
    let mut read = |bytes: &mut [u8]| -> Result<()> {
        reader.read_exact(bytes).map_err(|_| INVALID_ASSET_PNG)?;
        out.write_all(bytes)?;
        Ok(())
    };
    let mut signature = [0; 8];
    require(!buffer.is_empty() && (45..=ASSET_LIMIT).contains(&size), INVALID_ASSET_PNG)?;
    read(&mut signature)?;
    require(signature == *b"\x89PNG\r\n\x1a\n", INVALID_ASSET_PNG)?;
    let mut remaining = size - 8;
    let mut dimensions = None;
    let mut image_data = false;
    while remaining >= 12 {
        let mut header = [0; 8];
        read(&mut header)?;
        let length = u32::from_be_bytes(header[..4].try_into().unwrap());
        let kind = &header[4..];
        remaining = remaining
            .checked_sub(u64::from(length) + 12)
            .ok_or(INVALID_ASSET_PNG)?;
        let mut crc = crc32fast::Hasher::new();
        crc.update(kind);
        if dimensions.is_none() {
            require(kind == b"IHDR" && length == 13, INVALID_ASSET_PNG)?;
            let mut info = [0; 13];
            read(&mut info)?;
            let width = u32::from_be_bytes(info[..4].try_into().unwrap());
            let height = u32::from_be_bytes(info[4..8].try_into().unwrap());
            require(
                (1..=8192).contains(&width) && (1..=8192).contains(&height),
                INVALID_ASSET_PNG,
            )?;
            require(size <= png_budget(width, height), INVALID_ASSET_PNG)?;
            dimensions = Some((width, height));
            crc.update(&info);
        } else {
            let mut unread = length as usize;
            while unread > 0 {
                let count = unread.min(buffer.len());
                read(&mut buffer[..count])?;
                crc.update(&buffer[..count]);
                unread -= count;
            }
        }
        let mut checksum = [0; 4];
        read(&mut checksum)?;
        require(
            crc.finalize() == u32::from_be_bytes(checksum),
            INVALID_ASSET_PNG,
        )?;
        image_data |= kind == b"IDAT" && length > 0;
        if kind == b"IEND" {
            require(
                length == 0 && image_data && remaining == 0,
                INVALID_ASSET_PNG,
            )?;
            return dimensions.ok_or_else(|| INVALID_ASSET_PNG.into());
        }
    }
    Err(INVALID_ASSET_PNG.into())
}

#[derive(Clone, Serialize)]
pub struct Asset {
    pub id: String,
    pub width: u32,
    pub height: u32,
}

// Hash the bytes consumed by PNG validation instead of reopening every staged file.
struct HashedFile(File, Sha256);

impl Read for HashedFile {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let count = self.0.read(buffer)?;
        self.1.update(&buffer[..count]);
        Ok(count)
    }
}

pub(crate) fn stage_asset(source: &Path, folder: &Path, buffer: &mut [u8]) -> Result<Asset> {
    let file = File::open(source)?;
    let length = file.metadata()?.len();
    let mut input = HashedFile(file, Sha256::new());
    let (width, height) = asset_png_dimensions(BufReader::new(&mut input), length, buffer)?;
    let id = digest_hex(input.1.finalize());
    drop(input.0);
    let target = folder.join(format!("paint-{id}.png"));
    if !target.try_exists()? {
        fs::rename(source, target)?;
    }
    Ok(Asset { id, width, height })
}

/// Stage a generated project image under its content-addressed name.
pub(crate) fn stage_project_png(source: &Path, scratch: &Path) -> Result<Asset> {
    let prepared = scratch.join("prepared");
    fs::create_dir(&prepared)?;
    stage_asset(source, &prepared, &mut vec![0; 64 * 1024])
}

struct UploadBase64<R>(R);

impl<R: Read> Read for UploadBase64<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        loop {
            let count = self.0.read(buffer)?;
            let mut end = 0;
            for index in 0..count {
                buffer[end] = match buffer[index] {
                    b'-' => b'+',
                    b'_' => b'/',
                    byte if byte.is_ascii_whitespace() => continue,
                    byte => byte,
                };
                end += 1;
            }
            if count == 0 || end != 0 {
                return Ok(end);
            }
        }
    }
}

/// Spool an incoming image or ICC profile without retaining its decoded bytes.
pub(crate) fn decode_upload(
    input: impl Read,
    path: &Path,
    limit: u64,
    invalid: &'static str,
    too_large: &'static str,
) -> Result<()> {
    use base64::{
        alphabet,
        engine::{general_purpose, DecodePaddingMode},
        read::DecoderReader,
    };
    let config = general_purpose::GeneralPurposeConfig::new()
        .with_decode_padding_mode(DecodePaddingMode::Indifferent)
        .with_decode_allow_trailing_bits(true);
    let engine = general_purpose::GeneralPurpose::new(&alphabet::STANDARD, config);
    let decoded = DecoderReader::new(UploadBase64(input), &engine);
    spool_upload(decoded, path, limit, invalid, too_large)
}

pub(crate) fn spool_upload(
    input: impl Read,
    path: &Path,
    limit: u64,
    invalid: &'static str,
    too_large: &'static str,
) -> Result<()> {
    let mut decoded = input.take(limit + 1);
    let mut output = BufWriter::new(fs::OpenOptions::new().create_new(true).write(true).open(path)?);
    let length = match io::copy(&mut decoded, &mut output) {
        Err(error) if error.kind() == io::ErrorKind::InvalidData => return Err(invalid.into()),
        result => result?,
    };
    require(length <= limit, too_large)?;
    output.flush()?;
    Ok(())
}

pub fn prepare_png_upload(input: impl Read, scratch: &Path) -> Result<Asset> {
    let source = scratch.join("source.png");
    decode_upload(input, &source, PNG_UPLOAD_LIMIT, PNG_UPLOAD_ERROR, PNG_UPLOAD_ERROR)?;
    finish_png_upload(&source, scratch)
}

/// A newly placed grayscale photo has the same source profile as Open Image.
/// Record it in the staged copy only; leave existing projects, masks and
/// linear data maps untouched. Preserve all compressed samples and metadata.
pub fn prepare_drawing_png(input: impl Read, scratch: &Path, binary: bool) -> Result<Asset> {
    let source = scratch.join("source.png");
    if binary {
        upload::spool(input, &source, false)?;
    } else {
        decode_upload(input, &source, PNG_UPLOAD_LIMIT, PNG_UPLOAD_ERROR, PNG_UPLOAD_ERROR)?;
    }
    let mut data = BufReader::new(File::open(&source)?);
    let mut header = [0; 33]; // PNG signature, IHDR, checksum.
    data.read_exact(&mut header).map_err(|_| PNG_UPLOAD_ERROR)?;
    if header[24] != 8 || !matches!(header[25], 0 | 4) {
        drop(data);
        return finish_png_upload(&source, scratch);
    }
    let mut decoder = png::Decoder::new(BufReader::new(File::open(&source)?));
    decoder.set_ignore_text_chunk(true);
    let png = decoder.read_info().map_err(|_| PNG_UPLOAD_ERROR)?;
    let info = png.info();
    if info.icc_profile.is_some() || info.srgb.is_some() || info.coding_independent_code_points.is_some() {
        drop(png);
        drop(data);
        return finish_png_upload(&source, scratch);
    }
    let profile = if info.gama_chunk.is_some_and(|g| g.into_scaled() == 100_000) {
        "gray-linear"
    } else {
        "gray-g22"
    };
    let tagged = scratch.join("profiled.png");
    let mut out = BufWriter::new(File::create_new(&tagged)?);
    out.write_all(&header)?;
    crate::render_png::write_icc_chunk(&mut out, profile)?;
    io::copy(&mut data, &mut out)?;
    out.flush()?;
    drop(out);
    finish_png_upload(&tagged, scratch)
}

/// SVG imports must reject a broken image before committing the other layers.
/// Keep the original PNG bytes and color metadata. CRC and dimensions alone
/// cannot detect a truncated deflate stream in an otherwise valid container.
pub fn prepare_svg_png(input: impl Read, scratch: &Path) -> Result<Asset> {
    let asset = prepare_png_upload(input, scratch)?;
    let file = File::open(scratch.join("prepared").join(format!("paint-{}.png", asset.id)))?;
    let mut decoder = png::Decoder::new(BufReader::new(file));
    decoder.set_ignore_text_chunk(true);
    decoder.set_transformations(png::Transformations::EXPAND);
    let invalid = "内嵌 PNG 像素数据不完整或编码无效";
    let mut image = decoder.read_info().map_err(|_| invalid)?;
    require(image.info().animation_control.is_none(), "请将 SVG 中的动画 PNG 转为静态图片")?;
    while image.next_row().map_err(|_| invalid)?.is_some() {}
    image.finish().map_err(|_| invalid)?;
    Ok(asset)
}

/// Accept a bounded binary PNG stream without materializing a Base64 string.
pub fn prepare_binary_png(input: impl Read, scratch: &Path) -> Result<Asset> {
    let source = scratch.join("source.png");
    upload::spool(input, &source, false)?;
    finish_png_upload(&source, scratch)
}

fn finish_png_upload(source: &Path, scratch: &Path) -> Result<Asset> {
    stage_project_png(source, scratch).map_err(|error| {
        if error.to_string() == INVALID_ASSET_PNG { PNG_UPLOAD_ERROR.into() } else { error }
    })
}

pub fn prepare_font_upload(input: impl Read, scratch: &Path, name: &str, output: impl Write) -> Result<()> {
    use arachne_project_transaction::{describe_font, FONT_UPLOAD_LIMIT, INVALID_FONT_UPLOAD};

    let source = scratch.join("font");
    decode_upload(input, &source, FONT_UPLOAD_LIMIT, INVALID_FONT_UPLOAD, INVALID_FONT_UPLOAD)?;
    let font = describe_font(name, &fs::read(&source)?)?;
    let prepared = scratch.join("prepared");
    fs::create_dir(&prepared)?;
    fs::rename(source, prepared.join(&font.file))?;
    serde_json::to_writer(output, &font)?;
    Ok(())
}
