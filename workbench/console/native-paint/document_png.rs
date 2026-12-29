//! Stream drawing PNGs, placed images and selection coverage.

pub(crate) mod tile_cache;
pub(crate) mod strips;
mod wide;

use crate::byte_box::BoxFilter;
use crate::color_pixels::{working_decode_table, DecodeRgba, LINEAR_BYTES};
use crate::icc::{png_cicp_space, profile_bytes};
use crate::icc_pixels::{convert_rgba_in_place, with_rgba_conversion};
use png::{BitDepth, ColorType, Decoder, DeflateCompression, Encoder, Filter, Info, ScaledFloat, SrgbRenderingIntent, Transformations};
use std::borrow::Cow;
use std::fs::File;
use std::io::{BufRead, BufReader, Cursor, Error, ErrorKind, Seek, Write};
use std::mem::MaybeUninit;
use std::path::Path;
use std::ptr::{null_mut, slice_from_raw_parts_mut};
use std::slice::{from_raw_parts, from_raw_parts_mut};

pub(crate) fn luma_byte([r, g, b]: [u8; 3]) -> u8 {
    ((19595 * u32::from(r) + 38470 * u32::from(g) + 7471 * u32::from(b) + 32768) >> 16) as u8
}

pub(crate) fn encode<'pixels>(
    info: Info<'_>,
    gray_from_rgba: bool,
    read_row: impl Fn(usize) -> &'pixels [u8],
) -> Result<Vec<u8>, png::EncodingError> {
    let (width, height) = (info.width, info.height);
    let mut output = Vec::new();
    encode_scanlines(info, &mut output, |stream| {
        let mut graya = if gray_from_rgba { vec![0; 2 * width as usize] } else { Vec::new() };
        for y in 0..height as usize {
            let row = read_row(y);
            if gray_from_rgba {
                for (target, pixel) in graya.chunks_exact_mut(2).zip(row.chunks_exact(4)) {
                    target.copy_from_slice(&[pixel[0], pixel[3]]);
                }
                stream.write_all(&graya)?;
            } else {
                stream.write_all(row)?;
            }
        }
        Ok(())
    })?;
    Ok(output)
}

pub(crate) fn encode_scanlines(
    info: Info<'_>, output: impl Write, rows: impl FnOnce(&mut dyn Write) -> std::io::Result<()>,
) -> Result<(), png::EncodingError> {
    encode_scanlines_with_level(info, output, 3, rows)
}

pub(crate) fn encode_scanlines_with_level(
    info: Info<'_>, output: impl Write, level: u8,
    rows: impl FnOnce(&mut dyn Write) -> std::io::Result<()>,
) -> Result<(), png::EncodingError> {
    let filter = if info.color_type == ColorType::Grayscale { Filter::Up } else { Filter::Adaptive };
    encode_scanlines_filtered(info, output, filter, DeflateCompression::Level(level), rows)
}

pub(crate) fn encode_filtered_scanlines(
    info: Info<'_>, output: impl Write, filter: Filter,
    rows: impl FnOnce(&mut dyn Write) -> std::io::Result<()>,
) -> Result<(), png::EncodingError> {
    encode_scanlines_filtered(info, output, filter, DeflateCompression::Level(3), rows)
}

pub(crate) fn encode_scanlines_filtered(
    info: Info<'_>, output: impl Write, filter: Filter, compression: DeflateCompression,
    rows: impl FnOnce(&mut dyn Write) -> std::io::Result<()>,
) -> Result<(), png::EncodingError> {
    let mut encoder = Encoder::with_info(output, info)?;
    encoder.set_filter(filter);
    encoder.set_deflate_compression(compression);
    let mut png = encoder.write_header()?;
    let mut stream = png.stream_writer()?;
    rows(&mut stream)?;
    stream.finish()?;
    png.finish()?;
    Ok(())
}

pub(crate) fn document_png_info(width: u32, height: u32, color: ColorType, tag: u8, profile: &[u8]) -> Info<'_> {
    let mut info = Info::with_size(width, height);
    info.color_type = color;
    info.bit_depth = BitDepth::Eight;
    info.srgb = (tag == 1).then_some(SrgbRenderingIntent::Perceptual);
    info.source_gamma = (tag == 2).then_some(ScaledFloat::from_scaled(100_000));
    info.icc_profile = (!profile.is_empty()).then_some(Cow::Borrowed(profile));
    info
}

#[repr(C)]
pub struct PngSpaces {
    source: *const u8,
    source_length: usize,
    target: *const u8,
    target_length: usize,
}

impl PngSpaces {
    /// # Safety
    /// Both pointers address the stated number of readable UTF-8 bytes.
    pub(crate) unsafe fn names(&self) -> Result<(&str, &str), PngOutputError> {
        let source = unsafe { from_raw_parts(self.source, self.source_length) };
        let target = unsafe { from_raw_parts(self.target, self.target_length) };
        let read = |name| std::str::from_utf8(name).map_err(|_| PngOutputError::Color);
        let source = read(source)?;
        let target = if target.is_empty() { source } else { read(target)? };
        Ok((source, target))
    }
}

#[repr(u8)]
pub(crate) enum PngOutputError {
    Encoding = 1,
    Color = 2,
}

pub(crate) fn working_png_tags(space: &str) -> (u8, &'static [u8]) {
    match space {
        "srgb" => (1, &[]),
        "linear" => (2, &[]),
        _ => (0, profile_bytes(space).unwrap_or_default()),
    }
}

fn gray_space(name: &str) -> bool {
    matches!(name, "gray-g22" | "gray-linear")
}

type WriteRgbaRow<'a> = dyn FnMut(&mut [[u8; 4]]) -> std::io::Result<()> + 'a;

