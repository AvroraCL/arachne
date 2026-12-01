//! Verify and publish content-addressed PNGs and project fonts.
use crate::{
    file_hash::digest_hex,
    font_metadata::{inspect_font, FontMetadata},
    font_registration::{font_filename, valid_font_metadata},
    transaction::{prepare_directory, replace, valid_digest, Failure, HostReader},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{self, BufRead, BufReader};

pub const FONT_UPLOAD_LIMIT: u64 = 32 * 1024 * 1024;
pub const INVALID_FONT_UPLOAD: &str = "请选择有效的 TTF 或 OTF 字体（最大 32 MiB）";

#[derive(Serialize)]
pub struct PreparedFont {
    pub id: String,
    pub file: String,
    #[serde(flatten)]
    metadata: FontMetadata,
}

pub fn describe_font(name: &str, bytes: &[u8]) -> Result<PreparedFont, &'static str> {
    let extension = name
        .rsplit_once('.')
        .map(|(_, suffix)| suffix)
        .and_then(|suffix| {
            ["ttf", "otf"]
                .into_iter()
                .find(|ext| suffix.eq_ignore_ascii_case(ext))
        })
        .ok_or(INVALID_FONT_UPLOAD)?;
    if !(12..=FONT_UPLOAD_LIMIT as usize).contains(&bytes.len())
        || !matches!(&bytes[..4], b"\x00\x01\x00\x00" | b"OTTO")
    {
        return Err(INVALID_FONT_UPLOAD);
    }
    let metadata = inspect_font(bytes).map_err(|_| "无法读取该字体的家族、字形或字重")?;
    if !valid_font_metadata(&metadata) {
        return Err("工程字体登记无效");
    }
    let id = digest_hex(Sha256::digest(bytes));
    Ok(PreparedFont {
        file: format!("font-{id}.{extension}"),
        id,
        metadata,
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

fn valid_stage(staging: &str) -> bool {
    staging
        .strip_prefix(".file-import-")
        .or_else(|| staging.strip_prefix(".mesh-bake-"))
        .is_some_and(|suffix| suffix.len() == 6 && suffix.bytes().all(|byte| byte.is_ascii_alphanumeric()))
}

fn publish(staging: &str, name: &str, destination: &str, existing: bool) -> Result<(), Failure> {
    let source = format!("{staging}/prepared/{name}");
    let target = format!("assets/{destination}");
    if existing {
        if let Some(file) = HostReader::open(&target)? {
            let staged = HostReader::open(&source)?.ok_or(Failure::Host)?;
            if same_contents(file, staged).map_err(|_| Failure::Host)? {
                return Ok(());
            }
        }
    }
    replace(&source, &target)
}

fn publish_prepared_assets(bytes: &[u8]) -> Result<(), Failure> {
    let (staging, assets): (&str, Vec<(&str, &str, bool)>) =
        serde_json::from_slice(bytes).map_err(|_| Failure::Invalid)?;
    if !valid_stage(staging)
        || assets
            .iter()
            .any(|(id, name, _)| !valid_digest(id) || *name != format!("paint-{id}.png"))
    {
        return Err(Failure::Invalid);
    }
    prepare_directory("assets")?;
    for (_, name, existing) in assets {
        publish(staging, name, name, existing)?;
    }
    Ok(())
}

fn publish_font(bytes: &[u8]) -> Result<(), Failure> {
    #[derive(Deserialize)]
    struct FontUpload<'a> {
        staging: &'a str,
        id: &'a str,
        source: &'a str,
        destination: &'a str,
        existing: bool,
    }
    let FontUpload { staging, id, source, destination, existing } =
        serde_json::from_slice(bytes).map_err(|_| Failure::Invalid)?;
    if !valid_stage(staging) || !valid_digest(id) || !font_filename(id, source) || !font_filename(id, destination) {
        return Err(Failure::Invalid);
    }
    prepare_directory("assets")?;
    publish(staging, source, destination, existing)
}

pub(crate) fn request(action: &str, args: &[u8]) -> Option<Vec<u8>> {
    let result = match action {
        "publish-assets" => publish_prepared_assets(args),
        "publish-font" => publish_font(args),
        "publish-slot-assets" => return crate::slot_assets::install(args),
        _ => return None,
    };
    result.ok().map(|()| b"true".to_vec())
}
