//! Finish document frames directly from the premultiplied editing grid.

use crate::bicubic_resize::{premultiply, resize, unpremultiply, Kernel, PreviewFrame};
use crate::color_pixels::ColorEncoding;
use crate::document_dimensions::{default_frame, exact_window, sample_resolution, texture_sample};
use crate::document_png::{encode_working_png, png_result, PngOutputError, PngSpaces};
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

pub(crate) fn pack_frame(source: &[[f32; 4]], side: usize, frame: &PreviewFrame, space: &str) -> Vec<[u8; 4]> {
    let count = frame.target[0] * frame.target[1];
    let mut pixels = Vec::with_capacity(count);
    Document { source, side, frame, color: &ColorEncoding::working(space) }
        .pack(&mut pixels.spare_capacity_mut()[..count]);
    // The frame packer wrote every output pixel.
    unsafe { pixels.set_len(count) };
    pixels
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

pub(crate) fn encode_frame_png(
    source: &[[f32; 4]], side: usize, frame: &PreviewFrame, working: &str, target: &str,
) -> Result<Vec<u8>, PngOutputError> {
    let color = ColorEncoding::working(working);
    let document = Document { source, side, frame, color: &color };
    let [width, height] = frame.target;
    encode_working_png([width as u32, height as u32], working, target, |write| {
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
        encode_frame_png(source, side, frame, working, target)
    })();
    png_result(result, length, status)
}
