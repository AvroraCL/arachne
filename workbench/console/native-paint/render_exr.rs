//! Check the single-part scanline EXRs written by the workbench and Cycles.

use crate::file_hash::{sha256_reader, HashWriter};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{File, OpenOptions};
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Expectation {
    width: u32,
    height: u32,
    bit_depth: u8,
    channels: Vec<String>,
    compression: u8,
    color: Option<Color>,
    fingerprint: bool,
}

#[derive(Deserialize)]
struct Color {
    id: String,
    primaries: [f32; 8],
}

#[derive(Serialize)]
pub struct Check {
    valid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    sha256: Option<String>,
}

struct Attribute<'a> {
    kind: &'a [u8],
    value: &'a [u8],
}

fn name(bytes: &[u8]) -> Option<(&[u8], &[u8])> {
    let end = bytes.iter().take(256).position(|&byte| byte == 0)?;
    Some((&bytes[..end], &bytes[end + 1..]))
}

fn word(bytes: &[u8]) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(..4)?.try_into().ok()?))
}

fn channels_match(mut bytes: &[u8], expected: &[String], pixel_type: u32) -> bool {
    let mut channel_names = HashSet::new();
    while bytes.first().is_some_and(|byte| *byte != 0) {
        let Some((channel, rest)) = name(bytes) else {
            return false;
        };
        let Some((entry, next)) = rest.split_at_checked(16) else {
            return false;
        };
        if !channel_names.insert(channel)
            || word(entry) != Some(pixel_type)
            || word(&entry[8..]) != Some(1)
            || word(&entry[12..]) != Some(1)
        {
            return false;
        }
        bytes = next;
    }
    bytes == [0]
        && channel_names.len() == expected.len()
        && expected
            .iter()
            .all(|channel| channel_names.contains(channel.as_bytes()))
}

fn offset_table<'a>(bytes: &'a [u8], spec: &Expectation) -> Option<&'a [u8]> {
    let pixel_type = match spec.bit_depth {
        16 => 1,
        32 => 2,
        _ => return None,
    };
    if word(bytes)? != 20_000_630
        || word(bytes.get(4..)?)? & !0x400 != 2
        || spec.width == 0
        || spec.height == 0
    {
        return None;
    }
    let mut rest = bytes.get(8..)?;
    let mut attrs = HashMap::new();
    while *rest.first()? != 0 {
        let (key, next) = name(rest)?;
        let (kind, next) = name(next)?;
        let length = word(next)? as usize;
        let (value, next) = next.get(4..)?.split_at_checked(length)?;
        if kind.is_empty() || attrs.insert(key, Attribute { kind, value }).is_some() {
            return None;
        }
        rest = next;
    }
    let attr = |key: &[u8], kind: &[u8]| {
        attrs
            .get(key)
            .filter(|attr| attr.kind == kind)
            .map(|attr| attr.value)
    };
    for key in [b"dataWindow".as_slice(), b"displayWindow"] {
        let window = attr(key, b"box2i")?;
        if window.len() != 16
            || word(window)? != 0
            || word(&window[4..])? != 0
            || word(&window[8..])? != spec.width - 1
            || word(&window[12..])? != spec.height - 1
        {
            return None;
        }
    }
    if let Some(color) = &spec.color {
        let xy = attr(b"chromaticities", b"chromaticities")?;
        if attr(b"colorInteropID", b"string")? != color.id.as_bytes()
            || xy.len() != 32
            || !xy
                .chunks_exact(4)
                .zip(color.primaries)
                .all(|(raw, value)| raw == value.to_le_bytes())
        {
            return None;
        }
    }
    if attr(b"compression", b"compression")? != [spec.compression]
        || !channels_match(attr(b"channels", b"chlist")?, &spec.channels, pixel_type)
    {
        return None;
    }
    Some(&rest[1..])
}

