//! Read and write unprofiled, eight-bit coverage PNGs.

use crate::byte_box::BoxFilter;
use png::{BitDepth, ColorType, Decoder, DeflateCompression, Encoder, Filter};
use std::io::{Cursor, Error, ErrorKind, Write};
use std::ptr::{null_mut, slice_from_raw_parts_mut};
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn encode(pixels: &[u8], width: u32, height: u32) -> Result<Vec<u8>, png::EncodingError> {
    let mut bytes = Vec::new();
    let mut encoder = Encoder::new(&mut bytes, width, height);
    encoder.set_color(ColorType::Grayscale);
    encoder.set_depth(BitDepth::Eight);
    encoder.set_filter(Filter::Up);
    encoder.set_deflate_compression(DeflateCompression::Level(3));
    let mut png = encoder.write_header()?;
    let mut stream = png.stream_writer()?;
    stream.write_all(pixels)?;
    stream.finish()?;
    png.finish()?;
    Ok(bytes)
}

/// # Safety
/// Pixels has width * height bytes and length is writable. Release a
/// successful result with arachne_free_gray_png_v1 and the returned length.
#[no_mangle]
pub unsafe extern "C" fn arachne_encode_gray_png_v1(
    pixels: *const u8,
    width: u32,
    height: u32,
    length: &mut usize,
) -> *mut u8 {
    *length = 0;
    let pixels = unsafe { from_raw_parts(pixels, width as usize * height as usize) };
    let Ok(bytes) = encode(pixels, width, height) else {
        return null_mut();
    };
    *length = bytes.len();
    Box::into_raw(bytes.into_boxed_slice()).cast::<u8>()
}

/// # Safety
/// Data and length were returned by arachne_encode_gray_png_v1 and have not
/// been released.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_gray_png_v1(data: *mut u8, length: usize) {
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
