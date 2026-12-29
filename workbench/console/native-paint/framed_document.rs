//! Finish document frames directly from the premultiplied editing grid.

use crate::bicubic_resize::{bicubic_rgba_rows, premultiply, resize, unpremultiply, Kernel, PreviewFrame};
use crate::color_pixels::ColorEncoding;
use crate::document_dimensions::{default_frame, exact_window, sample_resolution, texture_sample};
use crate::document_png::{write_working_png, mask_clipboard_pixel, png_result, PngOutputError, PngSpaces};
use crate::feather_mask::DrawingMask;
use crate::mask::DOCUMENT_TILE_PIXELS;
use crate::uv_selection::Selection;
use std::io::Write;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

#[no_mangle]
pub extern "C" fn arachne_default_document_frame_v1(width: usize, height: usize, output: &mut [usize; 4]) {
    *output = default_frame(width as f64, height as f64).map(|value| value as usize);
}

/// Resolve the editing resolution and exact window before starting a composite.
#[no_mangle]
pub extern "C" fn arachne_plan_document_source_v1(
    frame: &[f64; 4], target: &[usize; 2], requested_resolution: usize, output: &mut [usize; 4],
) {
    let resolution = if requested_resolution == 0 { sample_resolution(*frame, *target) } else { requested_resolution };
    let [left, top, side] = exact_window(*frame, resolution).unwrap_or([0; 3]);
    *output = [resolution, left, top, side];
}

/// Resolve texture dimensions and the drawing resolution needed to populate them.
#[no_mangle]
pub extern "C" fn arachne_plan_document_texture_v1(
    frame: &[f64; 4], dimensions: &[usize; 2], limit: usize, output: &mut [usize; 3],
) {
    let ([width, height], resolution) = texture_sample(*dimensions, *frame, limit);
    *output = [width, height, resolution];
}

/// Calculate the native crop and filter extent for a full grid or exact window.
#[no_mangle]
pub extern "C" fn arachne_plan_document_frame_v1(
    source: &[usize; 2], dimensions: &[usize; 2], frame: &[f64; 4],
    limit: usize, target: Option<&[usize; 2]>, window: Option<&[usize; 2]>,
    output: &mut MaybeUninit<PreviewFrame>,
) -> bool {
    if let Some(plan) = PreviewFrame::for_document(*source, *dimensions, *frame, limit, target.copied(), window.copied()) {
        output.write(plan);
        true
    } else {
        false
    }
}

struct Document<'a> {
    source: &'a [[f32; 4]],
    side: usize,
    frame: &'a PreviewFrame,
    color: &'a ColorEncoding,
}

impl Document<'_> {
    fn row(&self, y: usize) -> &[[f32; 4]] {
        // Editing rows start at the UV origin. Output rows start at the top.
        let [left, top] = self.frame.origin;
        let start = (self.side - 1 - (top + y)) * self.side + left;
        &self.source[start..][..self.frame.shape[0]]
    }

    fn write_row<T>(&self, y: usize, output: &mut [T], store: impl FnMut(&mut T, [u8; 4])) {
        self.color.write(self.row(y), output, store);
    }

    fn write_preview_row(&self, y: usize, output: &mut [[u8; 4]]) {
        const SPAN: usize = 32;
        let row = self.row(y);
        let count = row.len() / SPAN;
        // Route detailed rows to the original contiguous encoder. Checking
        // the end of a few spans costs less than branching on every span.
        if count < 4 || [0, count / 2, count - 1].into_iter().all(|span| {
            row[span * SPAN] != row[(span + 1) * SPAN - 1]
        }) {
            self.color.write(row, output, |out, pixel| *out = pixel);
            return;
        }
        for (source, target) in row.chunks(SPAN).zip(output.chunks_mut(SPAN)) {
            let first = source[0];
            if source[source.len() - 1] == first && source.iter().all(|&pixel| pixel == first) {
                let mut encoded = [[0; 4]];
                self.color.write(&source[..1], &mut encoded, |out, pixel| *out = pixel);
                target.fill(encoded[0]);
            } else {
                self.color.write(source, target, |out, pixel| *out = pixel);
            }
        }
    }

    fn resample(&self, mut write: impl FnMut(usize, [u8; 4])) {
        resize(|y, row| {
            self.write_row(y, row, |out, pixel| *out = premultiply(pixel));
        }, self.frame.shape, self.frame.target, self.frame.region, Kernel::Bicubic,
        |index, pixel| write(index, unpremultiply(pixel)));
    }

    fn pack(&self, output: &mut [MaybeUninit<[u8; 4]>]) {
        if self.frame.resize {
            self.resample(|index, pixel| { output[index].write(pixel); });
        } else {
            for (y, row) in output.chunks_exact_mut(self.frame.target[0]).enumerate() {
                self.write_row(y, row, |out, pixel| { out.write(pixel); });
            }
        }
    }
}

