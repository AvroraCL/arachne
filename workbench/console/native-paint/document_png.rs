//! Write drawing PNGs and decode eight-bit selection coverage.

use crate::byte_box::BoxFilter;
use png::{BitDepth, ColorType, Decoder, DeflateCompression, Encoder, Filter, Info, ScaledFloat, SrgbRenderingIntent};
use std::borrow::Cow;
use std::io::{Cursor, Error, ErrorKind, Write};
use std::ptr::{null_mut, slice_from_raw_parts_mut};
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn encode<'pixels>(
    info: Info<'_>,
    gray_from_rgba: bool,
    read_row: impl Fn(usize) -> &'pixels [u8],
) -> Result<Vec<u8>, png::EncodingError> {
    let (width, height, color) = (info.width, info.height, info.color_type);
    let mut bytes = Vec::new();
    let mut encoder = Encoder::with_info(&mut bytes, info)?;
    encoder.set_filter(if color == ColorType::Grayscale { Filter::Up } else { Filter::Adaptive });
    encoder.set_deflate_compression(DeflateCompression::Level(3));
    let mut png = encoder.write_header()?;
    let mut stream = png.stream_writer()?;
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
    stream.finish()?;
    png.finish()?;
    Ok(bytes)
}

/// # Safety
/// Pixels points to height readable rows with the given signed byte stride.
/// Each row has width * channels bytes (four channels when format is 5,
/// which takes gray and alpha from an RGBA input). A positive profile length
/// means profile points to those readable ICC bytes. Length is writable.
/// Release a successful result with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_encode_document_png_v1(
    pixels: *const u8,
    stride: isize,
    width: u32,
    height: u32,
    format: u8,
    tag: u8,
    profile: *const u8,
    profile_length: usize,
    length: &mut usize,
) -> *mut u8 {
    *length = 0;
    let (color, channels) = match format {
        1 => (ColorType::Grayscale, 1),
        2 => (ColorType::GrayscaleAlpha, 2),
        3 => (ColorType::Rgb, 3),
        4 => (ColorType::Rgba, 4),
        5 => (ColorType::GrayscaleAlpha, 4),
        _ => return null_mut(),
    };
    let mut info = Info::with_size(width, height);
    info.color_type = color;
    info.bit_depth = BitDepth::Eight;
    info.srgb = (tag == 1).then_some(SrgbRenderingIntent::Perceptual);
    info.source_gamma = (tag == 2).then_some(ScaledFloat::from_scaled(100_000));
    if profile_length != 0 {
        info.icc_profile = Some(Cow::Borrowed(unsafe { from_raw_parts(profile, profile_length) }));
    }
    let Ok(bytes) = encode(info, format == 5, |y| {
        unsafe { from_raw_parts(pixels.offset(y as isize * stride), width as usize * channels) }
    }) else {
        return null_mut();
    };
    *length = bytes.len();
    Box::into_raw(bytes.into_boxed_slice()).cast::<u8>()
}

/// # Safety
/// Data and length were returned by arachne_encode_document_png_v1 and have not
/// been released.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_document_png_v1(data: *mut u8, length: usize) {
    drop(unsafe { Box::from_raw(slice_from_raw_parts_mut(data, length)) });
}

fn decode_selection(
    bytes: &[u8],
    size: u32,
    [left, top, width, height]: [u32; 4],
    resized: u32,
    output: &mut [u8],
) -> Result<bool, png::DecodingError> {
    let mut png = Decoder::new(Cursor::new(bytes)).read_info()?;
    let info = png.info();
    if info.width != size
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
