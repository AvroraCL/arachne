//! Render and encode the workbench's image-export request in one process.

use crate::document_exr::ExrOutput;
use crate::document_png::PngOutputError;
use crate::document_proof::{ProfileOutput, Proof};
use crate::document_raster::{render_document, sample_document, DocumentInput, OutputFrame};
use crate::framed_document::{pack_channel, rgba_bands, write_channel_png, write_frame_png};
use serde::Deserialize;
use std::io::{Read, Write};
use std::path::PathBuf;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    #[serde(flatten)]
    document: DocumentInput,
    image_proof: Option<Proof>,
    image_channel: Option<usize>,
    mask_layer_id: Option<String>,
    png_depth: Option<u8>,
    export_color_space: Option<String>,
    export_profile: Option<ProfileOutput>,
    export_exr: Option<ExrOutput>,
    export_exr_file: Option<PathBuf>,
}

pub fn write_document_export(input: impl Read, mut output: impl Write) -> Result<()> {
    let mut request: Request = serde_json::from_reader(input)?;
    let frame = if let Some(size) = request.document.image_view_size {
        OutputFrame::Preview {
            size,
            resolution: None,
        }
    } else {
        OutputFrame::Canvas
    };
    request.document.merge_documents();
    if let Some(id) = request.mask_layer_id {
        return crate::layered::write_mask_export(&request.document, &id, output);
    }
    if let Some(Proof::Point { point: [x, y] }) = request.image_proof {
        let profile = request.export_profile.ok_or("取样需要目标 ICC 配置")?;
        let (sample, space) = sample_document(&request.document, [x, y, 1, 1])?;
        profile.write_bands([1, 1], space, request.image_proof.as_ref(), &mut output,
            |sink| Ok(sink(&sample)?))?;
        return Ok(output.flush()?);
    }
    if let Some(exr) = &request.export_exr {
        let doc = &request.document;
        if request.image_channel.is_none() && request.image_proof.is_none() && doc.image_view_size.is_none()
            && doc.embedded_documents.get(&doc.image_document_id).is_some_and(|board| board["bitDepth"] == 16)
        {
            let path = request.export_exr_file.as_deref().ok_or("缺少 OpenEXR 输出路径")?;
            return crate::document_raster::precision::write_exr(doc, exr, path);
        }
    }
    if let Some(channel) = request.image_channel {
        if channel > 3 { return Err("无效的 RGBA 通道".into()); }
        if request.image_proof.is_none() && request.document.image_view_size.is_none()
            && crate::document_raster::precision::write_channel(&request.document, channel, &mut output)?
        {
            return Ok(output.flush()?);
        }
    } else if let Some(profile) = &request.export_profile {
        if request.export_exr.is_none() && request.document.image_view_size.is_none()
            && crate::document_raster::precision::write_profile(
                &request.document, profile, request.image_proof.as_ref(), &mut output,
            )?
        {
            return Ok(output.flush()?);
        }
    } else if request.image_proof.is_none()
        && request.export_exr.is_none()
        && request.document.image_view_size.is_none()
        && crate::document_raster::precision::write_png(
            &request.document,
            request.png_depth == Some(16),
            request.export_color_space.as_deref(),
            &mut output,
        )?
    {
        return Ok(output.flush()?);
    }
    render_document(
        &request.document.image_document_id,
        &request.document.embedded_documents,
        &request.document.assets,
        frame,
        |pixels, side, frame, working| {
            let size = frame.target;
            if let Some(channel) = request.image_channel {
                let plane = pack_channel(pixels, side, frame, working, channel);
                write_channel_png(&plane, size, &mut output)?;
            } else if let Some(exr) = request.export_exr {
                let path = request.export_exr_file.ok_or("缺少 OpenEXR 输出路径")?;
                exr.write_frame(&path, pixels, side, frame, working)
                    .map_err(|error| format!("写入 OpenEXR 失败：{error}"))?;
            } else if let Some(profile) = request.export_profile {
                profile.write_bands(size, working, request.image_proof.as_ref(), &mut output,
                    |sink| Ok(rgba_bands(pixels, side, frame, working, sink)?))?;
            } else {
                let target = request.export_color_space.as_deref().unwrap_or(working);
                write_frame_png(pixels, side, frame, working, target, &mut output).map_err(|error| {
                        match error {
                            PngOutputError::Color => "无法转换 PNG 颜色空间",
                            PngOutputError::Encoding => "无法编码 PNG 图像",
                        }
                    })?;
            }
            Ok(output.flush()?)
        },
    )
}