pub(crate) fn sample_frame(
    source: &[[f32; 4]], side: usize, frame: &PreviewFrame, space: &str,
    filter: crate::bicubic_resize::SampleFilter,
) -> Vec<[u8; 4]> {
    let document = Document { source, side, frame, color: &ColorEncoding::working(space) };
    filter.sample(|y, row| document.write_row(y, row, |out, pixel| *out = pixel))
}

pub(crate) fn pack_frame(source: &[[f32; 4]], side: usize, frame: &PreviewFrame, space: &str) -> Vec<[u8; 4]> {
    let count = frame.target[0] * frame.target[1];
    let mut pixels = Vec::with_capacity(count);
    Document { source, side, frame, color: &ColorEncoding::working(space) }
        .pack(&mut pixels.spare_capacity_mut()[..count]);
    // The frame packer wrote every output pixel.
    unsafe { pixels.set_len(count) };
    pixels
}

// Channel export is untagged 8-bit grayscale, even on a 16-bit board.
// Preserve the original byte quantization and bicubic reconstruction
// without allocating a second image containing all four channels.
pub(crate) fn pack_channel(
    source: &[[f32; 4]], side: usize, frame: &PreviewFrame, space: &str, channel: usize,
) -> Vec<u8> {
    let document = Document { source, side, frame, color: &ColorEncoding::working(space) };
    let [width, height] = frame.target;
    let mut plane = vec![0; width * height];
    if frame.resize {
        document.resample(|index, pixel| plane[index] = pixel[channel]);
    } else {
        for (y, row) in plane.chunks_exact_mut(width).enumerate() {
            document.write_row(y, row, |out, pixel| *out = pixel[channel]);
        }
    }
    plane
}

pub(crate) fn write_channel_png(
    plane: &[u8], [width, height]: [usize; 2], output: impl Write,
) -> Result<(), png::EncodingError> {
    let mut encoder = png::Encoder::new(output, width as u32, height as u32);
    encoder.set_color(png::ColorType::Grayscale);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header()?;
    writer.write_image_data(plane)?;
    writer.finish()
}

pub(crate) fn write_rgba_frame(
    source: &[[f32; 4]], side: usize, frame: &PreviewFrame, space: &str,
    mut output: impl std::io::Write,
) -> std::io::Result<()> {
    rgba_bands(source, side, frame, space, |pixels| output.write_all(pixels.as_flattened()))
}

pub(crate) fn rgba_bands(
    source: &[[f32; 4]], side: usize, frame: &PreviewFrame, space: &str,
    mut emit: impl FnMut(&[[u8; 4]]) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let [width, height] = frame.target;
    let rows = (DOCUMENT_TILE_PIXELS / width).max(1);
    let color = ColorEncoding::working(space);
    let document = Document { source, side, frame, color: &color };
    let mut band = vec![[0; 4]; rows.min(height) * width];
    if frame.resize {
        // Both bicubic pass orders emit pixels in scanline order. Only
        // forward complete rows; the last band may be shorter.
        let mut filled = 0;
        let mut result = Ok(());
        document.resample(|_, pixel| {
            if result.is_ok() {
                band[filled] = pixel;
                filled += 1;
                if filled == band.len() {
                    result = emit(&band);
                    filled = 0;
                }
            }
        });
        result?;
        if filled > 0 {
            emit(&band[..filled])?;
        }
        return Ok(());
    }
    for first in (0..height).step_by(rows) {
        let pixels = &mut band[..(height - first).min(rows) * width];
        for (i, row) in pixels.chunks_exact_mut(width).enumerate() {
            document.write_preview_row(first + i, row);
        }
        emit(pixels)?;
    }
    Ok(())
}

pub(crate) fn write_native_frame_region(
    source: &[[f32; 4]], side: usize, frame: &PreviewFrame, space: &str,
    output: &mut [[u8; 4]], stride: usize,
) {
    let [width, height] = frame.target;
    let color = ColorEncoding::working(space);
    let document = Document { source, side, frame, color: &color };
    for y in 0..height {
        document.write_row(y, &mut output[y * stride..][..width], |out, pixel| *out = pixel);
    }
}

