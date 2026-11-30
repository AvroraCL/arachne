//! Render and encode the workbench's image-export request in one process.

use crate::document_exr::ExrOutput;
use crate::document_png::PngOutputError;
use crate::document_proof::{ProfileOutput, Proof};
use crate::document_raster::{render_document, OutputFrame};
use crate::framed_document::{encode_frame_png, pack_frame};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Paint {
    image_documents: HashMap<String, Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    paint: Paint,
    assets: IndexMap<String, PathBuf>,
    #[serde(default)]
    embedded_documents: HashMap<String, Value>,
    image_document_id: String,
    image_view_size: Option<[usize; 2]>,
    image_proof: Option<Proof>,
    export_color_space: Option<String>,
    export_profile: Option<ProfileOutput>,
    export_exr: Option<ExrOutput>,
    export_exr_file: Option<PathBuf>,
}

pub fn write_document_export(input: impl Read, mut output: impl Write) -> Result<()> {
    let mut request: Request = serde_json::from_reader(input)?;
    let point = match request.image_proof {
        Some(Proof::Point { point }) => Some(point),
        _ => None,
    };
    let frame = if let Some(point) = point {
        OutputFrame::Point(point)
    } else if let Some(size) = request.image_view_size {
        OutputFrame::Preview(size)
    } else {
        OutputFrame::Canvas
    };
    // The top-level snapshot includes the selected visible layers. Nested
    // sources keep their own document geometry and working color spaces.
    request
        .embedded_documents
        .extend(request.paint.image_documents);
    render_document(
        &request.image_document_id,
        &request.embedded_documents,
        &request.assets,
        frame,
        |pixels, side, frame, working| {
            let mut size = frame.target;
            if let Some(exr) = request.export_exr {
                let path = request.export_exr_file.ok_or("缺少 OpenEXR 输出路径")?;
                let pixels = pack_frame(pixels, side, frame, working);
                exr.write(&path, &pixels, size, working)
                    .map_err(|error| format!("写入 OpenEXR 失败：{error}"))?;
            } else if let Some(profile) = request.export_profile {
                let packed = pack_frame(pixels, side, frame, working);
                let pixels = match point {
                    Some([x, y]) if size != [1, 1] => {
                        let selected = &packed[y * size[0] + x..][..1];
                        size = [1, 1];
                        selected
                    }
                    _ => packed.as_slice(),
                };
                output.write_all(&profile.encode(pixels, size, working, request.image_proof)?)?;
            } else {
                let target = request.export_color_space.as_deref().unwrap_or(working);
                let png =
                    encode_frame_png(pixels, side, frame, working, target).map_err(|error| {
                        match error {
                            PngOutputError::Color => "无法转换 PNG 颜色空间",
                            PngOutputError::Encoding => "无法编码 PNG 图像",
                        }
                    })?;
                output.write_all(&png)?;
            }
            Ok(output.flush()?)
        },
    )
}
