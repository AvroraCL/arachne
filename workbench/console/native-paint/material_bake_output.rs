//! Write the frozen PBR result and its UV coverage report from packed texels.

use crate::material_channels::{Channel, Pixel, CHANNELS};
use crate::document_png::{document_png_info, encode_filtered_scanlines};
use png::{ColorType, Filter};
use serde::{Deserialize, Serialize};
use crate::file_hash::digest_hex;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Fingerprints = BTreeMap<String, String>;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Inputs {
    revision: u64,
    binding_fingerprint: String,
    #[serde(default)]
    pub asset_fingerprints: Vec<String>,
    active_channels: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bake_fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) model_fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    material_fingerprint: Option<String>,
    pub draft: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Config {
    pub out: PathBuf,
    pub render_view: bool,
    // Straight bytes in the same layout as the composited texels.
    pub base: Pixel,
    #[serde(flatten)]
    pub inputs: Inputs,
}

// Separate an intentional shared UV write from a conflicting 3D write.
// A mixed flag (3) must still fail the conflict check.
pub(crate) const SHARED_UV_WRITE: u8 = 2;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Coverage {
    shared_uv_texels_written: usize,
    written_texels: usize,
    eligible_texels: usize,
    protected_texels_written: usize,
    conflict_texels_written: usize,
    conflict_texels: usize,
}

#[test]
fn shared_uv_accounting_keeps_conflicting_and_protected_writes_visible() {
    let stats = Coverage::count([&[0,0,0,1], &[1,1,1,0], &[SHARED_UV_WRITE,1,3,1], &[0;4]]);
    assert_eq!(stats.shared_uv_texels_written, 1);
    assert_eq!(stats.conflict_texels_written, 2);
    assert_eq!(stats.protected_texels_written, 1);
}

impl Coverage {
    fn count([protected, conflict, written, eligible]: [&[u8]; 4]) -> Self {
        let mut stats = Self::default();
        for (((&protected, &conflict), &written), &eligible) in
            protected.iter().zip(conflict).zip(written).zip(eligible)
        {
            stats.written_texels += usize::from(written != 0);
            stats.eligible_texels += usize::from(eligible != 0);
            stats.protected_texels_written += usize::from(written != 0 && protected != 0);
            if written == SHARED_UV_WRITE && conflict != 0 {
                stats.shared_uv_texels_written += 1;
            } else {
                stats.conflict_texels_written += usize::from(written != 0 && conflict != 0);
            }
            stats.conflict_texels += usize::from(conflict != 0);
        }
        stats
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Report<'a> {
    #[serde(flatten)]
    inputs: &'a Inputs,
    files: Fingerprints,
    #[serde(skip_serializing_if = "Option::is_none")]
    graph_source_files: Option<Fingerprints>,
    resolution: [usize; 2],
    #[serde(rename = "uv_unchanged")]
    uv_unchanged: bool,
    #[serde(flatten)]
    coverage: Coverage,
}

struct PngFile {
    output: BufWriter<File>,
    sha256: Sha256,
}

impl Write for PngFile {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let count = self.output.write(bytes)?;
        self.sha256.update(&bytes[..count]);
        Ok(count)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.output.flush()
    }
}

fn png_file(
    path: &Path,
    [width, height]: [usize; 2],
    samples: usize,
    tag: u8,
    filter: Filter,
    rows: impl FnOnce(&mut dyn Write) -> io::Result<()>,
) -> Result<String> {
    let file = OpenOptions::new().write(true).create_new(true).open(path)?;
    let mut file = PngFile {
        output: BufWriter::new(file),
        sha256: Sha256::new(),
    };
    let format = if samples == 3 {
        ColorType::Rgb
    } else {
        ColorType::Grayscale
    };
    let info = document_png_info(width as u32, height as u32, format, tag, &[]);
    encode_filtered_scanlines(info, &mut file, filter, rows)?;
    file.flush()?;
    Ok(digest_hex(file.sha256.finalize()))
}