pub(crate) fn pack_mask_frame(
    mask: Option<&DrawingMask>, side: usize, frame: &PreviewFrame,
) -> Vec<[u8; 4]> {
    let [target_width, target_height] = frame.target;
    let Some(mask) = mask else {
        return vec![[255; 4]; target_width * target_height];
    };
    let [width, height] = frame.shape;
    let mut bytes = vec![[255; 4]; width * height];
    quantize_mask(mask, side, frame.shape, frame.origin, &mut bytes,
        |pixel, shade| pixel[..3].fill(shade));
    if frame.resize {
        bicubic_rgba_rows(
            |y, row| row.copy_from_slice(&bytes[y * width..][..width]),
            frame.shape, frame.target, frame.region,
        )
    } else {
        bytes
    }
}

pub(crate) fn pack_mask_grid(mask: &DrawingMask, side: usize) -> Vec<u8> {
    let mut bytes = vec![0; side * side];
    quantize_mask(mask, side, [side; 2], [0; 2], &mut bytes, |pixel, shade| *pixel = shade);
    bytes
}

pub(crate) fn quantize_mask<T>(mask: &DrawingMask, side: usize, size: [usize; 2], origin: [usize; 2],
    output: &mut [T], mut store: impl FnMut(&mut T, u8),
) {
    sample_mask(mask, side, size, origin, output, |p, v| store(p, crate::color_pixels::unit_byte(v)));
}

pub(crate) fn sample_mask<T>(mask: &DrawingMask, side: usize, [width, _]: [usize; 2], [left, top]: [usize; 2],
    output: &mut [T], mut store: impl FnMut(&mut T, f32),
) {
    let mut weights = vec![0.0; output.len().min(DOCUMENT_TILE_PIXELS)];
    for (tile, pixels) in output.chunks_mut(DOCUMENT_TILE_PIXELS).enumerate() {
        let start = tile * DOCUMENT_TILE_PIXELS;
        let weights = &mut weights[..pixels.len()];
        // The mask and its buffers stay live, and these coordinates belong to its grid.
        unsafe { mask.read(|index| {
            let pixel = start + index;
            ((side - 1 - top - pixel / width) * side + left + pixel % width) as isize
        }, weights) };
        for (pixel, &coverage) in pixels.iter_mut().zip(weights.iter()) {
            store(pixel, coverage);
        }
    }
}

/// # Safety
/// Source contains side squared pixels in bottom-up order. The frame was
/// calculated for this grid, and all buffers are disjoint. Output has room
/// for the target pixels. Space is a readable UTF-8 working-space name.
#[no_mangle]
pub unsafe extern "C" fn arachne_pack_document_frame_v2(
    source: *const [f32; 4], side: usize, frame: &PreviewFrame, space: *const u8, space_length: usize,
    output: *mut MaybeUninit<[u8; 4]>,
) -> bool {
    let Ok(space) = std::str::from_utf8(unsafe { from_raw_parts(space, space_length) }) else { return false };
    let source = unsafe { from_raw_parts(source, side * side) };
    let [width, height] = frame.target;
    let output = unsafe { from_raw_parts_mut(output, width * height) };
    let color = ColorEncoding::working(space);
    Document { source, side, frame, color: &color }.pack(output);
    true
}

pub(crate) fn write_frame_png(
    source: &[[f32; 4]], side: usize, frame: &PreviewFrame, working: &str, target: &str, output: impl Write,
) -> Result<(), PngOutputError> {
    let color = ColorEncoding::working(working);
    let document = Document { source, side, frame, color: &color };
    let [width, height] = frame.target;
    write_working_png([width as u32, height as u32], working, target, output, |write| {
        let mut row = vec![[0; 4]; width];
        if !frame.resize {
            for y in 0..height {
                document.write_row(y, &mut row, |out, pixel| *out = pixel);
                write(&mut row)?;
            }
            return Ok(());
        }
        let mut result = Ok(());
        document.resample(|index, pixel| {
            let column = index % width;
            row[column] = pixel;
            if column + 1 == width && result.is_ok() {
                result = write(&mut row);
            }
        });
        result
    })
}

