//! Verify and publish content-addressed PNGs and project fonts.
use crate::{
    file_hash::digest_hex,
    font_metadata::{inspect_font, FontMetadata},
    font_registration::{font_filename, valid_font_metadata},
    png_header::{be, dimensions},
    transaction::{
        clear_stage, create_stage, prepare_directory, replace, valid_digest, write, Failure,
        HostReader,
    },
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{self, BufRead, BufReader, Read};

const FONT_LIMIT: usize = 32 * 1024 * 1024;

fn upload_id(bytes: &[u8]) -> String {
    digest_hex(Sha256::digest(bytes))
}

fn complete_png(bytes: &[u8]) -> Option<[u32; 2]> {
    if bytes.len() < 45 {
        return None;
    }
    let header = bytes[..26].try_into().ok()?;
    let size = dimensions(header)?;
    if &header[8..16] != b"\0\0\0\rIHDR" || !size.iter().all(|n| (1..=8192).contains(n)) {
        return None;
    }
    let mut offset = 8usize;
    let mut image_data = false;
    while offset.checked_add(12)? <= bytes.len() {
        let chunk = &bytes[offset..offset + 8];
        let count = be(&chunk[..4]) as usize;
        let end = (offset + 8).checked_add(count)?;
        let following = end.checked_add(4)?;
        if following > bytes.len()
            || crc32fast::hash(&bytes[offset + 4..end]) != be(&bytes[end..following])
        {
            return None;
        }
        match &chunk[4..] {
            b"IDAT" if count != 0 => image_data = true,
            b"IEND" => {
                return (count == 0 && image_data && following == bytes.len()).then_some(size)
            }
            _ => (),
        }
        offset = following;
    }
    None
}

fn describe(input: &[u8], bytes: &[u8]) -> Option<Vec<u8>> {
    #[derive(Serialize)]
    struct Asset {
        id: String,
        width: u32,
        height: u32,
    }
    let limit: usize = serde_json::from_slice(input).ok()?;
    if bytes.len() > limit {
        return None;
    }
    let [width, height] = complete_png(bytes)?;
    serde_json::to_vec(&Asset {
        id: upload_id(bytes),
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
}

fn matches_upload(mut file: HostReader, bytes: &[u8]) -> std::io::Result<bool> {
    let mut buffer = vec![0; bytes.len().clamp(1, 256 * 1024)];
    let mut offset = 0;
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            return Ok(offset == bytes.len());
        }
        if bytes.get(offset..offset + count) != Some(&buffer[..count]) {
            return Ok(false);
        }
        offset += count;
    }
}

fn store(input: &[u8], bytes: &[u8], font: bool) -> Result<(), Failure> {
    let Destination { id, file, existing } =
        serde_json::from_slice(input).map_err(|_| Failure::Invalid)?;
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
            if matches_upload(file, bytes).map_err(|_| Failure::Host)? {
                return Ok(());
            }
        }
    }
    prepare_directory("assets")?;
    let stage = create_stage()?;
    let temporary = format!("{stage}/asset");
    let result = write(&temporary, bytes, false).and_then(|()| replace(&temporary, &destination));
    clear_stage(&stage, result.is_err());
    result
}

fn describe_font(input: &[u8], bytes: &[u8]) -> Option<Vec<u8>> {
    #[derive(Serialize)]
    struct Font {
        id: String,
        file: String,
        #[serde(flatten)]
        metadata: FontMetadata,
    }
    let name: Option<String> = serde_json::from_slice(input).ok()?;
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
    if !(12..=FONT_LIMIT).contains(&bytes.len())
        || !matches!(&bytes[..4], b"\x00\x01\x00\x00" | b"OTTO")
    {
        return invalid_upload();
    }
    let Ok(metadata) = inspect_font(bytes) else {
        return Some(br#""invalidMetadata""#.to_vec());
    };
    if !valid_font_metadata(&metadata) {
        return Some(br#""invalidRecord""#.to_vec());
    }
    let id = upload_id(bytes);
    serde_json::to_vec(&Font {
        file: format!("font-{id}.{extension}"),
        id,
        metadata,
    })
    .ok()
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
        .or_else(|| staging.strip_prefix(".mesh-bake-"))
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

pub(crate) fn request(action: &str, args: &[u8], upload: &[u8]) -> Option<Vec<u8>> {
    match action {
        "describe-png" => describe(args, upload),
        "install-png" | "install-font" => store(args, upload, action == "install-font")
            .ok()
            .map(|()| b"true".to_vec()),
        "describe-font" => describe_font(args, upload),
        "publish-assets" => publish_prepared_assets(args)
            .ok()
            .map(|()| b"true".to_vec()),
        "publish-slot-assets" => crate::slot_assets::install(args),
        _ => None,
    }
}