fn write_channel(
    folder: &Path,
    size: [usize; 2],
    pixels: &[Pixel],
    channel: &Channel,
    graph: bool,
    verify: bool,
) -> Result<(String, String)> {
    let width = size[0];
    let file = if graph {
        format!("node-paint-{}.png", channel.name)
    } else {
        channel.file.to_owned()
    };
    let range = channel.start..channel.start + channel.samples;
    let mut expected = crate::file_hash::HashWriter::new(io::sink());
    let hash = png_file(
        &folder.join(&file),
        size,
        channel.samples,
        channel.png_tag(),
        Filter::Adaptive,
        |png| {
            let mut scanline = vec![0; width * channel.samples];
            // Worker UV storage starts at the bottom, PNG scanlines at the top.
            for row in pixels.rchunks_exact(width) {
                if channel.samples == 1 {
                    for (output, texel) in scanline.iter_mut().zip(row) {
                        *output = texel[channel.start];
                    }
                } else {
                    for (output, texel) in scanline.chunks_exact_mut(3).zip(row) {
                        output.copy_from_slice(&texel[range.clone()]);
                    }
                }
                if verify {
                    expected.write_all(&scanline)?;
                }
                png.write_all(&scanline)?;
            }
            Ok(())
        },
    )?;
    if verify {
        let color = if channel.samples == 3 {
            ColorType::Rgb
        } else {
            ColorType::Grayscale
        };
        crate::texture_pack::verify_pixels(
            &folder.join(&file),
            size.map(|v| v as u32),
            (color, expected.finish()?),
        )?;
    }
    Ok((file, hash))
}

fn write_base(config: &Config, size: [usize; 2], channel: &Channel) -> Result<()> {
    let [width, height] = size;
    let file = if channel.name == "color" {
        "base.png".to_owned()
    } else {
        format!("base-{}.png", channel.name)
    };
    let row = config.base[channel.start..channel.start + channel.samples].repeat(width);
    png_file(
        &config.out.join(file),
        size,
        channel.samples,
        channel.png_tag(),
        Filter::Up,
        |png| {
            for _ in 0..height {
                png.write_all(&row)?;
            }
            Ok(())
        },
    )?;
    Ok(())
}

fn write_coverage(
    config: &Config,
    size: [usize; 2],
    [protected, conflict, written, _]: [&[u8]; 4],
) -> Result<()> {
    let [width, height] = size;
    const PALETTE: [[u8; 3]; 4] = [[0, 0, 0], [232, 92, 72], [235, 169, 60], [63, 215, 182]];
    png_file(
        &config.out.join("coverage.png"),
        size,
        3,
        0,
        Filter::Adaptive,
        |png| {
            let mut row = vec![[0; 3]; width];
            for y in (0..height).rev() {
                for (offset, pixel) in row.iter_mut().enumerate() {
                    let index = y * width + offset;
                    let code = if written[index] != 0 {
                        3
                    } else if conflict[index] != 0 {
                        2
                    } else {
                        usize::from(protected[index] != 0)
                    };
                    *pixel = PALETTE[code];
                }
                png.write_all(row.as_flattened())?;
            }
            Ok(())
        },
    )?;
    Ok(())
}

pub(crate) fn write_bake(
    config: Config,
    size: [usize; 2],
    pixels: &[Pixel],
    graph: Option<&[Pixel]>,
    masks: [&[u8]; 4],
) -> Result<()> {
    let limit = if pixels.len() < 256 * 1024 {
        1
    } else {
        crate::pixel_bands::bake_limit()
    };
    write_bake_with_limit(config, size, pixels, graph, masks, limit)
}