/// A provider supplies rows in the source document's encoded space and in
/// display order. Apply the target ICC only to finished scanlines.
pub(crate) fn encode_working_png(
    size: [u32; 2], source: &str, target: &str,
    provide: impl FnOnce(&mut WriteRgbaRow<'_>) -> std::io::Result<()>,
) -> Result<Vec<u8>, PngOutputError> {
    let mut bytes = Vec::new();
    write_working_png(size, source, target, &mut bytes, provide)?;
    Ok(bytes)
}

pub(crate) fn write_working_png(
    [width, height]: [u32; 2], source: &str, target: &str, output: impl Write,
    provide: impl FnOnce(&mut WriteRgbaRow<'_>) -> std::io::Result<()>,
) -> Result<(), PngOutputError> {
    let gray = gray_space(target);
    let color = if gray { ColorType::GrayscaleAlpha } else { ColorType::Rgba };
    let (tag, profile) = working_png_tags(target);
    let info = document_png_info(width, height, color, tag, profile);
    let write = |convert: &mut dyn FnMut(&mut [[u8; 4]])| {
        encode_scanlines(info, output, |stream| {
            let mut graya = if gray { vec![[0; 2]; width as usize] } else { Vec::new() };
            provide(&mut |row| {
                convert(row);
                if gray {
                    for (&[gray, _, _, alpha], out) in row.iter().zip(&mut graya) {
                        *out = [gray, alpha];
                    }
                    stream.write_all(graya.as_flattened())
                } else {
                    stream.write_all(row.as_flattened())
                }
            })
        })
    };
    let encoded = if source == target {
        write(&mut |_| {})
    } else {
        let source = profile_bytes(source).map_err(|_| PngOutputError::Color)?;
        let target = profile_bytes(target).map_err(|_| PngOutputError::Color)?;
        with_rgba_conversion(source, target, width as usize, write).map_err(|_| PngOutputError::Color)?
    };
    encoded.map_err(|_| PngOutputError::Encoding)
}

pub(crate) fn png_result(
    result: Result<Vec<u8>, PngOutputError>, length: &mut usize, status: &mut u8,
) -> *mut u8 {
    match result {
        Ok(bytes) => {
            *length = bytes.len();
            *status = 0;
            Box::into_raw(bytes.into_boxed_slice()).cast::<u8>()
        }
        Err(error) => {
            *length = 0;
            *status = error as u8;
            null_mut()
        }
    }
}

/// # Safety
/// Pixels points to height readable rows with width * components bytes
/// at the signed stride. Color conversion accepts RGBA input. Both names
/// have valid UTF-8 byte spans. Outputs are writable and independent.
/// Release a successful result with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_encode_document_png_v2(
    pixels: *const u8, stride: isize, width: u32, height: u32, components: u8,
    spaces: &PngSpaces, length: &mut usize, status: &mut u8,
) -> *mut u8 {
    let result = (|| {
        let (source, target) = unsafe { spaces.names()? };
        let row = |y| unsafe { from_raw_parts(pixels.offset(y as isize * stride), width as usize * components as usize) };
        if source != target {
            if components != 4 {
                return Err(PngOutputError::Color);
            }
            return encode_working_png([width, height], source, target, |write| {
                let mut scratch = vec![[0; 4]; width as usize];
                for y in 0..height as usize {
                    scratch.as_flattened_mut().copy_from_slice(row(y));
                    write(&mut scratch)?;
                }
                Ok(())
            });
        }
        let gray_from_rgba = components == 4 && gray_space(source);
        let color = match components {
            1 => ColorType::Grayscale,
            2 => ColorType::GrayscaleAlpha,
            3 => ColorType::Rgb,
            4 if gray_from_rgba => ColorType::GrayscaleAlpha,
            4 => ColorType::Rgba,
            _ => return Err(PngOutputError::Encoding),
        };
        let (tag, profile) = working_png_tags(source);
        encode(document_png_info(width, height, color, tag, profile), gray_from_rgba, row)
            .map_err(|_| PngOutputError::Encoding)
    })();
    png_result(result, length, status)
}

/// Stream an already bounded selection as clipboard PNG scanlines.
///
/// # Safety
/// Pixels points to the first logical row of the crop with width * 4 readable
/// bytes per row. A non-null mask has width readable bytes per row for the same
/// crop. Both row strides are signed. A non-empty profile contains readable ICC
/// bytes. Length and empty are writable. Free a result with
/// arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_encode_clipboard_png_v1(
    pixels: *const u8, stride: isize, width: u32, height: u32,
    mask: *const u8, mask_stride: isize, weighted: bool, gray: bool, tag: u8,
    profile: *const u8, profile_length: usize, length: &mut usize, empty: &mut bool,
) -> *mut u8 {
    *length = 0;
    *empty = false;
    let profile = if profile_length == 0 { &[] } else { unsafe { from_raw_parts(profile, profile_length) } };
    let color = if gray { ColorType::GrayscaleAlpha } else { ColorType::Rgba };
    let info = document_png_info(width, height, color, tag, profile);
    let channels = if gray { 2 } else { 4 };
    let mut has_alpha = false;
    let mut bytes = Vec::new();
    let encoded = encode_scanlines(info, &mut bytes, |stream| {
        let width = width as usize;
        let mut row = if mask.is_null() && !gray { Vec::new() } else { vec![0; width * channels] };
        for y in 0..height as isize {
            let source = unsafe { from_raw_parts(pixels.offset(y * stride), width * 4) };
            if row.is_empty() {
                has_alpha |= source[3..].iter().step_by(4).any(|&alpha| alpha != 0);
                stream.write_all(source)?;
                continue;
            }
            let coverage = (!mask.is_null()).then(|| unsafe {
                from_raw_parts(mask.offset(y * mask_stride), width)
            });
            for (x, (input, target)) in source.chunks_exact(4).zip(row.chunks_exact_mut(channels)).enumerate() {
                let mut pixel = <[u8; 4]>::try_from(input).unwrap();
                if let Some(coverage) = coverage {
                    mask_clipboard_pixel(&mut pixel, coverage[x], weighted);
                }
                has_alpha |= pixel[3] != 0;
                if gray {
                    target.copy_from_slice(&[pixel[0], pixel[3]]);
                } else {
                    target.copy_from_slice(&pixel);
                }
            }
            stream.write_all(&row)?;
        }
        Ok(())
    });
    if encoded.is_err() {
        return null_mut();
    }
    if !has_alpha {
        *empty = true;
        return null_mut();
    }
    *length = bytes.len();
    Box::into_raw(bytes.into_boxed_slice()).cast::<u8>()
}

