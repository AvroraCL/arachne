//! Stream PNG channels into the workbench's engine-specific export presets.

use png::{BitDepth, ColorType, Decoder, DeflateCompression, Encoder, Filter, Info, ScaledFloat, SrgbRenderingIntent};
use serde::Deserialize;
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, BufWriter, Write};
use std::path::{Component, Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Reader = png::Reader<BufReader<File>>;

#[derive(Deserialize)]
struct Config {
    out: PathBuf,
    resolution: [u32; 2],
    sources: HashMap<String, PathBuf>,
    files: Vec<Recipe>,
}

#[derive(Deserialize)]
struct Recipe {
    name: String,
    #[serde(flatten)]
    operation: Operation,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Operation {
    Copy { copy: String },
    Merge {
        bands: Vec<Band>,
        #[serde(rename = "colorSpace")]
        color_space: Space,
    },
}

#[derive(Deserialize)]
enum Space {
    #[serde(rename = "sRGB")]
    Srgb,
    #[serde(rename = "linear")]
    Linear,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Band {
    Constant(u8),
    Channel(String),
}

#[derive(Clone, Copy)]
enum Sample {
    Constant(u8),
    Channel { source: usize, stride: usize, offset: usize, invert: u8 },
}

enum Pixels {
    Scanlines(Box<Reader>),
    Interlaced { pixels: Vec<u8>, stride: usize },
}

struct Source {
    pixels: Pixels,
    color: ColorType,
}

impl Source {
    fn open(path: &Path, size: [u32; 2]) -> Result<Self> {
        let mut reader = Decoder::new(BufReader::new(File::open(path)?)).read_info()?;
        let info = reader.info();
        if [info.width, info.height] != size || info.bit_depth != BitDepth::Eight ||
            info.color_type == ColorType::Indexed || info.frame_control.is_some_and(|frame|
                frame.width != info.width || frame.height != info.height || frame.x_offset != 0 || frame.y_offset != 0) {
            return Err("贴图输出需要与预览尺寸一致的 8 位 PNG 源图像".into());
        }
        let color = info.color_type;
        let pixels = if info.interlaced {
            let buffer_size = reader.output_buffer_size().ok_or("贴图尺寸超出像素缓冲范围")?;
            let mut pixels = vec![0; buffer_size];
            let frame = reader.next_frame(&mut pixels)?;
            reader.finish()?;
            Pixels::Interlaced { pixels, stride: frame.line_size }
        } else {
            Pixels::Scanlines(Box::new(reader))
        };
        Ok(Self { pixels, color })
    }

    fn row(&mut self, y: usize) -> Result<&[u8]> {
        match &mut self.pixels {
            Pixels::Scanlines(reader) => Ok(reader.next_row()?.ok_or("贴图 PNG 提前结束")?.data()),
            Pixels::Interlaced { pixels, stride } => Ok(&pixels[y * *stride..(y + 1) * *stride]),
        }
    }

    fn finish(&mut self) -> Result<()> {
        if let Pixels::Scanlines(reader) = &mut self.pixels {
            reader.finish()?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn pack_preserves_alpha_and_tags_while_merging_and_inverting_channels() {
        let folder = std::env::temp_dir().join(format!("arachne-texture-pack-{}", std::process::id()));
        fs::create_dir(&folder).unwrap();
        let (color, alpha, output) = (folder.join("色彩.png"), folder.join("alpha.png"), folder.join("结果 贴图"));
        let write = |path: &Path, color, bytes| {
            let mut encoder = Encoder::new(File::create(path).unwrap(), 2, 1);
            encoder.set_color(color);
            encoder.write_header().unwrap().write_image_data(bytes).unwrap();
        };
        write(&color, ColorType::Rgb, &[0, 127, 255, 255, 30, 20]);
        write(&alpha, ColorType::Grayscale, &[64, 200]);
        let config = folder.join("preset.json");
        fs::write(&config, json!({
            "out":output,"resolution":[2,1],"sources":{"color":color,"alpha":alpha},
            "files":[
                {"name":"BaseColor.png","colorSpace":"sRGB","bands":["color.R","color.G","color.B","alpha"]},
                {"name":"MaskMap.png","colorSpace":"linear","bands":["color.B","color.R",0,"!alpha"]},
                {"name":"Copied.png","colorSpace":"sRGB","copy":"color"}
            ]
        }).to_string()).unwrap();
        pack_config(&config).unwrap();
        let read = |name: &str| {
            let file = BufReader::new(File::open(output.join(name)).unwrap());
            let mut png = Decoder::new(file).read_info().unwrap();
            let mut row = [0; 8];
            let frame = png.next_frame(&mut row).unwrap();
            assert_eq!(frame.color_type, ColorType::Rgba);
            (row, png.info().srgb, png.info().gama_chunk.map(|gamma| gamma.into_scaled()))
        };
        assert_eq!(read("BaseColor.png"), ([0, 127, 255, 64, 255, 30, 20, 200],
            Some(SrgbRenderingIntent::Perceptual), None));
        assert_eq!(read("MaskMap.png"), ([255, 0, 0, 191, 20, 255, 0, 55], None, Some(100_000)));
        assert_eq!(fs::read(output.join("Copied.png")).unwrap(), fs::read(color).unwrap());
        fs::remove_dir_all(folder).unwrap();
    }
}

fn channel_offset(color: ColorType, channel: &str) -> Result<usize> {
    match (color, channel) {
        (_, "") | (ColorType::Rgb | ColorType::Rgba, "R") | (ColorType::Grayscale | ColorType::GrayscaleAlpha, "L") => Ok(0),
        (ColorType::Rgb | ColorType::Rgba, "G") | (ColorType::GrayscaleAlpha, "A") => Ok(1),
        (ColorType::Rgb | ColorType::Rgba, "B") => Ok(2),
        (ColorType::Rgba, "A") => Ok(3),
        _ => Err(format!("贴图 PNG 缺少 {channel} 通道").into()),
    }
}

fn decode_recipe<'a>(
    config: &'a Config, bands: &'a [Band], sources: &mut Vec<Source>,
) -> Result<Vec<Sample>> {
    let mut opened = HashMap::new();
    bands.iter().map(|band| match band {
        Band::Constant(value) => Ok(Sample::Constant(*value)),
        Band::Channel(text) => {
            let (text, invert) = text.strip_prefix('!').map_or((text.as_str(), 0), |text| (text, 255));
            let (name, channel) = text.split_once('.').unwrap_or((text, ""));
            let source = if let Some(&i) = opened.get(name) {
                i
            } else {
                let path = config.sources.get(name).ok_or("贴图输出缺少对应的源贴图")?;
                let i = sources.len();
                sources.push(Source::open(path, config.resolution)?);
                opened.insert(name, i);
                i
            };
            let color = sources[source].color;
            Ok(Sample::Channel { source, stride: color.samples(), offset: channel_offset(color, channel)?, invert })
        }
    }).collect()
}

fn merge(config: &Config, bands: &[Band], color_space: &Space, target: &Path) -> Result<()> {
    let [width, height] = config.resolution;
    let mut info = Info::with_size(width, height);
    info.color_type = match bands.len() {
        3 => ColorType::Rgb,
        4 => ColorType::Rgba,
        _ => return Err("贴图输出只支持 RGB 或 RGBA 预设".into()),
    };
    info.bit_depth = BitDepth::Eight;
    match color_space {
        Space::Srgb => info.srgb = Some(SrgbRenderingIntent::Perceptual),
        Space::Linear => info.source_gamma = Some(ScaledFloat::from_scaled(100_000)),
    }

    let mut sources = Vec::new();
    let plan = decode_recipe(config, bands, &mut sources)?;
    let row_size = (width as usize).checked_mul(plan.len()).ok_or("贴图尺寸超出像素缓冲范围")?;
    let mut row = vec![0u8; row_size];
    let output = OpenOptions::new().write(true).create_new(true).open(target)?;
    let mut encoder = Encoder::with_info(BufWriter::new(output), info)?;
    encoder.set_filter(Filter::Adaptive);
    encoder.set_deflate_compression(DeflateCompression::Level(3));
    let mut png = encoder.write_header()?;
    let mut stream = png.stream_writer()?;
    for y in 0..height as usize {
        let mut scanlines = [&[][..]; 4];
        for (slot, source) in scanlines.iter_mut().zip(&mut sources) {
            *slot = source.row(y)?;
        }
        for (c, band) in plan.iter().enumerate() {
            let dst = row[c..].iter_mut().step_by(plan.len());
            match *band {
                Sample::Constant(value) => dst.for_each(|pixel| *pixel = value),
                Sample::Channel { source, stride, offset, invert } => {
                    for (pixel, source) in dst.zip(scanlines[source][offset..].iter().step_by(stride)) {
                        *pixel = *source ^ invert;
                    }
                }
            }
        }
        stream.write_all(&row)?;
    }
    for source in &mut sources {
        source.finish()?;
    }
    stream.finish()?;
    png.finish()?;
    Ok(())
}

pub(crate) fn pack_config(path: &Path) -> Result<()> {
    let config: Config = serde_json::from_reader(BufReader::new(File::open(path)?))?;
    fs::create_dir_all(config.out.parent().ok_or("贴图输出路径无效")?)?;
    fs::create_dir(&config.out)?;
    for item in &config.files {
        let mut name = Path::new(&item.name).components();
        if !matches!(name.next(), Some(Component::Normal(_))) || name.next().is_some() {
            return Err("贴图输出文件名无效".into());
        }
        let target = config.out.join(&item.name);
        match &item.operation {
            Operation::Copy { copy } => {
                let source = config.sources.get(copy).ok_or("贴图输出缺少对应的源贴图")?;
                fs::copy(source, target)?;
            }
            Operation::Merge { bands, color_space } => merge(&config, bands, color_space, &target)?,
        }
    }
    Ok(())
}
