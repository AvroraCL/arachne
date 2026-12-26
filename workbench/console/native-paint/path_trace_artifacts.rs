//! Seal the browser renderer's scanlines and linear image for delivery.

use crate::{render_exr::stage_path_trace_exr, render_png::write_render_png};
use serde::{Deserialize, Serialize};
use std::{fs::File, io::Read, path::PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Linear {
    file: PathBuf,
    output: Option<PathBuf>,
    color_space: Option<String>,
    passes: Option<PathBuf>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    scanlines: PathBuf,
    png: PathBuf,
    resolution: [u32; 2],
    bit_depth: Option<u8>,
    png_space: Option<String>,
    linear: Option<Linear>,
}

#[derive(Serialize)]
pub struct Artifacts {
    png: Png,
    #[serde(rename = "exrSha256", skip_serializing_if = "Option::is_none")]
    exr_sha256: Option<String>,
}

#[derive(Serialize)]
struct Png {
    sha256: String,
    header: [u8; 26],
}

pub fn pack_path_trace_artifacts(request: &str) -> Result<Artifacts> {
    let request: Request = serde_json::from_str(request)?;
    let (depth, space) = if request.linear.is_some() {
        (8, "srgb")
    } else {
        (
            request.bit_depth.unwrap_or(8),
            request.png_space.as_deref().unwrap_or("srgb"),
        )
    };
    let sha256 = write_render_png(
        &request.scanlines,
        &request.png,
        request.resolution,
        depth,
        space,
    )?;
    let mut header = [0; 26];
    File::open(&request.png)?.read_exact(&mut header)?;
    let exr_sha256 = request
        .linear
        .map(|linear| {
            if let Some(passes) = linear.passes {
                return crate::render_layers::pack(
                    &linear.file,
                    &passes,
                    linear.output.as_deref().ok_or("缺少多层输出路径")?,
                    request.resolution,
                    request.bit_depth.unwrap_or(16),
                    linear
                        .color_space
                        .as_deref()
                        .unwrap_or(crate::render_exr_spaces::DEFAULT_EXR),
                );
            }
            stage_path_trace_exr(
                &linear.file,
                linear.output.as_deref(),
                request.resolution,
                request.bit_depth.unwrap_or(16),
                linear
                    .color_space
                    .as_deref()
                    .unwrap_or(crate::render_exr_spaces::DEFAULT_EXR),
            )
        })
        .transpose()?;
    Ok(Artifacts {
        png: Png { sha256, header },
        exr_sha256,
    })
}
