//! ICC image copies, ink inspection and exported device pixels.

use crate::color_pixels::unit_byte;
use crate::document_png::{encode_scanlines, luma_byte};
use crate::icc::{profile, profile_bytes, transform, Transform8};
use crate::transfer::{document_transfer, select_transfer, TransferRgb};
use lcms2::{ColorSpaceSignature, Flags, Intent, PixelFormat, Transform};
use png::{ColorType, Info};
use rusty_tiff::encoder::{colortype, ColorType as TiffColor, Compression, TiffEncoder};
use rusty_tiff::{tags::photometric, Tag, Value};
use serde::Deserialize;
use std::borrow::Cow;
use std::io::{Cursor, Write};
use std::path::PathBuf;
use std::ptr::null_mut;
use std::slice::from_raw_parts;

#[derive(Clone, Copy, Deserialize)]
enum Mode {
    #[serde(rename = "RGB")]
    Rgb,
    #[serde(rename = "GRAY")]
    Gray,
    #[serde(rename = "CMYK")]
    Cmyk,
    #[serde(rename = "LAB")]
    Lab,
}

impl Mode {
    fn format(self) -> PixelFormat {
        match self {
            Self::Rgb => PixelFormat::RGBA_8,
            Self::Gray => PixelFormat::GRAY_8,
            Self::Cmyk => PixelFormat::CMYK_8,
            Self::Lab => PixelFormat::Lab_8,
        }
    }

    fn signature(self) -> ColorSpaceSignature {
        match self {
            Self::Rgb => ColorSpaceSignature::RgbData,
            Self::Gray => ColorSpaceSignature::GrayData,
            Self::Cmyk => ColorSpaceSignature::CmykData,
            Self::Lab => ColorSpaceSignature::LabData,
        }
    }