fn write_bake_with_limit(
    config: Config,
    size: [usize; 2],
    pixels: &[Pixel],
    graph: Option<&[Pixel]>,
    masks: [&[u8]; 4],
    limit: usize,
) -> Result<()> {
    fs::create_dir_all(config.out.parent().ok_or("贴图输出目录无效")?)?;
    fs::create_dir(&config.out)?;
    let verify = !config.render_view && !config.inputs.draft;
    // A task owns one PNG stream. Pixel storage stays shared and read-only;
    // verification still decodes every production map before publication.
    enum Plane<'a> {
        Map(&'a Channel, &'a [Pixel], bool),
        Base(&'a Channel),
        Coverage,
    }
    let mut planes = vec![];
    for (data, source) in [(Some(pixels), false), (graph, true)] {
        if let Some(data) = data {
            planes.extend(
                CHANNELS
                    .iter()
                    .map(|channel| Plane::Map(channel, data, source)),
            );
        }
    }
    if !config.render_view {
        planes.push(Plane::Coverage);
        planes.extend(CHANNELS.iter().map(Plane::Base));
    }
    let write = |plane: &Plane| -> Result<Option<(String, String)>> {
        match plane {
            Plane::Map(channel, data, source) => {
                return write_channel(&config.out, size, data, channel, *source, verify).map(Some);
            }
            Plane::Base(channel) => write_base(&config, size, channel)?,
            Plane::Coverage => write_coverage(&config, size, masks)?,
        }
        Ok(None)
    };
    let mut results = vec![Ok(None); planes.len()];
    crate::pixel_bands::for_each_task(&mut results, limit, |i, slot| {
        *slot = write(&planes[i]).map_err(|e| e.to_string());
    });
    let mut files = Fingerprints::new();
    let mut graph_source_files = Fingerprints::new();
    for (plane, result) in planes.iter().zip(results) {
        if let Some((file, hash)) = result? {
            let output = if matches!(plane, Plane::Map(_, _, true)) {
                &mut graph_source_files
            } else {
                &mut files
            };
            output.insert(file, hash);
        }
    }
    let report = Report {
        inputs: &config.inputs,
        files,
        graph_source_files: config
            .inputs
            .material_fingerprint
            .as_ref()
            .map(|_| graph_source_files),
        resolution: size,
        uv_unchanged: true,
        coverage: Coverage::count(masks),
    };
    let mut file = BufWriter::new(
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(config.out.join("report.json"))?,
    );
    serde_json::to_writer(&mut file, &report)?;
    file.flush()?;
    Ok(())
}

#[test]
fn parallel_bakes_preserve_all_planes_and_fingerprints() -> Result<()> {
    let root = std::env::temp_dir().join(format!("arachne-planes-{}", uuid::Uuid::new_v4()));
    let size = [131, 77];
    let pixels: Vec<Pixel> = (0..size[0] * size[1])
        .map(|i| std::array::from_fn(|channel| (i * 7 + channel * 23) as u8))
        .collect();
    let mask: Vec<u8> = (0..pixels.len()).map(|i| (i % 4) as u8).collect();
    let graph: Vec<_> = pixels.iter().rev().copied().collect();
    for (render, draft, nodes) in [
        (false, false, true),
        (false, true, false),
        (true, false, false),
    ] {
        let bake = |limit| -> Result<BTreeMap<_, _>> {
            let folder = root.join(format!("{render}-{draft}-{limit}"));
            let config = serde_json::from_value(serde_json::json!({
                "out": folder, "renderView": render, "base": pixels[0], "revision": 1,
                "bindingFingerprint": "test", "activeChannels": [], "draft": draft,
                "materialFingerprint": nodes.then_some("nodes")
            }))?;
            write_bake_with_limit(
                config,
                size,
                &pixels,
                nodes.then_some(graph.as_slice()),
                [&mask; 4],
                limit,
            )?;
            let mut files = BTreeMap::new();
            for entry in fs::read_dir(folder)? {
                let entry = entry?;
                files.insert(entry.file_name(), fs::read(entry.path())?);
            }
            Ok(files)
        };
        let reference = bake(1)?;
        let parallel = bake(8)?;
        assert_eq!(
            reference.len(),
            1 + CHANNELS.len() * (1 + nodes as usize) + if render { 0 } else { CHANNELS.len() + 1 }
        );
        assert_eq!(reference.len(), parallel.len());
        for (file, data) in reference {
            assert!(parallel.get(&file) == Some(&data), "{file:?}");
        }
    }
    fs::remove_dir_all(root)?;
    Ok(())
}