fn valid(file: &mut File, size: u64, spec: &Expectation) -> io::Result<bool> {
    let mut bytes = Vec::new();
    (&mut *file)
        .take(size.min(1024 * 1024))
        .read_to_end(&mut bytes)?;
    let Some(table) = offset_table(&bytes, spec) else {
        return Ok(false);
    };
    let stride = if spec.compression == 3 { 16 } else { 1 };
    let count = spec.height.div_ceil(stride) as usize;
    let Some(table_size) = count.checked_mul(8) else {
        return Ok(false);
    };
    let Some(entries) = table.get(..table_size) else {
        return Ok(false);
    };
    let data_start = (bytes.len() - table.len() + entries.len()) as u64;
    let mut rows = HashSet::with_capacity(count);
    let expected_bytes =
        u64::from(spec.width) * spec.channels.len() as u64 * u64::from(spec.bit_depth / 8);
    for entry in entries.chunks_exact(8) {
        let offset = u64::from_le_bytes(entry.try_into().unwrap());
        if offset < data_start || offset > size.saturating_sub(8) {
            return Ok(false);
        }
        file.seek(SeekFrom::Start(offset))?;
        let mut chunk = [0; 8];
        if let Err(error) = file.read_exact(&mut chunk) {
            return if error.kind() == io::ErrorKind::UnexpectedEof {
                Ok(false)
            } else {
                Err(error)
            };
        }
        let row = word(&chunk).unwrap();
        let length = u64::from(word(&chunk[4..]).unwrap());
        if row >= spec.height
            || row % stride != 0
            || !rows.insert(row)
            || length == 0
            || length > size - offset - 8
            || spec.compression == 0 && length != expected_bytes
        {
            return Ok(false);
        }
    }
    Ok(true)
}

pub fn check_render_exr(
    input: &Path,
    expectation: &str,
    output: Option<&Path>,
) -> Result<Check, Box<dyn std::error::Error>> {
    let spec: Expectation = serde_json::from_str(expectation)?;
    Ok(check(input, &spec, output)?)
}

/// Validate the browser renderer's uncompressed RGBA scanlines and stream the
/// original scene-linear values to the requested destination.
pub(crate) fn stage_path_trace_exr(
    input: &Path,
    output: Option<&Path>,
    [width, height]: [u32; 2],
    bit_depth: u8,
    space: &str,
) -> Result<String, Box<dyn std::error::Error>> {
    let color = crate::render_exr_spaces::exr_space(space).ok_or("未知的 OpenEXR 输出颜色空间")?;
    let spec = Expectation {
        width,
        height,
        bit_depth,
        channels: ["R", "G", "B", "A"].map(str::to_owned).into(),
        compression: 0,
        color: Some(Color {
            id: space.into(),
            primaries: color.primaries.map(|value| value as f32),
        }),
        fingerprint: true,
    };
    check(input, &spec, output)?
        .sha256
        .ok_or_else(|| "OpenEXR 的尺寸、颜色空间、通道或位深与出图设置不一致".into())
}

pub(crate) fn fingerprint_cycles_exr(
    input: &Path,
    [width, height]: [u32; 2],
    bit_depth: u8,
    channels: Vec<String>,
) -> io::Result<Option<String>> {
    let spec = Expectation {
        width,
        height,
        bit_depth,
        channels,
        compression: 3,
        color: None,
        fingerprint: true,
    };
    Ok(check(input, &spec, None)?.sha256)
}

fn check(input: &Path, spec: &Expectation, output: Option<&Path>) -> io::Result<Check> {
    let mut file = File::open(input)?;
    let size = file.metadata()?.len();
    if !valid(&mut file, size, spec)? {
        return Ok(Check {
            valid: false,
            sha256: None,
        });
    }
    let sha256 = if let Some(path) = output {
        file.rewind()?;
        let destination = OpenOptions::new().write(true).create_new(true).open(path)?;
        let mut reader = BufReader::with_capacity(512 * 1024, file);
        let mut writer = HashWriter::new(destination);
        if io::copy(&mut reader, &mut writer)? != size {
            return Err(io::Error::other("OpenEXR 在交付期间发生变化"));
        }
        Some(writer.finish()?)
    } else if spec.fingerprint {
        file.rewind()?;
        Some(sha256_reader(file)?)
    } else {
        None
    };
    Ok(Check {
        valid: true,
        sha256,
    })
}