    fn opaque(self) -> bool {
        matches!(self, Self::Cmyk | Self::Lab)
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Rendering {
    Perceptual,
    Relative,
    Saturation,
    Absolute,
}

impl From<Rendering> for Intent {
    fn from(value: Rendering) -> Self {
        match value {
            Rendering::Perceptual => Self::Perceptual,
            Rendering::Relative => Self::RelativeColorimetric,
            Rendering::Saturation => Self::Saturation,
            Rendering::Absolute => Self::AbsoluteColorimetric,
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
pub(crate) enum Plate {
    C,
    M,
    Y,
    K,
    #[serde(rename = "limit")]
    Limit,
}

impl Plate {
    fn ink(self) -> Option<usize> {
        match self {
            Self::C => Some(0),
            Self::M => Some(1),
            Self::Y => Some(2),
            Self::K => Some(3),
            Self::Limit => None,
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(untagged)]
pub(crate) enum Proof {
    Point { point: [usize; 2] },
    View {
        space: String,
        paper: bool,
        plate: Option<Plate>,
        #[serde(rename = "inkLimit")]
        ink_limit: Option<f64>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Options {
    source_space: String,
    mode: Mode,
    intent: Rendering,
    black_point: bool,
    proof: Option<Proof>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileOutput {
    file: PathBuf,
    mode: Mode,
    intent: Rendering,
    #[serde(default)]
    black_point: bool,
}

impl ProfileOutput {
    pub(crate) fn write_bands(
        &self, [width, height]: [usize; 2], space: &str,
        proof: Option<&Proof>, output: &mut dyn Write,
        feed: impl FnOnce(&mut BandSink<'_>) -> std::result::Result<(), Box<dyn std::error::Error>>,
    ) -> std::result::Result<(), Box<dyn std::error::Error>> {
        let target = std::fs::read(&self.file).map_err(|_| "无法读取目标 ICC 文件")?;
        let inspecting = proof.is_some();
        let options = Options {
            source_space: space.to_owned(), mode: self.mode, intent: self.intent,
            black_point: self.black_point, proof: proof.cloned(),
        };
        // PNG accepts only io::Error from its scanline callback. Preserve
        // the underlying layer or asset error for the workbench.
        let mut cause = None;
        let result = write_copy([width as u32, height as u32], |sink| {
            feed(sink).map_err(|err| {
                cause = Some(err);
                std::io::Error::other("图像合成失败")
            })
        }, options, &target, output);
        if let Some(err) = cause { return Err(err); }
        Ok(result.map_err(|error| match error {
            Error::Encoding => "无法编码 ICC 输出图像",
            Error::Conversion if inspecting => "此 ICC 缺少校样所需的颜色转换，可直接尝试导出副本",
            Error::Conversion => "ICC 配置不支持所选输出转换，请使用有效的目标设备配置",
        })?)
    }
}

#[derive(Clone, Copy)]
enum Error {
    Conversion = 1,
    Encoding = 2,
}

type Result<T> = std::result::Result<T, Error>;

struct Paper {
    linear: [f32; 256],
    encode: TransferRgb,
    params: [f32; 3],
    gray: bool,
    lookup: Option<Vec<[u8; 256]>>,
}

impl Paper {
    fn new(
        space: &str,
        gray: bool,
        count: usize,
    ) -> Self {
        let decode = document_transfer(space, false);
        let encode = document_transfer(space, true);
        let curve = select_transfer::<false>(decode.kind);
        let params = decode.curve.map(|value| value as f32);
        let mut linear = [0.0; 256];
        for (code, sample) in linear.iter_mut().enumerate() {
            *sample = curve([code as f32 / 255.0; 3], params, false)[0];
        }
        let mut paper = Self {
            linear,
            encode: select_transfer::<true>(encode.kind),
            params: encode.curve.map(|value| value as f32),
            gray,
            lookup: None,
        };
        // For large colored images there are only 256 * 256 possible
        // straight-byte/coverage pairs for each independent channel.
        if count > 65536 {
            paper.lookup = Some(
                (0..=255)
                    .map(|alpha| std::array::from_fn(|c| paper.blend([c as u8; 3], alpha)[0]))
                    .collect(),
            );
        }
        paper
    }

    fn blend(&self, rgb: [u8; 3], alpha: u8) -> [u8; 3] {
        let alpha = f32::from(alpha) / 255.0;
        let mut light = rgb.map(|v| self.linear[usize::from(v)]);
        if self.gray {
            light = [crate::transfer::gray(light); 3];
        }
        let on_paper = light.map(|c| c * alpha + 1.0 - alpha);
        (self.encode)(on_paper, self.params, self.gray).map(unit_byte)
    }

    fn pixel(&self, [r, g, b, a]: [u8; 4]) -> [u8; 3] {
        match a {
            0 => [255; 3],
            255 if !self.gray => [r, g, b],
            _ => match &self.lookup {
                Some(table) if !self.gray || r == g && g == b => {
                    [r, g, b].map(|v| table[a as usize][v as usize])
                }
                _ => self.blend([r, g, b], a),
            },
        }
    }
}

struct SourceRow {
    gray: bool,
    paper: Option<Paper>,
    scratch: Vec<u8>,
}

const PAPER_STRIP_ROWS: usize = 128;

impl SourceRow {
    fn prepare<'a>(&'a mut self, pixels: &'a [[u8; 4]], blend_paper: bool) -> &'a [u8] {
        let paper = self.paper.as_ref().filter(|_| !self.gray || blend_paper);
        match (paper, self.gray) {
            (None, false) => pixels.as_flattened(),
            (None, true) => {
                for (out, pixel) in self.scratch.iter_mut().zip(pixels) {
                    *out = pixel[0];
                }
                &self.scratch
            }
            (Some(paper), true) => {
                for (out, &pixel) in self.scratch.iter_mut().zip(pixels) {
                    *out = paper.pixel(pixel)[0];
                }
                &self.scratch
            }
            (Some(paper), false) => {
                for (out, &pixel) in self.scratch.as_chunks_mut::<4>().0.iter_mut().zip(pixels) {
                    let [r, g, b] = paper.pixel(pixel);
                    *out = [r, g, b, 255];
                }
                &self.scratch
            }
        }
    }
}

type BandSink<'a> = dyn FnMut(&[[u8; 4]]) -> std::io::Result<()> + 'a;

// Grayscale on paper neutralizes a complete 128-row strip if any of its
// pixels is translucent. Keep that decision independent of tile boundaries.
fn visit_rows(
    [width, height]: [u32; 2], gray_paper: bool,
    feed: impl FnOnce(&mut BandSink<'_>) -> std::io::Result<()>,
    mut visit: impl FnMut(&[[u8; 4]], bool) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let (w, h) = (width as usize, height as usize);
    let mut rows = 0;
    let mut strip = Vec::new();
    feed(&mut |band| {
        if band.len() % w != 0 || band.len() / w > h - rows {
            return Err(std::io::Error::other("ICC 输出行尺寸无效"));
        }
        for line in band.chunks_exact(w) {
            rows += 1;
            if !gray_paper {
                visit(line, false)?;
                continue;
            }
            strip.extend_from_slice(line);
            if rows % PAPER_STRIP_ROWS == 0 || rows == h {
                let blend = strip.iter().any(|px| px[3] != 255);
                for row in strip.chunks_exact(w) {
                    visit(row, blend)?;
                }
                strip.clear();
            }
        }
        Ok(())
    })?;
    if rows != h {
        return Err(std::io::Error::other("ICC 输出行不完整"));
    }
    Ok(())
}

fn write_copy(
    size: [u32; 2],
    feed: impl FnOnce(&mut BandSink<'_>) -> std::io::Result<()>,
    options: Options,
    target_bytes: &[u8],
    output: &mut dyn Write,
) -> Result<()> {
    let [width, height] = size;
    let source_bytes = profile_bytes(&options.source_space).map_err(|_| Error::Conversion)?;
    let source = profile(source_bytes).map_err(|_| Error::Conversion)?;
    let target = profile(target_bytes).map_err(|_| Error::Conversion)?;
    let mode = options.mode;
    if target.color_space() != mode.signature() {
        return Err(Error::Conversion);
    }
    let gray = source.color_space() == ColorSpaceSignature::GrayData;
    let source_format = if gray {
        PixelFormat::GRAY_8
    } else {
        PixelFormat::RGBA_8
    };
    let target_format = mode.format();
    let target_step = target_format.bytes_per_pixel();
    let flags = if options.black_point {
        Flags::BLACKPOINT_COMPENSATION
    } else {
        Flags::default()
    };
    let to_device: Transform8 = Transform::new_flags(
        &source,
        source_format,
        &target,
        target_format,
        options.intent.into(),
        flags,
    )
    .map_err(|_| Error::Conversion)?;
    let opaque = mode.opaque();
    let paper = if opaque {
        Some(Paper::new(
            &options.source_space,
            gray,
            width as usize * height as usize,
        ))
    } else {
        None
    };
    let gray_paper = gray && opaque;
    let mut source_row = SourceRow {
        gray,
        paper,
        scratch: vec![0; width as usize * source_format.bytes_per_pixel()],
    };

    if let Some(proof) = options.proof {
        match proof {
            Proof::Point { .. } => {
                if width != 1 || height != 1 || !matches!(mode, Mode::Cmyk) {
                    return Err(Error::Conversion);
                }
                let mut ink = vec![0; target_step];
                visit_rows(size, gray_paper, feed, |row, blend| {
                    to_device.transform_pixels(source_row.prepare(row, blend), &mut ink);
                    Ok(())
                }).map_err(|_| Error::Encoding)?;
                return output.write_all(&ink).map_err(|_| Error::Encoding);
            }
            Proof::View {
                space,
                paper,
                plate,
                ink_limit,
            } => {
                let display_bytes = profile_bytes(&space).map_err(|_| Error::Conversion)?;
                let display = profile(display_bytes).map_err(|_| Error::Conversion)?;
                if display.color_space() != ColorSpaceSignature::RgbData {
                    return Err(Error::Conversion);
                }
                let left = if source_bytes == display_bytes {
                    None
                } else {
                    Some(
                        transform(&source, source_format, &display, PixelFormat::RGBA_8)
                            .map_err(|_| Error::Conversion)?,
                    )
                };
                let ink = plate.and_then(Plate::ink);
                let right: Option<Transform8> = if ink.is_some() {
                    None
                } else {
                    let intent = if paper {
                        Intent::AbsoluteColorimetric
                    } else {
                        Intent::RelativeColorimetric
                    };
                    Some(
                        Transform::new(
                            &target,
                            target_format,
                            &display,
                            PixelFormat::RGBA_8,
                            intent,
                        )
                        .map_err(|_| Error::Conversion)?,
                    )
                };
                if (ink.is_some() || ink_limit.is_some()) && !matches!(mode, Mode::Cmyk) {
                    return Err(Error::Conversion);
                }
                let mut info = Info::with_size(width * 2, height);
                info.color_type = ColorType::Rgba;
                info.icc_profile = Some(Cow::Borrowed(display_bytes));
                return encode_scanlines(info, output, |stream| {
                    let mut pair = vec![[0u8; 4]; 2 * width as usize];
                    let mut device = vec![0; width as usize * target_step];
                    let threshold = ink_limit.map(|limit| limit * 255.0 / 100.0);
                    visit_rows(size, gray_paper, feed, |source, blend| {
                        let prepared = source_row.prepare(source, blend);
                        to_device.transform_pixels(prepared, &mut device);
                        let (before, after) = pair.split_at_mut(width as usize);
                        if let Some(convert) = &left {
                            convert.transform_pixels(prepared, before.as_flattened_mut());
                        } else {
                            before.as_flattened_mut().copy_from_slice(prepared);
                        }
                        if let Some(ink) = ink {
                            for (out, pixel) in after.iter_mut().zip(device.as_chunks::<4>().0) {
                                out.fill(255 - pixel[ink]);
                            }
                        } else if let Some(convert) = &right {
                            convert.transform_pixels(&device, after.as_flattened_mut());
                        }
                        if let Some(threshold) = threshold {
                            for (color, inks) in after.iter_mut().zip(device.as_chunks::<4>().0) {
                                let total = inks.iter().map(|&v| u16::from(v)).sum::<u16>();
                                let gray = luma_byte([color[0], color[1], color[2]]);
                                *color = if f64::from(total) > threshold {
                                    [241, 113, 46, 255]
                                } else {
                                    [gray, gray, gray, 255]
                                };
                            }
                        }
                        for ((before, after), pixel) in before.iter_mut().zip(after).zip(source) {
                            let a = if opaque { 255 } else { pixel[3] };
                            before[3] = a;
                            after[3] = a;
                        }
                        stream.write_all(pair.as_flattened())
                    })
                })
                .map_err(|_| Error::Encoding);
            }
        }
    }

    if opaque {
        let line = width as usize * target_step;
        let mut device = vec![0; line * height as usize];
        let mut rows = device.chunks_exact_mut(line);
        visit_rows(size, gray_paper, feed, |row, blend| {
            let out = rows.next().ok_or_else(|| std::io::Error::other("ICC 输出行越界"))?;
            to_device.transform_pixels(source_row.prepare(row, blend), out);
            Ok(())
        }).map_err(|_| Error::Encoding)?;
        let tiff = if matches!(mode, Mode::Cmyk) {
            write_tiff::<colortype::CMYK8>(size, &device, target_bytes, photometric::SEPARATED)
        } else {
            for cell in device.as_chunks_mut::<3>().0 {
                // TIFF CIELab stores signed a/b rather than biased ICC Lab bytes.
                cell[1] ^= 0x80;
                cell[2] ^= 0x80;
            }
            write_tiff::<colortype::RGB8>(size, &device, target_bytes, photometric::CIELAB)
        }?;
        output.write_all(&tiff).map_err(|_| Error::Encoding)
    } else {
        let mut png = Info::with_size(width, height);
        let gray = matches!(mode, Mode::Gray);
        png.color_type = if gray {
            ColorType::GrayscaleAlpha
        } else {
            ColorType::Rgba
        };
        png.icc_profile = Some(Cow::Borrowed(target_bytes));
        encode_scanlines(png, output, |stream| {
            let mut device = vec![0; width as usize * target_step];
            let mut gray_alpha = vec![[0; 2]; if gray { width as usize } else { 0 }];
            visit_rows(size, gray_paper, feed, |pixels, blend| {
                to_device.transform_pixels(source_row.prepare(pixels, blend), &mut device);
                if gray {
                    for ((out, &light), pixel) in gray_alpha.iter_mut().zip(&device).zip(pixels) {
                        *out = [light, pixel[3]];
                    }
                    stream.write_all(gray_alpha.as_flattened())?;
                } else {
                    for (out, pixel) in device.as_chunks_mut::<4>().0.iter_mut().zip(pixels) {
                        out[3] = pixel[3];
                    }
                    stream.write_all(&device)?;
                }
                Ok(())
            })
        })
        .map_err(|_| Error::Encoding)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gray_paper_decisions_follow_original_strips_even_when_bands_cross_them() {
        let mut pixels = vec![[0, 0, 0, 255]; 3 * 265];
        pixels[127 * 3 + 2][3] = 254;
        pixels[264 * 3][3] = 0;
        let mut decisions = Vec::new();
        visit_rows([3, 265], true, |sink| {
            for band in pixels.chunks(3 * 83) {
                sink(band)?;
            }
            Ok(())
        }, |row, blend| {
            assert_eq!(row.len(), 3);
            decisions.push(blend);
            Ok(())
        }).unwrap();
        assert_eq!(decisions, (0..265).map(|i| !(128..256).contains(&i)).collect::<Vec<_>>());
    }

    #[test]
    fn reject_short_long_and_unaligned_profile_bands_and_propagate_sink_errors() {
        for count in [2, 3, 6] {
            assert!(visit_rows([2, 2], false, |sink| sink(&vec![[0; 4]; count]), |_, _| Ok(())).is_err());
        }
        let mut visited = 0;
        let result = visit_rows([2, 2], false, |sink| sink(&[[0; 4]; 4]), |_, _| {
            visited += 1;
            Err(std::io::Error::other("cancelled"))
        });
        assert_eq!(visited, 1);
        assert_eq!(result.unwrap_err().to_string(), "cancelled");
    }
}

fn write_tiff<C: TiffColor<Inner = u8>>(
    [width, height]: [u32; 2],
    pixels: &[u8],
    icc: &[u8],
    color: u16,
) -> Result<Vec<u8>> {
    let mut output = Cursor::new(Vec::new());
    let mut encoder = TiffEncoder::new(&mut output)
        .map_err(|_| Error::Encoding)?
        .with_compression(Compression::deflate());
    let mut image = encoder
        .new_image::<C>(width, height)
        .map_err(|_| Error::Encoding)?;
    image.icc_profile(icc.to_vec());
    image.photometric(color);
    if color == photometric::SEPARATED {
        image.add_tag(Tag::InkSet, Value::Short(vec![1]));
    }
    image.write_data(pixels).map_err(|_| Error::Encoding)?;
    Ok(output.into_inner())
}

/// Convert document rows to a tagged output or soft proof. A nonzero status
/// on failure distinguishes conversion (1) from encoding (2).
/// # Safety
/// Pixels addresses height readable rows at the given signed byte stride;
/// each row holds width straight RGBA pixels. Both raw buffers are readable
/// for their declared lengths and the two result slots are writable.
/// Release the output with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_profiled_copy_v1(
    pixels: *const u8,
    stride: isize,
    width: u32,
    height: u32,
    target: *const u8,
    target_length: usize,
    options: *const u8,
    options_length: usize,
    length: &mut usize,
    status: &mut u8,
) -> *mut u8 {
    *length = 0;
    *status = Error::Conversion as u8;
    if !(1..=4096).contains(&width) || !(1..=4096).contains(&height) {
        return null_mut();
    }
    let target = unsafe { from_raw_parts(target, target_length) };
    let options = unsafe { from_raw_parts(options, options_length) };
    let Ok(options) = serde_json::from_slice(options) else {
        return null_mut();
    };
    let mut output = Vec::new();
    let feed = |sink: &mut BandSink<'_>| {
        for y in 0..height {
            sink(unsafe { from_raw_parts(pixels.offset(y as isize * stride).cast(), width as usize) })?;
        }
        Ok(())
    };
    match write_copy([width, height], feed, options, target, &mut output) {
        Ok(()) => {
            *length = output.len();
            *status = 0;
            Box::into_raw(output.into_boxed_slice()).cast()
        }
        Err(error) => {
            *status = error as u8;
            null_mut()
        }
    }
}
