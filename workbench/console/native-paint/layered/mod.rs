//! Native layered image interchange. Codecs work only inside a private
//! temporary directory. Project publication is a separate, atomic step.
use crate::{asset_png, document_png, icc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{BufWriter, Read, Write};
use std::path::Path;
mod export;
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
    layers: Vec<Layer>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Layer {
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
    base: f64,
    density: f64,
    feather: f64,
}

fn stage(
    dir: &Path,
    working: &str,
    layers: &[Layer],
    assets: &mut BTreeMap<String, asset_png::Asset>,
    buf: &mut [u8],
) -> Result<()> {
    for layer in layers {
        if let Some(mask) = &layer.mask {
            let asset = asset_png::stage_asset(&dir.join(&mask.file), &dir.join("prepared"), buf)?;
            assets.insert(mask.file.clone(), asset);
        }
        if let Some(children) = &layer.children {
            stage(dir, working, children, assets, buf)?;
            continue;
        }
        let filename = layer.file.as_ref().ok_or("缺少图层图像")?;
        if assets.contains_key(filename) {
            continue;
        }
        // Paths come from our codecs only. Never copy an archive path to disk.
        let mut source = dir.join(filename);
        if working != "srgb" {
            let mut png = document_png::open_raster(&source)?;
            let (width, height) = png.info().size();
            let mut pixels = document_png::read_png_rgba(&mut png, false)?;
            source = dir.join(format!("working-{filename}"));
            let mut out = BufWriter::new(File::create_new(&source)?);
            document_png::write_working_png([width, height], "srgb", working, &mut out, |write| {
                for row in pixels.chunks_exact_mut(width as usize) {
                    write(row)?;
                }
                Ok(())
            })
            .map_err(|_| "无法转换到工程工作色彩空间")?;
            out.flush()?;
        }
        let asset = asset_png::stage_asset(&source, &dir.join("prepared"), buf)?;
        assets.insert(filename.clone(), asset);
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
    let decoded = match format {
        "ora" => ora::open(&source, dir, composite),
        "psd" => psd::open(&source, dir, &mut warnings, composite),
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
    fs::create_dir(dir.join("prepared"))?;
    let mut assets = BTreeMap::new();
    stage(
        dir,
        working,
        &stack.layers,
        &mut assets,
        &mut vec![0; 65536],
    )?;
    let mut out = BufWriter::new(File::create_new(dir.join("result.json"))?);
    serde_json::to_writer(
        &mut out,
        &serde_json::json!({"stack":stack,"assets":assets,"warnings":warnings}),
    )?;
    out.flush()?;
    Ok(None)
}

pub fn export(dir: &Path, format: &str, reader: impl Read) -> Result<()> {
    let output = dir.join("output");
    match format {
        "ora" => ora::write(&export::prepare(dir, reader, format)?, dir, &output),
        "psd" => psd::write(&export::prepare(dir, reader, format)?, dir, &output),
        _ => Err("不支持的分层格式".into()),
    }
}