pub(crate) fn mask_clipboard_pixel(pixel: &mut [u8; 4], coverage: u8, weighted: bool) {
    if weighted {
        pixel[3] = ((u16::from(pixel[3]) * u16::from(coverage) + 127) / 255) as u8;
        if pixel[3] == 0 {
            *pixel = [0; 4];
        }
    } else if coverage == 0 {
        *pixel = [0; 4];
    }
}

/// # Safety
/// Data and length were returned by arachne_encode_document_png_v2,
/// arachne_encode_clipboard_png_v1, arachne_encode_edge_preview_v1,
/// arachne_encode_opacity_planes_v1, arachne_profiled_copy_v1, arachne_decode_stroke_block_v1 or
/// a document selection reply, and have not been released.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_document_png_v1(data: *mut u8, length: usize) {
    drop(unsafe { Box::from_raw(slice_from_raw_parts_mut(data, length)) });
}

pub type RasterReader = png::Reader<BufReader<File>>;

#[repr(C)]
pub struct RasterSize {
    width: u32,
    height: u32,
}

pub(crate) fn open_raster(path: impl AsRef<Path>) -> Result<RasterReader, png::DecodingError> {
    open_png(BufReader::new(File::open(path)?))
}

pub(crate) fn open_png<R: BufRead + Seek>(reader: R) -> Result<png::Reader<R>, png::DecodingError> {
    open_png_with_alpha(reader, false)
}

// During import, expand tRNS before 16-bit color conversion. Existing
// project readers still receive their original unexpanded 16-bit samples.
pub(crate) fn open_png_with_alpha<R: BufRead + Seek>(
    reader: R, expand_wide: bool,
) -> Result<png::Reader<R>, png::DecodingError> {
    configured_png(Decoder::new(reader), expand_wide)
}

// A damaged metadata chunk must not silently change the source profile
// or orientation when opening new artwork. Keep old project readers unchanged.
pub(crate) fn open_photo_png<R: BufRead + Seek>(
    reader: R, expand_wide: bool,
) -> Result<png::Reader<R>, png::DecodingError> {
    let mut options = png::DecodeOptions::default();
    options.set_skip_ancillary_crc_failures(false);
    options.set_ignore_adler32(false);
    configured_png(Decoder::new_with_options(reader, options), expand_wide)
}

fn configured_png<R: BufRead + Seek>(
    mut decoder: Decoder<R>, expand_wide: bool,
) -> Result<png::Reader<R>, png::DecodingError> {
    if expand_wide || decoder.read_header_info()?.bit_depth != BitDepth::Sixteen {
        decoder.set_transformations(Transformations::EXPAND);
    }
    let reader = decoder.read_info()?;
    let info = reader.info();
    // The default IDAT image must cover the PNG canvas.
    if info.frame_control.is_some_and(|frame| {
        frame.width != info.width || frame.height != info.height || frame.x_offset != 0 || frame.y_offset != 0
    }) {
        return Err(Error::new(ErrorKind::InvalidData, "Invalid default PNG frame").into());
    }
    Ok(reader)
}

/// Open a supported raster and return its source dimensions.
///
/// # Safety
/// Path has path_length readable UTF-8 bytes. Size is a writable slot.
/// A successful handle remains exclusive and must be closed once.
#[no_mangle]
pub unsafe extern "C" fn arachne_open_document_raster_v2(
    path: *const u8,
    path_length: usize,
    size: &mut MaybeUninit<RasterSize>,
) -> *mut RasterReader {
    let path = unsafe { from_raw_parts(path, path_length) };
    let Ok(path) = std::str::from_utf8(path) else { return null_mut() };
    let Ok(reader) = open_raster(path) else { return null_mut() };
    let info = reader.info();
    size.write(RasterSize { width: info.width, height: info.height });
    Box::into_raw(Box::new(reader))
}

/// # Safety
/// The pointer came from arachne_open_document_raster_v2 and is still owned
/// by the caller.
#[no_mangle]
pub unsafe extern "C" fn arachne_close_document_raster_v1(reader: *mut RasterReader) {
    drop(unsafe { Box::from_raw(reader) });
}

#[inline]
pub(crate) fn rgba8<const CHANNELS: usize>(row: &[u8], x: usize) -> [u8; 4] {
    let x = x * CHANNELS;
    match CHANNELS {
        1 => [row[x], row[x], row[x], 255],
        2 => [row[x], row[x], row[x], row[x + 1]],
        3 => [row[x], row[x + 1], row[x + 2], 255],
        _ => [row[x], row[x + 1], row[x + 2], row[x + 3]],
    }
}

#[inline]
fn gray16(row: &[u8], x: usize, transparent: Option<u16>, mesh_mask: bool) -> [u8; 4] {
    let x = x * 2;
    let sample = u16::from_be_bytes([row[x], row[x + 1]]);
    // Mesh masks retain the original byte conversion for integer grayscale.
    let (gray, clear) = if mesh_mask {
        let gray = sample.min(255) as u8;
        (gray, transparent.map(|key| key as u8) == Some(gray))
    } else {
        (((u32::from(sample) + 128) / 257) as u8, transparent == Some(sample))
    };
    let alpha = if clear { 0 } else { 255 };
    [gray, gray, gray, alpha]
}

#[inline]
fn write_raster_row<T>(
    target: &mut [MaybeUninit<T>],
    row: &[u8],
    previous: Option<&[u8]>,
    left: usize,
    step: usize,
    pixel: &impl Fn([u8; 4]) -> T,
    center: &impl Fn([[u8; 4]; 4]) -> T,
    get: &impl Fn(&[u8], usize) -> [u8; 4],
) {
    if let Some(previous) = previous {
        for (x, dst) in target.iter_mut().enumerate() {
            let x = left + x * step + step / 2;
            dst.write(center([
                get(previous, x - 1), get(previous, x),
                get(row, x - 1), get(row, x),
            ]));
        }
    } else {
        for (x, dst) in target.iter_mut().enumerate() {
            dst.write(pixel(get(row, left + x)));
        }
    }
}

