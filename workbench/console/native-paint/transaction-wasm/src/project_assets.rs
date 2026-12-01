//! Verify and publish content-addressed PNGs and project fonts.
use crate::{
    file_hash::digest_hex,
    font_metadata::{inspect_font, FontMetadata},
    output,
    transaction::{
        clear_stage, create_stage, prepare_directory, replace, valid_digest,
        Failure, HostReader,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    io::{self, BufRead, BufReader, Read},
    slice::from_raw_parts,
};

const PNG: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const FONT_LIMIT: usize = 32 * 1024 * 1024;

// Node owns the upload buffer. Checksum primitives read directly from it
// without copying full-resolution PNGs into WebAssembly memory.
#[link(wasm_import_module = "assets")]
extern "C" {
    fn read_bytes(offset: usize, destination: *mut u8, length: usize);
    fn checksum(offset: usize, length: usize) -> u32;
    fn fingerprint(destination: *mut u8);
    fn same_bytes(offset: usize, candidate: *const u8, length: usize) -> bool;
    fn write_buffer(path: *const u8, length: usize) -> i32;
}

fn read_buffer<const N: usize>(offset: usize) -> [u8; N] {
    let mut bytes = [0; N];
    unsafe { read_bytes(offset, bytes.as_mut_ptr(), N) };
    bytes
}

fn be(bytes: &[u8]) -> u32 {
    u32::from_be_bytes(bytes.try_into().expect("four PNG header bytes"))
}

fn upload_id() -> String {
    let mut hash = [0; 32];
    unsafe { fingerprint(hash.as_mut_ptr()) };
    digest_hex(hash)
}

fn dimensions(header: &[u8; 26]) -> Option<[u32; 2]> {
    header
        .starts_with(PNG)
        .then(|| [be(&header[16..20]), be(&header[20..24])])
}

fn complete_png(length: usize) -> Option<[u32; 2]> {
    if length < 45 {
        return None;
    }
    let header = read_buffer::<26>(0);
    let size = dimensions(&header)?;
    if &header[8..16] != b"\0\0\0\rIHDR" || !size.iter().all(|n| (1..=8192).contains(n)) {
        return None;
    }
    let mut offset = 8usize;
    let mut image_data = false;
    while offset.checked_add(12)? <= length {
        let chunk = read_buffer::<8>(offset);
        let count = be(&chunk[..4]) as usize;
        let end = (offset + 8).checked_add(count)?;
        let following = end.checked_add(4)?;
        if following > length
            || unsafe { checksum(offset + 4, count + 4) } != be(&read_buffer::<4>(end))
        {
            return None;
        }
        match &chunk[4..] {
            b"IDAT" if count != 0 => image_data = true,
            b"IEND" => return (count == 0 && image_data && following == length).then_some(size),
            _ => (),
        }
        offset = following;
    }
    None
}

fn describe(input: &[u8]) -> Option<Vec<u8>> {
    #[derive(Serialize)]
    struct Asset {
        id: String,
        width: u32,
        height: u32,
    }
    let (length, limit): (usize, usize) = serde_json::from_slice(input).ok()?;
    if length > limit {
        return None;
    }
    let [width, height] = complete_png(length)?;
    serde_json::to_vec(&Asset {
        id: upload_id(),
        width,
        height,
    })
    .ok()
}

#[derive(Deserialize)]
struct Destination<'a> {
    id: &'a str,
    file: &'a str,
    existing: bool,
    length: usize,
}

fn matches_upload(mut file: HostReader, length: usize) -> std::io::Result<bool> {
    let mut buffer = vec![0; length.clamp(1, 256 * 1024)];
    let mut offset = 0;
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            return Ok(offset == length);
        }
        if offset + count > length || !unsafe { same_bytes(offset, buffer.as_ptr(), count) } {
            return Ok(false);
        }
        offset += count;
    }
}

fn font_filename(id: &str, file: &str) -> bool {
    ["ttf", "otf"]
        .iter()
        .any(|extension| file == format!("font-{id}.{extension}"))
}

fn store(input: &[u8], font: bool) -> Result<(), Failure> {
    let Destination {
        id,
        file,
        existing,
        length,
    } = serde_json::from_slice(input).map_err(|_| Failure::Invalid)?;
    let valid_file = if font {
        font_filename(id, file)
    } else {
        file == format!("paint-{id}.png")
    };
    if !valid_digest(id) || !valid_file {
        return Err(Failure::Invalid);
    }
    let destination = format!("assets/{file}");
    if existing {
        if let Some(file) = HostReader::open(&destination)? {
            if matches_upload(file, length).map_err(|_| Failure::Host)? {
                return Ok(());
            }
        }
    }
    prepare_directory("assets")?;
    let stage = create_stage()?;
    let temporary = format!("{stage}/asset");
    let result = if unsafe { write_buffer(temporary.as_ptr(), temporary.len()) } == 0 {
        replace(&temporary, &destination)
    } else {
        Err(Failure::Host)
    };
    clear_stage(&stage, result.is_err());
    result
}

fn valid_font_metadata(metadata: &FontMetadata) -> bool {
    fn valid_name(name: &str) -> bool {
        !name.is_empty()
            && name.encode_utf16().count() <= 256
            && !name.bytes().any(|byte| byte < 32 || byte == 127)
    }
    valid_name(&metadata.family)
        && valid_name(&metadata.style)
        && metadata
            .weights
            .iter()
            .any(|(weight, _)| *weight == metadata.weight)
        && metadata
            .weights
            .iter()
            .all(|(weight, name)| (1..=1000).contains(weight) && valid_name(name))
}