pub(crate) fn write_clipboard(
    source: &[[f32; 4]], side: usize, frame: &PreviewFrame, space: &str, selection: &Selection,
    [left, top, width, height]: [usize; 4], output: impl Write,
) -> Result<(), &'static str> {
    let mut has_alpha = false;
    write_working_png([width as u32, height as u32], space, space, output, |write| {
        let mut row = vec![[0; 4]; width];
        let mut send = |y: usize, row: &mut [[u8; 4]]| {
            if let Some(coverage) = selection.bytes() {
                let start = (height - 1 - y) * width;
                for (pixel, &weight) in row.iter_mut().zip(&coverage[start..][..width]) {
                    mask_clipboard_pixel(pixel, weight, selection.weighted());
                }
            }
            has_alpha |= row.iter().any(|pixel| pixel[3] != 0);
            write(row)
        };
        if !frame.resize && frame.target == [width, height] {
            let document = Document { source, side, frame, color: &ColorEncoding::working(space) };
            for y in 0..height {
                document.write_row(y, &mut row, |out, pixel| *out = pixel);
                send(y, &mut row)?;
            }
            return Ok(());
        }
        let mut y = 0;
        rgba_bands(source, side, frame, space, |band| {
            for line in band.chunks_exact(frame.target[0]) {
                if (top..top + height).contains(&y) {
                    row.copy_from_slice(&line[left..][..width]);
                    send(y - top, &mut row)?;
                }
                y += 1;
            }
            Ok(())
        })
    }).map_err(|_| "无法编码选区 PNG")?;
    if !has_alpha {
        return Err("选区内没有可复制的像素");
    }
    Ok(())
}

/// # Safety
/// Source and frame satisfy arachne_pack_document_frame_v2.
/// Spaces contains two readable UTF-8 spans. Length and status are writable.
/// Release the returned output with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_encode_document_frame_png_v3(
    source: *const [f32; 4], side: usize, frame: &PreviewFrame,
    spaces: &PngSpaces, length: &mut usize, status: &mut u8,
) -> *mut u8 {
    let result = (|| {
        let (working, target) = unsafe { spaces.names()? };
        let source = unsafe { from_raw_parts(source, side * side) };
        let mut png = Vec::new();
        write_frame_png(source, side, frame, working, target, &mut png)?;
        Ok(png)
    })();
    png_result(result, length, status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resampled_bands_match_full_frame_in_both_pass_orders() {
        let side = 570;
        let source: Vec<_> = (0..side*side).map(|i| {
            let a = (i % 11) as f32 / 10.;
            [(i % 31) as f32 * a / 30., a, 0., a]
        }).collect();
        for target in [[523, 301], [363, 488]] {
            let frame = PreviewFrame {
                origin: [1, 2], shape: [560, 560], target,
                region: [0.5, 0.25, 559.75, 558.5], resize: true,
            };
            let expected = pack_frame(&source, side, &frame, "srgb");
            let mut received = Vec::new();
            rgba_bands(&source, side, &frame, "srgb", |band| {
                assert!(band.len() <= DOCUMENT_TILE_PIXELS);
                assert_eq!(band.len() % target[0], 0);
                received.extend_from_slice(band);
                Ok(())
            }).unwrap();
            assert!(received == expected);
            let mut calls = 0;
            assert!(rgba_bands(&source, side, &frame, "srgb", |_| {
                calls += 1;
                Err(std::io::Error::other("interrupted"))
            }).is_err());
            assert_eq!(calls, 1);
        }
    }

    #[test]
    fn preview_rows_match_working_color_encoding() {
        let side = 133;
        let frame = PreviewFrame {
            origin: [2, 3], shape: [131, 1], target: [131, 1], region: [0.0; 4], resize: false,
        };
        let mut source = vec![[0.0; 4]; side * side];
        let start = (side - 1 - frame.origin[1]) * side + frame.origin[0];
        let row = &mut source[start..start + frame.shape[0]];
        for (i, pixel) in row.iter_mut().enumerate() {
            *pixel = match i {
                0..32 => [0.49, 0.12, 0.25, 1.0],
                32..64 => [0.08, 0.13, 0.02, 0.25],
                64..96 if i % 2 == 0 || i == 95 => [0.21, 0.47, 0.81, 0.9],
                _ => [0.13, 0.0, 0.0, 0.0],
            };
        }
        for space in ["srgb", "linear-srgb", "display-p3", "rec709", "gray-g22"] {
            let color = ColorEncoding::working(space);
            let image = Document { source: &source, side, frame: &frame, color: &color };
            let mut expected = [[0; 4]; 131];
            let mut actual = expected;
            image.write_row(0, &mut expected, |out, pixel| *out = pixel);
            image.write_preview_row(0, &mut actual);
            assert_eq!(actual, expected, "{space}");
        }
    }
}