fn raster_rows<T>(
    png: &mut png::Reader<impl BufRead + Seek>,
    [left, top]: [usize; 2],
    width: usize,
    step: usize,
    bottom_up: bool,
    output: &mut [MaybeUninit<T>],
    pixel: &impl Fn([u8; 4]) -> T,
    center: &impl Fn([[u8; 4]; 4]) -> T,
    get: impl Fn(&[u8], usize) -> [u8; 4],
) -> Result<(), png::DecodingError> {
    let height = output.len() / width;
    let mut output = output.chunks_exact_mut(width);
    let mut next_target = || {
        if bottom_up { output.next_back() } else { output.next() }
    };
    if png.info().interlaced {
        // The decoder reconstructs Adam7 into packed, top-down rows.
        let mut frame = vec![0; png.output_buffer_size().ok_or_else(missing_raster_row)?];
        let stride = png.next_frame(&mut frame)?.line_size;
        let row = |y| &frame[y * stride..(y + 1) * stride];
        for y in 0..height {
            let target = next_target().unwrap();
            if step == 1 {
                write_raster_row(target, row(top + y), None, left, step, pixel, center, &get);
            } else {
                let y = top + y * step + step / 2;
                write_raster_row(target, row(y), Some(row(y - 1)), left, step, pixel, center, &get);
            }
        }
        return png.finish();
    }
    if step == 1 {
        for _ in 0..top {
            png.next_row()?;
        }
        while let Some(target) = next_target() {
            let row = png.next_row()?.ok_or_else(missing_raster_row)?;
            write_raster_row(target, row.data(), None, left, step, pixel, center, &get);
        }
    } else {
        let mut next = 0;
        let mut previous = Vec::new();
        for y in 0..height {
            let target = next_target().unwrap();
            let first = top + y * step + step / 2 - 1;
            while next < first {
                png.next_row()?;
                next += 1;
            }
            previous.clear();
            previous.extend_from_slice(png.next_row()?.ok_or_else(missing_raster_row)?.data());
            let row = png.next_row()?.ok_or_else(missing_raster_row)?;
            next += 2;
            write_raster_row(target, row.data(), Some(&previous), left, step, pixel, center, &get);
        }
    }
    // Validate the rest of the compressed image even for a small crop.
    while png.next_row()?.is_some() {}
    png.finish()
}

fn missing_raster_row() -> png::DecodingError {
    Error::new(ErrorKind::UnexpectedEof, "Missing raster row").into()
}

fn decode_raster<T>(
    png: &mut png::Reader<impl BufRead + Seek>,
    [x, y, width, height]: [u32; 4],
    [out_width, out_height]: [u32; 2],
    bottom_up: bool,
    mesh_mask: bool,
    output: &mut [MaybeUninit<T>],
    pixel: impl Fn([u8; 4]) -> T,
    center: impl Fn([[u8; 4]; 4]) -> T,
) -> Result<bool, png::DecodingError> {
    let info = png.info();
    if x + width > info.width || y + height > info.height {
        return Ok(false);
    }
    let step = if width == out_width && height == out_height {
        1
    } else if width == height && out_width == out_height && width / out_width >= 2 {
        (width / out_width) as usize
    } else {
        return Ok(false);
    };
    let origin = [x as usize, y as usize];
    let width = out_width as usize;
    let format = png.output_color_type();
    match format {
        (ColorType::Rgba, BitDepth::Eight) =>
            raster_rows(png, origin, width, step, bottom_up, output, &pixel, &center, rgba8::<4>)?,
        (ColorType::Rgb, BitDepth::Eight) =>
            raster_rows(png, origin, width, step, bottom_up, output, &pixel, &center, rgba8::<3>)?,
        (ColorType::GrayscaleAlpha, BitDepth::Eight) => {
            let original_key = if mesh_mask && info.color_type == ColorType::Grayscale
                && matches!(info.bit_depth, BitDepth::Two | BitDepth::Four)
            {
                info.trns.as_deref().and_then(|bytes| bytes.first().copied())
            } else { None };
            raster_rows(png, origin, width, step, bottom_up, output, &pixel, &center, |row, x| {
                let mut rgba = rgba8::<2>(row, x);
                if let Some(key) = original_key {
                    rgba[3] = if rgba[0] == key { 0 } else { 255 };
                }
                rgba
            })?;
        }
        (ColorType::Grayscale, BitDepth::Eight) =>
            raster_rows(png, origin, width, step, bottom_up, output, &pixel, &center, rgba8::<1>)?,
        (ColorType::Grayscale, BitDepth::Sixteen) => {
            let transparent = match info.trns.as_deref() {
                Some([hi, lo, ..]) => Some(u16::from_be_bytes([*hi, *lo])),
                _ => None,
            };
            raster_rows(png, origin, width, step, bottom_up, output, &pixel, &center, |row, x| {
                gray16(row, x, transparent, mesh_mask)
            })?;
        }
        (ColorType::GrayscaleAlpha, BitDepth::Sixteen) =>
            raster_rows(png, origin, width, step, bottom_up, output, &pixel, &center, |row, x| {
                let x = x * 4;
                [row[x], row[x], row[x], row[x + 2]]
            })?,
        (ColorType::Rgb, BitDepth::Sixteen) => {
            // Existing RGB16 documents compare the tRNS key to the converted 8-bit RGB.
            let transparent = match info.trns.as_deref() {
                Some([0, r, 0, g, 0, b, ..]) => Some([*r, *g, *b]),
                _ => None,
            };
            raster_rows(png, origin, width, step, bottom_up, output, &pixel, &center, |row, x| {
                let x = x * 6;
                let rgb = [row[x], row[x + 2], row[x + 4]];
                let alpha = if transparent == Some(rgb) { 0 } else { 255 };
                [rgb[0], rgb[1], rgb[2], alpha]
            })?;
        }
        (ColorType::Rgba, BitDepth::Sixteen) =>
            raster_rows(png, origin, width, step, bottom_up, output, &pixel, &center, |row, x| {
                let x = x * 8;
                [row[x], row[x + 2], row[x + 4], row[x + 6]]
            })?,
        _ => return Ok(false),
    }
    Ok(true)
}

/// Decode an embedded still using the asset importer's byte and alpha convention.
pub(crate) fn glb_png_rgba(input: &[u8]) -> Result<([usize; 2], Vec<[u8; 4]>), Box<dyn std::error::Error>> {
    png_asset_rgba(input, true)
}