/// # Safety
/// Both non-null pixel pointers address width * height packed texels.
/// Each mask pointer addresses that many initialized bytes. Buffers are
/// read-only for the call. Settings and error contain the specified number
/// of readable and writable bytes, respectively, and error is disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_write_material_bake_v1(
    pixels: *const Pixel,
    graph: *const Pixel,
    masks: &[*const u8; 4],
    width: usize,
    height: usize,
    settings: *const u8,
    settings_len: usize,
    error: *mut u8,
    error_len: usize,
) -> bool {
    let result = || -> Result<()> {
        crate::glb_image::checked_size(u32::try_from(width)?, u32::try_from(height)?)?;
        let count = width * height;
        let config = serde_json::from_slice(unsafe { from_raw_parts(settings, settings_len) })?;
        let pixels = unsafe { from_raw_parts(pixels, count) };
        let graph = (!graph.is_null()).then(|| unsafe { from_raw_parts(graph, count) });
        let masks = masks.map(|mask| unsafe { from_raw_parts(mask, count) });
        write_bake(config, [width, height], pixels, graph, masks)
    };
    if let Err(reason) = result() {
        let message = reason.to_string();
        let mut length = message.len().min(error_len.saturating_sub(1));
        while !message.is_char_boundary(length) {
            length -= 1;
        }
        let output = unsafe { from_raw_parts_mut(error, error_len) };
        if !output.is_empty() {
            output[..length].copy_from_slice(&message.as_bytes()[..length]);
            output[length] = 0;
        }
        return false;
    }
    true
}

#[test]
fn rectangular_bake_report_drives_both_engine_presets() -> Result<()> {
    let folder = std::env::temp_dir().join(format!("arachne-bake-{}", uuid::Uuid::new_v4()));
    let config = serde_json::from_value(serde_json::json!({
        "out": folder, "renderView": false, "base": ([0u8; 14]), "revision": 1,
        "bindingFingerprint": "test", "activeChannels": [], "draft": false
    }))?;
    let pixel = [10,20,30,40,50,60,70,80,90,100,110,120,130,140];
    write_bake(config, [3,2], &[pixel;6], None, [&[0;6];4])?;
    let report: serde_json::Value = serde_json::from_reader(File::open(folder.join("report.json"))?)?;
    let resolution = serde_json::from_value(report["resolution"].clone())?;
    let mut outputs = Vec::new();
    for preset in ["unity-hdrp", "unreal-orm"] {
        let sources = CHANNELS.iter().map(|c| (c.name.to_owned(), folder.join(c.file))).collect();
        let packed = crate::texture_pack::pack_preset(
            folder.join(preset), resolution, sources, preset.to_owned(), String::new(),
        )?;
        for (name, file) in packed.files {
            let mut reader = png::Decoder::new(std::io::BufReader::new(File::open(file)?)).read_info()?;
            let info = reader.info();
            let space = packed.texture_output["files"][&name]["colorSpace"].as_str().unwrap();
            let tag = if info.srgb.is_some() { "sRGB" } else if info.gama_chunk.is_some_and(|v| v.into_scaled() == 100_000) {
                "linear"
            } else { "untagged" };
            let row = reader.next_row()?.unwrap().data().to_vec();
            outputs.push((name, space.to_owned(), tag, row));
        }
    }
    fs::remove_dir_all(folder)?;
    assert_eq!(resolution, [3,2]);
    assert_eq!(outputs.len(), 10);
    for (name, space, tag, row) in outputs {
        assert_eq!(tag, space, "{name}");
        let expected: &[u8] = match name.rsplit('/').next().unwrap() {
            "BaseColor.png" => &[10, 20, 30, 130],
            "Height.png" => &[90],
            "Emissive.png" => &[100, 110, 120],
            "MaskMap.png" => &[40, 140, 0, 205],
            "ORM.png" => &[140, 50, 40],
            "Normal_OpenGL.png" => &[60, 70, 80],
            "Normal_DirectX.png" => &[60, 185, 80],
            _ => panic!("unexpected preset member {name}"),
        };
        assert_eq!(row, expected.repeat(3), "{name}");
    }
    Ok(())
}
