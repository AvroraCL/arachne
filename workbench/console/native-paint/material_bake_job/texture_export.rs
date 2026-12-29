//! Native 8K export. The registration and UVs are the source of samples, never
//! a scaled preview frame. Page the requested channel only, in bottom-up order.
use super::channel_png::ChannelPng;
use super::{DocumentRasters, MaterialPreview, ProjectionScene, Result, Stack, StackOptions};
use crate::document_png::encode_scanlines;
use crate::drawing_scratch::temporary_file;
use crate::glb_surface_cache::{Modeling, PreviewSurface};
use crate::live_inputs::LiveFiles;
use crate::material_atlas::{AtlasDetail, MaterialAtlas};
use crate::material_channels::LIVE_STRIDE;
use crate::uv_gutter::extend_bake_gutter;
use memmap2::MmapOptions;
use serde_json::Value;
use std::{
    io::{BufReader, BufWriter, Read, Seek, Write},
    path::Path,
    sync::Arc,
};

mod scalar;
mod rgb;

const SIDE: usize = 8192;

fn write_channel<const N: usize>(
    stack: &Stack,
    scene: &ProjectionScene,
    map: &ChannelPng,
    gutter: bool,
    mut output: impl Write,
) -> Result<()> {
    let side = scene.atlas.side;
    let mut scratch = temporary_file(&std::env::temp_dir())?;
    // Write sequentially before mapping, so disk-full errors are recoverable.
    let band_rows = (crate::capacity::memory_mib() / 256).clamp(16, 64);
    let mut plane = Vec::with_capacity(side * band_rows * N);
    for first in (0..side).step_by(band_rows) {
        let frame = stack.bake_rows::<LIVE_STRIDE>(
            side,
            Some(scene),
            false,
            first..side.min(first + band_rows),
        )?;
        plane.clear();
        map.append(&frame.maps, &mut plane);
        scratch.write_all(&plane)?;
    }
    drop(plane);
    scratch.flush()?;
    // The file is private, delete-on-close, and the sole map covers its written extent.
    let mut pages = unsafe { MmapOptions::new().map_mut(&scratch)? };
    if gutter {
        let (pixels, tail) = pages.as_chunks_mut::<N>();
        if !tail.is_empty() || pixels.len() != side * side {
            return Err("贴图分页不完整".into());
        }
        extend_bake_gutter(&scene.atlas, pixels, None, 64);
    }
    let info = map.info(side as u32, side as u32);
    let color = info.color_type;
    let mut encoded = temporary_file(&std::env::temp_dir())?;
    let mut writer = BufWriter::new(&mut encoded);
    encode_scanlines(info, &mut writer, |stream| {
        for row in pages.rchunks_exact(side * N) {
            stream.write_all(row)?;
        }
        Ok(())
    })?;
    writer.flush()?;
    drop(writer);
    encoded.rewind()?;
    let mut reader = png::Decoder::new(BufReader::new(&mut encoded)).read_info()?;
    let meta = reader.info();
    if meta.color_type != color
        || meta.width != side as u32
        || meta.height != side as u32
        || meta.bit_depth != png::BitDepth::Eight
    {
        return Err("8K 贴图回读尺寸或通道不符".into());
    }
    for (y, row) in pages.rchunks_exact(side * N).enumerate() {
        if reader.next_row()?.is_none_or(|actual| actual.data() != row) {
            return Err(format!("8K 贴图回读失败，第 {} 行像素不符", y + 1).into());
        }
    }
    reader.finish()?;
    drop(reader);
    encoded.rewind()?;
    std::io::copy(&mut encoded, &mut output)?;
    Ok(())
}

// The workbench indexes pixels from the top left. Baking uses bottom-up
// rows. Never substitute gutter pixels or a scaled preview for real coverage.
fn sample_rows(
    pixels: &[usize],
    allowed: &[u8],
    mut bake: impl FnMut(usize) -> Result<Vec<[u8; LIVE_STRIDE]>>,
) -> Result<Vec<Option<[u8; 3]>>> {
    let mut samples = vec![None; pixels.len()];
    let mut order: Vec<_> = pixels.iter().copied().enumerate().collect();
    order.sort_unstable_by_key(|&(_, p)| p);
    for group in order.chunk_by(|a, b| a.1 / SIDE == b.1 / SIDE) {
        let y = SIDE - 1 - group[0].1 / SIDE;
        let row = bake(y)?;
        for &(index, p) in group {
            let x = p % SIDE;
            if allowed[y * SIDE + x] != 0 {
                let [r, g, b, ..] = row[x];
                samples[index] = Some([r, g, b]);
            }
        }
    }
    Ok(samples)
}

pub fn export_texture(input: impl Read, output: impl Write) -> Result<()> {
    export_texture_value(serde_json::from_reader(input)?, output)
}