/// A placed PNG uses its default image, including when it has animation frames.
pub(crate) fn png_asset_rgba(input: &[u8], require_still: bool) -> Result<([usize; 2], Vec<[u8; 4]>), Box<dyn std::error::Error>> {
    let mut png = open_png(Cursor::new(input))?;
    let info = png.info();
    let [width, height] = [info.width, info.height];
    let size = crate::glb_image::checked_size(width, height)?;
    if require_still && info.animation_control.is_some_and(|ac| ac.num_frames != 1 || info.frame_control.is_none()) {
        return Err("GLB 源贴图须为静态图像".into());
    }
    Ok((size, read_png_rgba(&mut png, true)?))
}

pub(crate) fn read_png_rgba(png: &mut png::Reader<impl BufRead + Seek>, mask_samples: bool) -> Result<Vec<[u8; 4]>, Box<dyn std::error::Error>> {
    read_png_pixels(png, mask_samples, |pixel| pixel)
}

pub(crate) fn read_png_pixels<const CHANNELS: usize>(
    png: &mut png::Reader<impl BufRead + Seek>, mask_samples: bool,
    pixel: impl Fn([u8; 4]) -> [u8; CHANNELS],
) -> Result<Vec<[u8; CHANNELS]>, Box<dyn std::error::Error>> {
    let [width, height] = [png.info().width, png.info().height];
    let count = width as usize * height as usize;
    let mut pixels = Vec::with_capacity(count);
    let decoded = decode_raster(png, [0, 0, width, height], [width, height], false, mask_samples,
        &mut pixels.spare_capacity_mut()[..count], pixel, |_| unreachable!("source texture decoded at its own size"))?;
    if !decoded {
        return Err("PNG 像素格式无效".into());
    }
    // A successful full-size decode initializes every declared pixel.
    unsafe { pixels.set_len(count) };
    Ok(pixels)
}

struct RasterColor<'input, 'working> {
    transfer: &'working str,
    conversion: Option<(&'input [u8], &'static [u8])>,
}

fn raster_color<'input, 'working>(
    info: &'input Info<'_>, space: &'working str, authored: bool,
) -> Result<RasterColor<'input, 'working>, &'static str> {
    let unchanged = |transfer| RasterColor { transfer, conversion: None };
    if space == "linear" {
        return Ok(unchanged(space));
    }

    let srgb = info.srgb.is_some();
    let embedded = info.icc_profile.as_deref().filter(|icc| !icc.is_empty());
    let mut source = embedded;
    if !authored {
        if let Some(tag) = info.coding_independent_code_points {
            if let Some(name) = png_cicp_space([
                tag.color_primaries, tag.transfer_function, tag.matrix_coefficients,
                u8::from(tag.is_video_full_range_image),
            ], embedded.is_some() || srgb)? {
                source = Some(profile_bytes(name)?);
            }
        }
    } else if source.is_none() {
        return Ok(unchanged(space));
    }

    let destination = if space != "srgb" { profile_bytes(space).ok() } else { None };
    if source.is_none() && !srgb && info.gama_chunk.is_some_and(|gamma| gamma.into_scaled() == 100_000) {
        if destination.is_none() {
            return Ok(unchanged("linear"));
        }
        source = Some(profile_bytes("linear-srgb")?);
    }
    if source.is_some() || destination.is_some() {
        let srgb_profile = profile_bytes("srgb")?;
        let source = source.unwrap_or(srgb_profile);
        let target = destination.unwrap_or(srgb_profile);
        return Ok(RasterColor {
            transfer: if destination.is_some() { space } else { "srgb" },
            conversion: (source != target).then_some((source, target)),
        });
    }
    Ok(unchanged(if srgb { "srgb" } else { space }))
}

#[repr(C)]
pub struct RasterRequest {
    crop: [u32; 4],
    extent: [u32; 2],
    space: *const u8,
    space_length: usize,
    authored: bool,
    straight: bool,
    bottom_up: bool,
}

#[repr(C)]
pub struct RasterReply {
    transfer: *const u8,
    transfer_length: usize,
}

pub(crate) fn document_raster_plane(
    path: &Path, space: &str, authored: bool, checkpoint: Option<(usize, Option<[usize; 3]>)>,
) -> Result<([usize; 2], Vec<[f32; 4]>), Box<dyn std::error::Error>> {
    let reader = open_raster(path)?;
    let size = [reader.info().width, reader.info().height];
    decode_plane(reader, space, authored, checkpoint, [0, 0, size[0], size[1]])
}

/// Decode a top-down source crop directly to premultiplied working pixels.
/// Checkpoint crops instead use the original bottom-up editing-grid layout.
pub(crate) fn placed_image_pixels(
    reader: RasterReader, space: &str, authored: bool, crop: [usize; 4],
) -> Result<Vec<[f32; 4]>, Box<dyn std::error::Error>> {
    let [x, y, w, h] = crop;
    if w == 0 || h == 0 || w > (reader.info().width as usize).saturating_sub(x)
        || h > (reader.info().height as usize).saturating_sub(y)
    {
        return Err("置入图像取样范围无效".into());
    }
    Ok(decode_plane(reader, space, authored, None, crop.map(|n| n as u32))?.1)
}

