//! Pack native preview tiles in the workbench's existing wire formats.

use crate::feather_mask::DrawingMask;
use crate::filters::{blur, gaussian_box};
use flate2::{write::GzEncoder, Compression};
use std::io::Write;
use std::ptr::null_mut;
use std::slice::from_raw_parts;

const BELOW: u8 = 1;
const ABOVE: u8 = 2;
const MASK: u8 = 4;
const FEATHER: u8 = 8;

#[repr(C)]
pub struct BrushWindow {
    size: usize,
    x: usize,
    y: usize,
    side: usize,
    feather: f64,
    flags: u8,
}

impl BrushWindow {
    fn rows(&self) -> impl Iterator<Item = usize> + '_ {
        // The compositor stores bottom-up rows. Clients consume top-down rows.
        (self.size - self.y - self.side..self.size - self.y).rev()
    }

    fn plane<const N: usize>(&self, pixels: &[[f32; N]], output: &mut impl Write) -> std::io::Result<()> {
        for row in self.rows() {
            let first = row * self.size + self.x;
            samples(pixels[first..first + self.side].as_flattened(), output)?;
        }
        Ok(())
    }
}

fn samples(row: &[f32], output: &mut impl Write) -> std::io::Result<()> {
    #[cfg(target_endian = "little")]
    {
        let bytes = unsafe { from_raw_parts(row.as_ptr().cast::<u8>(), std::mem::size_of_val(row)) };
        output.write_all(bytes)?;
    }
    #[cfg(target_endian = "big")]
    for value in row {
        output.write_all(&value.to_le_bytes())?;
    }
    Ok(())
}

fn response_buffer(response: Vec<u8>, length: &mut usize) -> *mut u8 {
    *length = response.len();
    Box::into_raw(response.into_boxed_slice()).cast::<u8>()
}

/// Stream the active color, optional neighbors and optional coverage planes
/// as one gzip member. All color composites reuse the same scratch canvas.
///
/// # Safety
/// The crop fits the square grid. Render writes the selected plane into
/// exactly size squared RGBA pixels. It may mutate that canvas during the
/// callback and must not keep the pointer. The optional mask samples the
/// same grid and remains alive until the function returns. Dispose of a
/// successful response with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_encode_brush_tile_v1(
    window: &BrushWindow, mask: Option<&DrawingMask>,
    render: extern "C" fn(u8, *mut [f32; 4]) -> bool, length: &mut usize,
) -> *mut u8 {
    *length = 0;
    let mut wire = GzEncoder::new(Vec::new(), Compression::new(3));
    if wire.write_all(&u32::from(window.flags).to_le_bytes()).is_err() {
        return null_mut();
    }
    let count = window.size * window.size;
    {
        let mut canvas = vec![[0.0; 4]; count];
        for plane in [0, BELOW, ABOVE] {
            if plane != 0 {
                if window.flags & plane == 0 {
                    continue;
                }
                canvas.fill([0.0; 4]);
            }
            if !render(plane, canvas.as_mut_ptr()) || window.plane(&canvas, &mut wire).is_err() {
                return null_mut();
            }
        }
    }
    if window.flags & MASK != 0 {
        if window.flags & FEATHER != 0 {
            let mut raw = vec![1.0; count];
            if let Some(mask) = mask {
                unsafe { mask.read(|i| i as isize, &mut raw) };
            }
            if window.plane(raw.as_chunks::<1>().0, &mut wire).is_err() {
                return null_mut();
            }
            // Filter on the same padded grid, with the original axis order.
            let (half, edge) = gaussian_box(window.feather);
            blur(&mut raw, window.size, window.size, 1, half, edge);
            if window.plane(raw.as_chunks::<1>().0, &mut wire).is_err() {
                return null_mut();
            }
        } else {
            let mut coverage = vec![1.0; window.side];
            for row in window.rows() {
                let first = row * window.size + window.x;
                if let Some(mask) = mask {
                    unsafe { mask.read(|i| (first + i) as isize, &mut coverage) };
                }
                if samples(&coverage, &mut wire).is_err() {
                    return null_mut();
                }
            }
        }
    }
    wire.finish().map_or(null_mut(), |bytes| response_buffer(bytes, length))
}

#[repr(C)]
pub struct PreviewBytes {
    source: *const u8,
    stride: isize,
    row_bytes: usize,
    rows: usize,
}

impl PreviewBytes {
    // The caller guarantees each row remains initialized and readable.
    unsafe fn write(&self, output: &mut impl Write) -> std::io::Result<()> {
        for y in 0..self.rows as isize {
            let source = unsafe { from_raw_parts(self.source.offset(y * self.stride), self.row_bytes) };
            output.write_all(source)?;
        }
        Ok(())
    }
}

/// Pack an exact window with its marker, or stream several move planes
/// in their original order. No intermediate contiguous RGBA copy is needed.
///
/// # Safety
/// The descriptors contain count initialized views. Each view has rows
/// initialized rows with row_bytes readable bytes at the signed stride.
/// A non-compressed request contains exactly one view. Dispose of a
/// successful result with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_encode_preview_windows_v1(
    windows: *const PreviewBytes, count: usize, gzip: bool, length: &mut usize,
) -> *mut u8 {
    *length = 0;
    let windows = unsafe { from_raw_parts(windows, count) };
    if gzip {
        let mut wire = GzEncoder::new(Vec::new(), Compression::new(3));
        for window in windows {
            if unsafe { window.write(&mut wire) }.is_err() {
                return null_mut();
            }
        }
        wire.finish().map_or(null_mut(), |bytes| response_buffer(bytes, length))
    } else {
        let window = &windows[0];
        let mut response = Vec::with_capacity(1 + window.row_bytes * window.rows);
        response.push(b'W');
        if unsafe { window.write(&mut response) }.is_err() {
            return null_mut();
        }
        response_buffer(response, length)
    }
}
