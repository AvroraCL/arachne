//! Finish document frames directly from the premultiplied editing grid.

use crate::bicubic_resize::{premultiply, resize, unpremultiply, Kernel, PreviewFrame};
use crate::color_pixels::{encode_pixel, srgb_byte, unit_byte, BUCKETS};
use crate::document_png::{encode_working_png, png_result, PngSpaces};
use crate::transfer::select_transfer;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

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

#[repr(C)]
pub struct ColorEncoding {
    params: [f32; 3],
    kind: u8,
    gray: bool,
    codes: *const [u8; BUCKETS + 1],
    boundaries: *const [f32; 256],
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

    fn write_row<T>(&self, y: usize, output: &mut [T], mut store: impl FnMut(&mut T, [u8; 4])) {
        let row = self.row(y);
        let ColorEncoding { kind, params, gray, codes, boundaries } = *self.color;
        match kind {
            1 => {
                // The sRGB quantization tables are initialized by the caller.
                let (codes, boundaries) = unsafe { (&*codes, &*boundaries) };
                for (&pixel, out) in row.iter().zip(output) {
                    store(out, encode_pixel(pixel, |rgb| rgb.map(|value| srgb_byte(value, codes, boundaries))));
                }
            }
            0 if !gray => {
                for (&pixel, out) in row.iter().zip(output) {
                    store(out, encode_pixel(pixel, |rgb| rgb.map(unit_byte)));
                }
            }
            _ => {
                let transfer = select_transfer::<true>(kind);
                for (&pixel, out) in row.iter().zip(output) {
                    store(out, encode_pixel(pixel, |rgb| transfer(rgb, params, gray).map(unit_byte)));
                }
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

/// # Safety
/// Source contains side squared pixels in bottom-up order. The frame was
/// calculated for this grid, and all buffers are disjoint. Output has room
/// for the target pixels. The encoding provides initialized sRGB tables
/// when kind is 1 and a valid transfer code otherwise.
#[no_mangle]
pub unsafe extern "C" fn arachne_pack_document_frame_v1(
    source: *const [f32; 4], side: usize, frame: &PreviewFrame, color: &ColorEncoding,
    output: *mut MaybeUninit<[u8; 4]>,
) {
    let source = unsafe { from_raw_parts(source, side * side) };
    let [width, height] = frame.target;
    let output = unsafe { from_raw_parts_mut(output, width * height) };
    Document { source, side, frame, color }.pack(output);
}

/// # Safety
/// Source, frame and encoding satisfy arachne_pack_document_frame_v1.
/// Spaces contains two readable UTF-8 spans. Length and status are writable.
/// Release the returned output with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_encode_document_frame_png_v2(
    source: *const [f32; 4], side: usize, frame: &PreviewFrame, encoding: &ColorEncoding,
    spaces: &PngSpaces, length: &mut usize, status: &mut u8,
) -> *mut u8 {
    let result = (|| {
        let (working, target) = unsafe { spaces.names()? };
        let source = unsafe { from_raw_parts(source, side * side) };
        let document = Document { source, side, frame, color: encoding };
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
    })();
    png_result(result, length, status)
}