fn decode_plane(
    mut reader: RasterReader, space: &str, authored: bool,
    checkpoint: Option<(usize, Option<[usize; 3]>)>, source: [u32; 4],
) -> Result<([usize; 2], Vec<[f32; 4]>), Box<dyn std::error::Error>> {
    let (width, height) = (reader.info().width, reader.info().height);
    let (crop, extent) = if let Some((side, window)) = checkpoint {
        let crop = window.map_or([0, 0, width, height], |[x, y, side]| {
            [x as u32, y as u32, side as u32, side as u32]
        });
        let extent = [side as u32; 2];
        if crop[0] + crop[2] > width || crop[1] + crop[3] > height
            || crop[2] != crop[3] || !(crop[2] == extent[0] || crop[2] >= 2 * extent[0]) {
            return Err("像素快照的尺寸与画布不一致".into());
        }
        (crop, extent)
    } else {
        (source, [source[2], source[3]])
    };
    // Full-detail pixels and tile windows use the same 16-bit path as
    // placed images. Reduced previews still use the box sampler below.
    if crop[2..] == extent && reader.info().bit_depth == BitDepth::Sixteen {
        return wide::plane(reader, space, authored, crop, checkpoint.is_some());
    }
    let size = extent.map(|value| value as usize);
    let count = size[0].checked_mul(size[1]).ok_or("图像尺寸无效")?;
    let mut pixels = Vec::<[f32; 4]>::new();
    pixels.try_reserve_exact(count)?;
    let request = RasterRequest { crop, extent, space: space.as_ptr(), space_length: space.len(),
        authored, straight: false, bottom_up: checkpoint.is_some() };
    let mut error = [0; 256];
    // The decoder writes one float RGBA pixel per entry on success.
    match unsafe { arachne_decode_document_raster_v4(&mut reader, &request, pixels.as_mut_ptr().cast(),
        &mut MaybeUninit::uninit(), &mut error) } {
        1 => {
            unsafe { pixels.set_len(count) };
            Ok((size, pixels))
        }
        3 => Err(String::from_utf8_lossy(&error[..error.iter().position(|&byte| byte == 0).unwrap_or(256)]).into_owned().into()),
        _ => Err("无法读取图像 PNG，请重新导入图片或恢复像素快照".into()),
    }
}

pub(crate) fn document_snapshot<'space>(
    path: &Path, space: &'space str,
) -> Result<([usize; 2], Vec<[u8; 4]>, &'space str), Box<dyn std::error::Error>> {
    let mut reader = open_raster(path)?;
    let size = [reader.info().width as usize, reader.info().height as usize];
    let color = raster_color(reader.info(), space, false)?;
    let transfer = color.transfer;
    let conversion = color.conversion.map(|(source, target)| (source.to_vec(), target));
    let mut pixels = read_png_rgba(&mut reader, false)?;
    if let Some((source, target)) = conversion {
        convert_rgba_in_place(&mut pixels, &source, target)?;
    }
    Ok((size, pixels, transfer))
}

fn decode_rgba_rows(
    reader: &mut RasterReader, request: &RasterRequest,
    output: &mut [MaybeUninit<[u8; 4]>],
) -> u8 {
    raster_status(decode_raster(reader, request.crop, request.extent, request.bottom_up, false, output,
        |pixel| pixel, |_| unreachable!("straight RGBA reads use one sample per pixel")))
}

/// The output can temporarily hold straight RGBA or center taps for ICC.
/// Those reads use the final row order. For a full-sized image, expand
/// backward so a float write cannot overwrite bytes still needed as input.
///
/// # Safety
/// Output is aligned for f32 and holds extent[0] * extent[1] writable float
/// RGBA pixels. The caller validated the crop and output dimensions.
unsafe fn decode_profiled_floats(
    reader: &mut RasterReader, request: &RasterRequest, output: *mut u8,
    count: usize, converter: impl Fn(&mut [[u8; 4]]) -> Result<(), &'static str>,
    transfer: DecodeRgba<'_>, gray: bool,
) -> Result<u8, &'static str> {
    let floats = output.cast::<[f32; 4]>();
    if request.extent == [request.crop[2], request.crop[3]] {
        let bytes = output.cast::<[u8; 4]>();
        let scratch = unsafe { from_raw_parts_mut(bytes.cast(), count) };
        let status = decode_rgba_rows(reader, request, scratch);
        if status != 1 {
            return Ok(status);
        }
        converter(unsafe { from_raw_parts_mut(bytes, count) })?;
        for i in (0..count).rev() {
            // Each initialized packed input is read before its wider write.
            let sample = unsafe { bytes.add(i).read() };
            let pixel = if gray { transfer.pixel::<true>(sample) } else { transfer.pixel::<false>(sample) };
            unsafe { floats.add(i).write(pixel) };
        }
    } else {
        let taps = output.cast::<[[u8; 4]; 4]>();
        let scratch = unsafe { from_raw_parts_mut(taps.cast(), count) };
        let status = raster_status(decode_raster(reader, request.crop, request.extent, request.bottom_up, false,
            scratch, |_| unreachable!("reduced reads use four samples per pixel"), |taps| taps));
        if status != 1 {
            return Ok(status);
        }
        converter(unsafe { from_raw_parts_mut(taps, count) }.as_flattened_mut())?;
        for i in 0..count {
            let samples = unsafe { taps.add(i).read() };
            let pixel = if gray { transfer.center::<true>(samples) } else { transfer.center::<false>(samples) };
            unsafe { floats.add(i).write(pixel) };
        }
    }
    Ok(1)
}

