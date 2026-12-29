//! Native layered image interchange. Codecs work only inside a private
//! temporary directory. Project publication is a separate, atomic step.
use crate::{asset_png, icc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::Path;
mod editing;
mod export;
use editing::Editing;
mod mask;
pub(crate) use mask::write_mask_export;
mod ora;
mod psd;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Failure = Box<dyn std::error::Error>;

// Only a known gap in layer representation may offer a composite copy.
// A corrupt file, invalid profile or failed write remains an ordinary error.
#[derive(Debug)]
struct Unsupported(String);
impl std::fmt::Display for Unsupported {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Unsupported {}
fn unsupported(reason: impl Into<String>) -> Failure {
    Box::new(Unsupported(reason.into()))
}
fn no_composite(error: Failure) -> Failure {
    if error.is::<Unsupported>() {
        format!("{error}。文件没有内嵌合成图，请在原软件中另存兼容副本。").into()
    } else {
        error
    }
}
const MAX_LAYERS: usize = crate::capacity::IMAGE_LAYERS;
const MAX_PIXELS: u64 = 512 * 1024 * 1024;
const MAX_DEPTH: usize = 32;
// Optional interoperability metadata. Other editors can ignore it and
// still read the standard raster layers, groups and composite preview.
const BLEND_NS: &str = "https://github.com/AvroraCL/arachne/ns/1.0/";
fn check_size(width: u32, height: u32) -> Result<()> {
    if !(1..=8192).contains(&width) || !(1..=8192).contains(&height) {
        return Err("分层图像的宽高需在 1 至 8192 像素之间".into());
    }
    Ok(())
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Stack {
    width: u32,
    height: u32,
    #[serde(rename = "bitDepth")]
    bit_depth: u8,
    layers: Vec<Layer>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Layer {
    // Retain the complete placed image, including transparent margins.
    #[serde(skip)]
    keep_extent: bool,
    #[serde(default)]
    editing: Editing,
    name: String,
    #[serde(rename = "srgbBlend", default)]
    srgb_blend: bool,
    #[serde(default)]
    clipped: bool,
    visible: bool,
    opacity: f64,
    blend: String,
    x: i32,
    y: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    children: Option<Vec<Layer>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mask: Option<Mask>,
}

impl Layer {
    fn composite(file: String) -> Self {
        Self {
            name: "合成图".into(),
            keep_extent: false,
            editing: Editing::default(),
            srgb_blend: true,
            visible: true,
            opacity: 1.0,
            blend: "normal".into(),
            x: 0,
            y: 0,
            clipped: false,
            file: Some(file),
            children: None,
            mask: None,
        }
    }
}

/// A separate straight coverage channel. Its position and dimensions are
/// independent from its parent, and it must never go through ICC conversion.
#[derive(Debug, Serialize, Deserialize)]
struct Mask {
    file: String,
    x: i32,
    y: i32,
    enabled: bool,
    #[serde(default)]
    unlinked: bool,
    base: f64,
    density: f64,
    feather: f64,
}

// Paths come from our codecs only. No archive name is ever extracted.
fn stage(
    dir: &Path,
    prepared: &Path,
    layers: &[Layer],
    aliases: &BTreeMap<String, String>,
    assets: &mut BTreeMap<String, asset_png::Asset>,
    buf: &mut [u8],
) -> Result<()> {
    for layer in layers {
        let mut publish = |filename: &str| -> Result<()> {
            if !assets.contains_key(filename) {
                // Traverse in decode order. Reuse the first immutable asset
                // while preserving a distinct manifest key for each layer.
                let asset = match aliases.get(filename) {
                    Some(first) => assets.get(first).ok_or("找不到引用的图层图像")?.clone(),
                    None => asset_png::stage_asset(&dir.join(filename), prepared, buf)?,
                };
                assets.insert(filename.into(), asset);
            }
            Ok(())
        };
        if let Some(mask) = &layer.mask {
            publish(&mask.file)?;
        }
        if let Some(children) = &layer.children {
            stage(dir, prepared, children, aliases, assets, buf)?;
        } else {
            publish(layer.file.as_ref().ok_or("缺少图层图像")?)?;
        }
    }
    Ok(())
}

pub fn import(dir: &Path, format: &str, working: &str, composite: bool) -> Result<Option<String>> {
    icc::profile_bytes(working)?;
    let source = dir.join("incoming");
    if source.metadata()?.len() > 512 << 20 {
        return Err("分层文件超过 512 MiB".into());
    }
    let mut warnings = Vec::new();
    // A declined import may be retried as a composite in the same request
    // directory. Keep numbered codec files private to this attempt.
    let scratch = crate::glb_surface_cache::StageDir::create(dir, ".layers-")?;
    let mut aliases = BTreeMap::new();
    let decoded = match format {
        "ora" => ora::open_in_space(&source, &scratch.0, composite, working, Some(&mut aliases)),
        "psd" => psd::open_in_space(&source, &scratch.0, &mut warnings, composite, working),
        _ => return Err("不支持的分层格式".into()),
    };
    let stack = match decoded {
        Ok(stack) => stack,
        Err(reason) if !composite && reason.is::<Unsupported>() => {
            // No publication manifest or prepared files for an unconfirmed import.
            return Ok(Some(reason.to_string().chars().take(350).collect()));
        }
        Err(error) => return Err(error),
    };
    let prepared = dir.join("prepared");
    fs::create_dir(&prepared)?;
    let mut assets = BTreeMap::new();
    let result = stage(
        &scratch.0,
        &prepared,
        &stack.layers,
        &aliases,
        &mut assets,
        &mut vec![0; 65536],
    )
    .and_then(|()| {
        crate::new_output::write_new(&dir.join("result.json"), |out| {
            serde_json::to_writer(
                out,
                &serde_json::json!({"stack":stack,"assets":assets,"warnings":warnings}),
            )?;
            Ok(())
        })
    });
    if let Err(error) = result {
        // Only remove the directory created exclusively by this attempt.
        let _ = fs::remove_dir_all(&prepared);
        return Err(error);
    }
    Ok(None)
}

pub fn export(dir: &Path, format: &str, reader: impl Read) -> Result<()> {
    export_rgb(dir, format, reader, "srgb")
}

/// All layer colors and the compatibility preview share the same profile.
/// PSD mode 3 has three color channels. Never describe those as grayscale.
pub fn export_rgb(dir: &Path, format: &str, reader: impl Read, target: &str) -> Result<()> {
    export_copy(dir, format, reader, target, false).map(|_| ())
}

pub fn export_copy(
    dir: &Path,
    format: &str,
    reader: impl Read,
    target: &str,
    keep: bool,
) -> Result<usize> {
    let profile = icc::profile_bytes(target)?;
    if profile.get(16..20) != Some(b"RGB ") {
        return Err("分层副本仅支持 RGB 配置文件".into());
    }
    if !matches!(format, "ora" | "psd") {
        return Err("不支持的分层格式".into());
    }
    // Keep incomplete frames and channel streams out of the caller's
    // directory. Only the merged preview and finished copy are consumed.
    let work = crate::glb_surface_cache::StageDir::create(dir, ".layers-")?;
    let output = work.0.join("output");
    let (stack, count) = export::prepare(&work.0, reader, format, target, keep)?;
    if format == "psd" {
        psd::write(&stack, &work.0, &output, profile)?;
    } else {
        ora::write(&stack, &work.0, &output)?;
    }
    let preview = dir.join("merged.png");
    publish(&work.0.join("merged.png"), &preview)?;
    if let Err(error) = publish(&output, &dir.join("output")) {
        let _ = fs::remove_file(preview);
        return Err(error);
    }
    Ok(count)
}

fn publish(source: &Path, target: &Path) -> Result<()> {
    match fs::hard_link(source, target) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Err(error.into()),
        // Removable and network volumes may not support hard links.
        Err(_) => crate::new_output::write_new(target, |writer| {
            std::io::copy(&mut fs::File::open(source)?, writer)?;
            Ok(())
        }),
    }
}