fn describe_font(input: &[u8]) -> Option<Vec<u8>> {
    #[derive(Serialize)]
    struct Font {
        id: String,
        file: String,
        #[serde(flatten)]
        metadata: FontMetadata,
    }
    let (name, length): (Option<String>, usize) = serde_json::from_slice(input).ok()?;
    let extension = name
        .as_deref()
        .and_then(|name| name.rsplit_once('.'))
        .map(|(_, suffix)| suffix)
        .and_then(|suffix| {
            ["ttf", "otf"]
                .into_iter()
                .find(|ext| suffix.eq_ignore_ascii_case(ext))
        });
    let invalid_upload = || Some(br#""invalidUpload""#.to_vec());
    let Some(extension) = extension else {
        return invalid_upload();
    };
    if !(12..=FONT_LIMIT).contains(&length)
        || !matches!(&read_buffer::<4>(0), b"\x00\x01\x00\x00" | b"OTTO")
    {
        return invalid_upload();
    }
    let mut bytes = vec![0; length];
    unsafe { read_bytes(0, bytes.as_mut_ptr(), length) };
    let Ok(metadata) = inspect_font(&bytes) else {
        return Some(br#""invalidMetadata""#.to_vec());
    };
    if !valid_font_metadata(&metadata) {
        return Some(br#""invalidRecord""#.to_vec());
    }
    let id = upload_id();
    serde_json::to_vec(&Font {
        file: format!("font-{id}.{extension}"),
        id,
        metadata,
    })
    .ok()
}

fn check_font(input: &[u8]) -> Option<Vec<u8>> {
    let (id, mut entry): (&str, Value) = serde_json::from_slice(input).ok()?;
    let file = entry.as_object_mut()?.remove("file")?;
    let metadata = serde_json::from_value::<FontMetadata>(entry).ok()?;
    (valid_digest(id) && font_filename(id, file.as_str()?) && valid_font_metadata(&metadata))
        .then(|| b"true".to_vec())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum Snapshot {
    Ready,
    InvalidId,
    Missing,
    InvalidPng,
}

fn snapshot(input: &[u8]) -> Result<Snapshot, Failure> {
    let (id, grayscale): (&str, bool) =
        serde_json::from_slice(input).map_err(|_| Failure::Invalid)?;
    if !valid_digest(id) {
        return Ok(Snapshot::InvalidId);
    }
    let Some(mut file) = HostReader::open(&format!("assets/paint-{id}.png"))? else {
        return Ok(Snapshot::Missing);
    };
    let mut header = [0; 26];
    match file.read_exact(&mut header) {
        Ok(()) => (),
        Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => {
            return Ok(Snapshot::InvalidPng)
        }
        Err(_) => return Err(Failure::Host),
    }
    let valid =
        dimensions(&header) == Some([4096, 4096]) && (!grayscale || header[24..26] == [8, 0]);
    Ok(if valid {
        Snapshot::Ready
    } else {
        Snapshot::InvalidPng
    })
}

fn same_contents(left: HostReader, right: HostReader) -> io::Result<bool> {
    let mut left = BufReader::new(left);
    let mut right = BufReader::new(right);
    loop {
        let a = left.fill_buf()?;
        let b = right.fill_buf()?;
        let length = a.len().min(b.len());
        if length == 0 {
            return Ok(a.is_empty() && b.is_empty());
        }
        if a[..length] != b[..length] {
            return Ok(false);
        }
        left.consume(length);
        right.consume(length);
    }
}

fn publish_prepared_assets(bytes: &[u8]) -> Result<(), Failure> {
    let (staging, assets): (&str, Vec<(&str, &str, bool)>) =
        serde_json::from_slice(bytes).map_err(|_| Failure::Invalid)?;
    let suffix = staging
        .strip_prefix(".file-import-")
        .ok_or(Failure::Invalid)?;
    if suffix.len() != 6
        || !suffix.bytes().all(|byte| byte.is_ascii_alphanumeric())
        || assets
            .iter()
            .any(|(id, name, _)| !valid_digest(id) || *name != format!("paint-{id}.png"))
    {
        return Err(Failure::Invalid);
    }
    prepare_directory("assets")?;
    for (_, name, existing) in assets {
        let source = format!("{staging}/prepared/{name}");
        let target = format!("assets/{name}");
        if existing {
            if let Some(file) = HostReader::open(&target)? {
                let staged = HostReader::open(&source)?.ok_or(Failure::Host)?;
                if same_contents(file, staged).map_err(|_| Failure::Host)? {
                    continue;
                }
            }
        }
        replace(&source, &target)?;
    }
    Ok(())
}

/// # Safety
/// Input is readable for length initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn project_asset_call(
    operation: u32,
    input: *const u8,
    length: usize,
) -> u64 {
    let bytes = unsafe { from_raw_parts(input, length) };
    output(match operation {
        0 => describe(bytes),
        1 | 5 => store(bytes, operation == 5).ok().map(|_| b"true".to_vec()),
        2 => snapshot(bytes)
            .ok()
            .and_then(|status| serde_json::to_vec(&status).ok()),
        3 => describe_font(bytes),
        4 => check_font(bytes),
        6 => publish_prepared_assets(bytes)
            .ok()
            .map(|_| b"true".to_vec()),
        _ => None,
    })
}