/// Decode authored or color-managed PNGs directly into the requested layout.
///
/// # Safety
/// Reader is fresh and exclusive. Crop is within the original image. Extent
/// has positive dimensions. Output holds width * height writable straight
/// byte RGBA or aligned float RGBA pixels as requested. Space is valid UTF-8
/// for the given length. Reply is independent and borrows that string or a
/// static name. Error holds 256 writable bytes, initially zero.
///
/// Returns 0 for unsupported PNG formats, 1 on success, 2 for corrupt PNG,
/// or 3 with the color error message in error.
#[no_mangle]
pub unsafe extern "C" fn arachne_decode_document_raster_v4(
    reader: &mut RasterReader, request: &RasterRequest, output: *mut u8,
    reply: &mut MaybeUninit<RasterReply>, error: &mut [u8; 256],
) -> u8 {
    let result = (|| {
        if request.extent.contains(&0)
            || request.straight && request.extent != [request.crop[2], request.crop[3]]
        {
            return Ok(0);
        }
        let space = std::str::from_utf8(unsafe { from_raw_parts(request.space, request.space_length) })
            .map_err(|_| "图片颜色空间无效")?;
        let color = raster_color(reader.info(), space, request.authored)?;
        let transfer = color.transfer;
        // Copy an embedded profile only when necessary to keep it valid
        // across the decoder's mutable borrow. Working profiles are static.
        let conversion = color.conversion.map(|(source, target)| (source.to_vec(), target));
        let count = request.extent[0] as usize * request.extent[1] as usize;
        if request.straight {
            let pixels = unsafe { from_raw_parts_mut(output.cast(), count) };
            let status = decode_rgba_rows(reader, request, pixels);
            if status == 1 {
                if let Some((source, target)) = conversion {
                    convert_rgba_in_place(unsafe { from_raw_parts_mut(output.cast(), count) }, &source, target)?;
                }
                reply.write(RasterReply { transfer: transfer.as_ptr(), transfer_length: transfer.len() });
            }
            return Ok(status);
        }

        let gray = gray_space(transfer);
        let colors = working_decode_table(transfer);
        let transfer = DecodeRgba { color: &colors, alpha: &LINEAR_BYTES };
        if let Some((source, target)) = conversion {
            let convert = |pixels: &mut [[u8; 4]]| convert_rgba_in_place(pixels, &source, target);
            return unsafe { decode_profiled_floats(reader, request, output, count, convert, transfer, gray) };
        }
        let output = unsafe { from_raw_parts_mut(output.cast(), count) };
        let decoded = if gray {
            decode_raster(reader, request.crop, request.extent, request.bottom_up, false, output,
                |pixel| transfer.pixel::<true>(pixel), |taps| transfer.center::<true>(taps))
        } else {
            decode_raster(reader, request.crop, request.extent, request.bottom_up, false, output,
                |pixel| transfer.pixel::<false>(pixel), |taps| transfer.center::<false>(taps))
        };
        Ok(raster_status(decoded))
    })();
    match result {
        Ok(status) => status,
        Err(message) => {
            error[..message.len()].copy_from_slice(message.as_bytes());
            3
        }
    }
}

fn brush_unit(value: u8) -> f32 {
    f32::from(value) / 255.0
}

/// Decode a registered PNG brush tip or grain texture in its authored row order.
/// # Safety
/// Reader is fresh. Output holds width * height writable floats and does not
/// overlap the reader. Returns 0 for unsupported format, 1 on success, or 2 for corrupt PNG.
#[no_mangle]
pub unsafe extern "C" fn arachne_decode_brush_png_v1(
    reader: &mut RasterReader,
    tip: bool,
    output: *mut MaybeUninit<f32>,
) -> u8 {
    let [width, height] = [reader.info().width, reader.info().height];
    let output = unsafe { from_raw_parts_mut(output, width as usize * height as usize) };
    if tip {
        // A transparent texel anywhere in the source makes alpha the tip for
        // the entire image. Retain luminance and alpha until that is known.
        let samples = read_png_pixels(reader, true, |[r, g, b, a]| [luma_byte([r, g, b]), a]);
        let Ok(samples) = samples else { return 2 };
        let use_alpha = samples.iter().any(|pixel| pixel[1] != 255);
        for (value, [luma, alpha]) in output.iter_mut().zip(samples) {
            value.write(if use_alpha { brush_unit(alpha) } else { 1.0 - brush_unit(luma) });
        }
        return 1;
    }
    raster_status(decode_raster(reader, [0, 0, width, height], [width, height], false, true, output,
        |[r, g, b, a]| 1.0 - (1.0 - brush_unit(luma_byte([r, g, b]))) * brush_unit(a),
        |_| unreachable!("brush textures are not resized")))
}

fn mesh_mask_value(mode: u8, light: u8) -> u8 {
    let light = f64::from(light);
    match mode {
        1 => 255 - light as u8,
        2 => ((light - 128.0) * 255.0 / 127.0).round_ties_even().max(0.0) as u8,
        _ => ((128.0 - light) * 255.0 / 128.0).round_ties_even().max(0.0) as u8,
    }
}

/// Extract a grayscale mask from the default image of a mesh bake PNG.
pub fn extract_mesh_mask(path: &Path, mode: &str, color: Option<&str>) -> Result<Vec<u8>, &'static str> {
    extract_mesh_selection(path,mode,&color.into_iter().map(str::to_owned).collect::<Vec<_>>(),0)
}

pub(crate) fn extract_mesh_selection(path: &Path, mode: &str, colors: &[String], tolerance:u8) -> Result<Vec<u8>, &'static str> {
    let mode = match mode {
        "id" => 0,
        "cavity" => 1,
        "convex" => 2,
        "concave" => 3,
        _ => return Err("网格蒙版类型无效"),
    };
    let ids = (mode == 0).then(|| crate::id_selection::Selection::new(colors,tolerance)).transpose()?;
    let mut png = open_raster(path).map_err(|_| "无法读取网格贴图 PNG")?;
    let (width, height) = (png.info().width, png.info().height);
    if width == 0 || height == 0 || width > 8192 || height > 8192 {
        return Err("无法读取网格贴图 PNG");
    }
    let mut mask = vec![MaybeUninit::uninit(); width as usize * height as usize];
    let table: [u8; 256] = std::array::from_fn(|i| mesh_mask_value(mode, i as u8));
    let pixel = |[r, g, b, a]: [u8; 4]| {
        if let Some(selection) = &ids {
            selection.mask([r,g,b,a])
        } else {
            // Keep the original integer luminance, including hidden RGB.
            table[luma_byte([r, g, b]) as usize]
        }
    };
    if !matches!(decode_raster(&mut png, [0, 0, width, height], [width, height], false, true,
        &mut mask, pixel, |_| unreachable!("mesh masks are not resized")), Ok(true))
    {
        return Err("无法读取网格贴图 PNG");
    }
    drop(png);
    // A successful full-size decode initializes every mask pixel.
    let mask = unsafe { from_raw_parts(mask.as_ptr().cast::<u8>(), mask.len()) };
    if mode == 0 && !mask.iter().any(|&value| value != 0) {
        return Err("所选 ID 在贴图内没有有效像素");
    }
    let mut info = Info::with_size(width, height);
    info.color_type = ColorType::Grayscale;
    info.bit_depth = BitDepth::Eight;
    let width = width as usize;
    encode(info, false, |y| &mask[y * width..(y + 1) * width]).map_err(|_| "无法写出网格蒙版 PNG")
}

fn raster_status(result: Result<bool, png::DecodingError>) -> u8 {
    match result {
        Ok(valid) => u8::from(valid),
        Err(_) => 2,
    }
}