pub(crate) fn export_texture_value(mut config: Value, output: impl Write) -> Result<()> {
    let map =
        ChannelPng::new(config["channel"].as_str().unwrap_or_default()).ok_or("贴图通道无效")?;
    if config.get("scalarTile").is_some() {
        return scalar::export(&config, &map, output);
    }
    if let Some(tile) = config.get("rgbTile") {
        let size = tile["size"].as_u64().ok_or("无效瓦片尺寸")?;
        if !matches!(size, 512 | 1024 | 2048 | 4096 | 8192)
            || map.format == png::ColorType::Grayscale
            || config.get("inspectionPixels").is_some()
        {
            return Err("需要 RGB 瓦片".into());
        }
        let path = Path::new(tile["file"].as_str().ok_or("缺少瓦片贴图")?);
        LiveFiles::default().check(path, tile["id"].as_str().ok_or("缺少瓦片指纹")?)?;
        return rgb::write(crate::document_png::open_raster(path)?, &map, size as usize, output);
    }
    let samples = config
        .get("inspectionPixels")
        .map(|v| serde_json::from_value::<Vec<usize>>(v.clone()))
        .transpose()?;
    if let Some(points) = &samples {
        if config["channel"] != "color"
            || points.is_empty()
            || points.len() > 16384
            || points.iter().any(|&p| p >= SIDE * SIDE)
        {
            return Err("8K 采样位置无效".into());
        }
    }
    LiveFiles::default().verify(&config)?;
    let raw = &config["registration"];
    let path = Path::new(raw["reviewSource"].as_str().ok_or("缺少 GLB 原始模型")?);
    let expected = raw["files"][path.to_str().ok_or("无效模型路径")?]
        .as_str()
        .ok_or("缺少登记指纹")?;
    let uv = raw["uvSha256"].as_str().ok_or("缺少 UV 指纹")?;
    let edit: Option<Modeling> = serde_json::from_value(config["modeling"].clone())?;
    let model = PreviewSurface::open_edited(path, expected, uv, edit)?;
    let preview: MaterialPreview = serde_json::from_value(config.take())?;
    let current = preview.model_fingerprint.as_deref().unwrap_or("original");
    if preview.source.format.as_deref() != Some("glb")
        || preview.source.preserved_surface
        || preview
            .surface_sources
            .keys()
            .any(|key| key != current && key != "original")
    {
        return Err("8K 仅支持当前已登记的 GLB 表面".into());
    }
    let transferred = !preview.paint.uv_transfers.is_empty();
    let mut stack = Stack::prepare(
        preview.paint,
        &preview.assets,
        preview.material_plan,
        preview.fill_material_plans,
        DocumentRasters::default(),
        StackOptions {
            side: SIDE,
            current,
            inspect: None,
            isolated: None,
        },
        None,
    )?;
    // Old projection surfaces are fixed to the original registration resolution.
    if stack
        .layers
        .iter()
        .flatten()
        .filter_map(|l| l.decal.as_ref())
        .any(|d| d.binding.is_some())
    {
        return Err("历史投影表面需要重新绑定后才能导出 8K".into());
    }
    let (detail, _) = stack.surface_requirements(current, false);
    let source = preview.source;
    let atlas = if detail == AtlasDetail::Coverage {
        MaterialAtlas::from_coverage(
            SIDE,
            model
                .coverage(&source.material, SIDE)?
                .ok_or("当前材质没有可用的 UV")?,
        )
    } else {
        MaterialAtlas::high_surface(
            model.high_surface(&source.material)?,
            &source.cache_run,
            &source.bundle,
            detail == AtlasDetail::Top,
        )?
    };
    drop(model);
    let gutter = stack.needs_uv_gutter(transferred);
    let scene = stack.load_scene(
        source,
        1,
        false,
        &preview.surface_sources,
        current,
        None,
        Some(Arc::new(atlas)),
    )?;
    if let Some(pixels) = samples {
        let rgb = sample_rows(&pixels, &scene.atlas.allowed, |y| {
            Ok(stack
                .bake_rows::<LIVE_STRIDE>(SIDE, Some(&scene), false, y..y + 1)?
                .maps)
        })?;
        serde_json::to_writer(output, &rgb)?;
        return Ok(());
    }
    match map.format.samples() {
        1 => write_channel::<1>(&stack, &scene, &map, gutter, output),
        3 => write_channel::<3>(&stack, &scene, &map, gutter, output),
        _ => write_channel::<4>(&stack, &scene, &map, gutter, output),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inspection_flips_rows_groups_requests_and_excludes_unowned_pixels() {
        let mut allowed = vec![1; SIDE * 2];
        allowed[SIDE + 3] = 0;
        let last = SIDE * (SIDE - 1);
        let mut rows = vec![];
        let colors = sample_rows(
            &[last + 6, last - SIDE + 3, last + 4, last - SIDE + 2],
            &allowed,
            |y| {
                rows.push(y);
                let mut row = vec![[0; LIVE_STRIDE]; SIDE];
                for (x, p) in row.iter_mut().enumerate() {
                    p[0] = x as u8;
                    p[1] = y as u8;
                }
                Ok(row)
            },
        )
        .unwrap();
        assert_eq!(rows, [1, 0]);
        assert_eq!(
            colors,
            [Some([6, 0, 0]), None, Some([4, 0, 0]), Some([2, 1, 0])]
        );
    }
}
