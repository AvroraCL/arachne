//! Write the frozen PBR result and its UV coverage report from packed texels.

use crate::document_png::encode_filtered_scanlines;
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
pub(crate) type Pixel = [u8; 14];
type Fingerprints = BTreeMap<String, String>;

pub(crate) struct Channel {
    pub name: &'static str,
    file: &'static str,
    pub start: usize,
    pub samples: usize,
}

pub(crate) const CHANNELS: [Channel; 8] = [
    Channel {
        name: "color",
        file: "f_16xl_BaseColor.png",
        start: 0,
        samples: 3,
    },
    Channel {
        name: "metallic",
        file: "f_16xl_metallic.png",
        start: 3,
        samples: 1,
    },
    Channel {
        name: "roughness",
        file: "f_16xl_roughness.png",
        start: 4,
        samples: 1,
    },
    Channel {
        name: "normal",
        file: "f_16xl_normal.png",
        start: 5,
        samples: 3,
    },
    Channel {
        name: "height",
        file: "f_16xl_height.png",
        start: 8,
        samples: 1,
    },
    Channel {
        name: "emission",
        file: "f_16xl_emission.png",
        start: 9,
        samples: 3,
    },
    Channel {
        name: "alpha",
        file: "f_16xl_alpha.png",
        start: 12,
        samples: 1,
    },
    Channel {
        name: "ao",
        file: "f_16xl_ao.png",
        start: 13,
        samples: 1,
    },
];

pub fn baked_material_files() -> impl ExactSizeIterator<Item = (&'static str, &'static str)> {
    CHANNELS.iter().map(|channel| (channel.name, channel.file))
}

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

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Coverage {
    written_texels: usize,
    eligible_texels: usize,
    protected_texels_written: usize,
    conflict_texels_written: usize,
    conflict_texels: usize,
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
            stats.conflict_texels_written += usize::from(written != 0 && conflict != 0);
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
    filter: Filter,
    rows: impl FnOnce(&mut dyn Write) -> io::Result<()>,
) -> Result<String> {
    let file = OpenOptions::new().write(true).create_new(true).open(path)?;
    let mut file = PngFile {
        output: BufWriter::new(file),
        sha256: Sha256::new(),
    };
    let mut info = png::Info::with_size(width as u32, height as u32);
    info.color_type = if samples == 3 {
        ColorType::Rgb
    } else {
        ColorType::Grayscale
    };
    encode_filtered_scanlines(info, &mut file, filter, rows)?;
    file.flush()?;
    Ok(digest_hex(file.sha256.finalize()))
}

fn write_maps(
    folder: &Path,
    size: [usize; 2],
    pixels: &[Pixel],
    graph: bool,
) -> Result<Fingerprints> {
    let mut files = Fingerprints::new();
    let width = size[0];
    for channel in CHANNELS {
        let file = if graph {
            format!("node-paint-{}.png", channel.name)
        } else {
            channel.file.to_owned()
        };
        let range = channel.start..channel.start + channel.samples;
        let hash = png_file(
            &folder.join(&file),
            size,
            channel.samples,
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
                    png.write_all(&scanline)?;
                }
                Ok(())
            },
        )?;
        files.insert(file, hash);
    }
    Ok(files)
}

fn write_support_images(
    config: &Config,
    size: [usize; 2],
    [protected, conflict, written, _]: [&[u8]; 4],
) -> Result<()> {
    let [width, height] = size;
    for channel in CHANNELS {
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
            Filter::Up,
            |png| {
                for _ in 0..height {
                    png.write_all(&row)?;
                }
                Ok(())
            },
        )?;
    }
    const PALETTE: [[u8; 3]; 4] = [[0, 0, 0], [232, 92, 72], [235, 169, 60], [63, 215, 182]];
    png_file(
        &config.out.join("coverage.png"),
        size,
        3,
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
    fs::create_dir_all(config.out.parent().ok_or("贴图输出目录无效")?)?;
    fs::create_dir(&config.out)?;
    let files = write_maps(&config.out, size, pixels, false)?;
    let graph_source_files = graph
        .map(|pixels| write_maps(&config.out, size, pixels, true))
        .transpose()?;
    if !config.render_view {
        write_support_images(&config, size, masks)?;
    }
    let report = Report {
        inputs: &config.inputs,
        files,
        graph_source_files: config
            .inputs
            .material_fingerprint
            .as_ref()
            .map(|_| graph_source_files.unwrap_or_default()),
        resolution: [size[1], size[0]],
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