/// Crop in the delivery grid. An 8K tile may begin on the second
/// subpixel of either input axis, for example at a padded style edge.
/// At exactly 2× the full BOX filter repeats each coverage byte twice.
pub(crate) fn decode_selection_grid(
    bytes: &[u8],
    size: u32,
    crop: [u32; 4],
    raster: u32,
    output: &mut [u8],
) -> Result<bool, png::DecodingError> {
    let [x, y, w, h] = crop;
    if size == raster {
        return decode_selection(bytes, size, crop, 0, output);
    }
    if crop == [0, 0, raster, raster] && raster > 0 {
        return decode_selection(bytes, size, [0, 0, size, size], raster, output);
    }
    if size.checked_mul(2) != Some(raster) || w == 0 || h == 0
        || w > raster || h > raster || x > raster - w || y > raster - h
        || (w as usize).checked_mul(h as usize) != Some(output.len())
    {
        return Ok(false);
    }
    let left = x / 2;
    let top = y / 2;
    let width = (x + w).div_ceil(2) - left;
    let height = (y + h).div_ceil(2) - top;
    let mut tile = vec![0; width as usize * height as usize];
    if !decode_selection(bytes, size, [left, top, width, height], 0, &mut tile)? {
        return Ok(false);
    }
    for (j, row) in output.chunks_exact_mut(w as usize).enumerate() {
        let start = ((y as usize % 2 + j) / 2) * width as usize;
        for (i, pixel) in row.iter_mut().enumerate() {
            *pixel = tile[start + (x as usize % 2 + i) / 2];
        }
    }
    Ok(true)
}

pub(crate) fn decode_selection(
    bytes: &[u8],
    size: u32,
    [left, top, width, height]: [u32; 4],
    resized: u32,
    output: &mut [u8],
) -> Result<bool, png::DecodingError> {
    let mut png = Decoder::new(Cursor::new(bytes)).read_info()?;
    let info = png.info();
    let (w, h) = if resized == 0 { (width, height) } else { (resized, resized) };
    if w == 0 || h == 0
        || (w as usize).checked_mul(h as usize) != Some(output.len())
        || (resized == 0 && (width > size || height > size || left > size - width || top > size - height))
        || info.width != size
        || info.height != size
        || info.color_type != ColorType::Grayscale
        || info.bit_depth != BitDepth::Eight
    {
        return Ok(false);
    }
    if resized != 0 {
        let filter = BoxFilter::new(size as usize, resized as usize);
        if info.interlaced {
            let mut full = vec![0; size as usize * size as usize];
            png.next_frame(&mut full)?;
            filter.resize_pixels(&full, size as usize, output);
        } else {
            let mut next_row = 0;
            filter.resize(output, |y, horizontal| -> Result<(), png::DecodingError> {
                while next_row < y {
                    png.next_row()?;
                    next_row += 1;
                }
                let row = png.next_row()?.ok_or_else(|| {
                    Error::new(ErrorKind::UnexpectedEof, "Missing coverage row")
                })?;
                filter.horizontal(row.data(), horizontal);
                next_row += 1;
                Ok(())
            })?;
        }
    } else if width == size && height == size {
        png.next_frame(output)?;
    } else if info.interlaced {
        let mut full = vec![0; size as usize * size as usize];
        png.next_frame(&mut full)?;
        let columns = left as usize..(left + width) as usize;
        let rows = full.chunks_exact(size as usize).skip(top as usize);
        for (row, result) in rows.zip(output.chunks_exact_mut(width as usize)) {
            result.copy_from_slice(&row[columns.clone()]);
        }
    } else {
        let mut rows = output.chunks_exact_mut(width as usize);
        let columns = left as usize..(left + width) as usize;
        for y in 0..size {
            let Some(row) = png.next_row()? else {
                return Ok(false);
            };
            if y >= top && y < top + height {
                rows.next().unwrap().copy_from_slice(&row.data()[columns.clone()]);
            }
        }
    }
    png.finish()?;
    Ok(true)
}

/// # Safety
/// Data has length bytes. Crop is a nonempty rectangle in the square image.
/// A positive resized side selects BOX resampling of the full image.
/// Output is initialized, disjoint and contains crop width * crop height
/// or resized * resized bytes. An invalid PNG does not produce an output image.
#[no_mangle]
pub unsafe extern "C" fn arachne_decode_gray_selection_png_v2(
    data: *const u8,
    length: usize,
    size: u32,
    crop: &[u32; 4],
    resized: u32,
    output: *mut u8,
) -> bool {
    let bytes = unsafe { from_raw_parts(data, length) };
    let count = if resized == 0 {
        crop[2] as usize * crop[3] as usize
    } else {
        resized as usize * resized as usize
    };
    let output = unsafe { from_raw_parts_mut(output, count) };
    decode_selection(bytes, size, *crop, resized, output).unwrap_or(false)
}

#[cfg(test)]
mod selection_grid_tests {
    use super::*;

    #[test]
    fn tiled_coverage_matches_full_resize_at_odd_and_even_offsets() {
        let pixels: Vec<u8> = (0..64).map(|v| v * 4).collect();
        let png = encode(Info::with_size(8, 8), false, |y| &pixels[y * 8..y * 8 + 8]).unwrap();
        let mut full = [0; 256];
        assert!(decode_selection(&png, 8, [0, 0, 8, 8], 16, &mut full).unwrap());
        for [x, y, w, h] in [[0, 0, 8, 8], [7, 8, 7, 8], [9, 7, 7, 9], [15, 15, 1, 1]] {
            let mut tile = vec![0; (w * h) as usize];
            assert!(decode_selection_grid(&png, 8, [x, y, w, h], 16, &mut tile).unwrap());
            for (j, row) in tile.chunks_exact(w as usize).enumerate() {
                let start = (y as usize + j) * 16 + x as usize;
                assert_eq!(row, &full[start..start + w as usize]);
            }
        }
        for crop in [[8, 0, 2, 2], [0, 7, 2, 2], [0, 0, 0, 4], [0, 0, 3, 3]] {
            assert!(!decode_selection(&png, 8, crop, 0, &mut [0; 4]).unwrap());
        }
    }
}
