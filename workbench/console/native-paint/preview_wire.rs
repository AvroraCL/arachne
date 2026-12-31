//! Pack native preview tiles in the workbench's existing wire formats.

use crate::feather_mask::DrawingMask;
use crate::filters::{blur, gaussian_box};
use crate::live_frame::{header as live_header, DEFLATED, ERROR, MAX_BODY as LIVE_REPLY_LIMIT, RAW};
use flate2::{write::{GzEncoder, ZlibEncoder}, Compression};
use std::io::Write;
use std::ptr::null_mut;
use std::slice::from_raw_parts;

pub(crate) use crate::brush_tile_wire::{ABOVE, BELOW, FEATHER, MASK};

#[repr(C)]
pub struct BrushWindow {
    pub(crate) size: usize,
    pub(crate) x: usize,
    pub(crate) y: usize,
    pub(crate) side: usize,
    pub(crate) feather: f64,
    pub(crate) flags: u8,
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

pub(crate) fn write_live_reply(
    output: &mut impl Write, id: u64, bytes: &[u8], error: bool, window: bool,
) -> std::io::Result<()> {
    let packed = if window && !error && bytes.len() <= LIVE_REPLY_LIMIT {
        compress_window(bytes)
    } else {
        None
    };
    let (bytes, kind) = if bytes.len() > LIVE_REPLY_LIMIT {
        ("实时预览超过 68 MiB".as_bytes(), ERROR)
    } else if let Some(packed) = packed.as_deref() {
        (packed, DEFLATED)
    } else {
        (bytes, if error { ERROR } else { RAW })
    };
    output.write_all(&live_header(id, kind, bytes.len()))?;
    output.write_all(bytes)?;
    output.flush()
}

fn deflate_preview<'a>(parts: impl IntoIterator<Item = &'a [u8]>, level: Compression) -> Option<Vec<u8>> {
    let mut stream = ZlibEncoder::new(Vec::new(), level);
    for part in parts {
        stream.write_all(part).ok()?;
    }
    stream.finish().ok()
}

fn compress_window(pixels: &[u8]) -> Option<Vec<u8>> {
    const PROBE: usize = 4096;
    if pixels.len() < 1024 * 1024 {
        return None;
    }
    let middle = pixels.len() / 2;
    let probe = deflate_preview(
        [&pixels[..PROBE], &pixels[middle..middle + PROBE], &pixels[pixels.len() - PROBE..]],
        Compression::fast(),
    )?;
    if probe.len() >= PROBE * 3 / 2 {
        return None;
    }
    deflate_preview([pixels], Compression::new(3)).filter(|packed| packed.len() < pixels.len())
}

/// Encode one warm preview worker reply. The upper two header bits are the
/// reply kind and the remaining bits are the byte count after the request ID.
/// A null result lets the caller write the original body without copying it.
///
/// # Safety
/// The input contains length initialized bytes. Header is disjoint and
/// writable. A non-null result owns the number of bytes encoded in the
/// header and must be freed with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_frame_live_preview_v1(
    id: u64, data: *const u8, length: usize, error: bool, window: bool, header: &mut [u8; 12],
) -> *mut u8 {
    let reply = if length > LIVE_REPLY_LIMIT {
        Some((ERROR, "实时预览超过 68 MiB".as_bytes().to_vec()))
    } else if window && !error {
        compress_window(unsafe { from_raw_parts(data, length) }).map(|packed| (DEFLATED, packed))
    } else {
        None
    };
    if let Some((kind, reply)) = reply {
        *header = live_header(id, kind, reply.len());
        Box::into_raw(reply.into_boxed_slice()).cast::<u8>()
    } else {
        // A window that did not compress still uses the unmodified body.
        let kind = if error { ERROR } else { RAW };
        *header = live_header(id, kind, length);
        null_mut()
    }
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
    encode_brush_tile(window, mask, |plane, pixels| {
        if !render(plane, pixels.as_mut_ptr()) {
            return Err("无法合成笔刷底图".into());
        }
        Ok(())
    }).map_or(null_mut(), |bytes| response_buffer(bytes, length))
}

pub(crate) fn encode_brush_tile(
    window: &BrushWindow, mask: Option<&DrawingMask>,
    render: impl FnMut(u8, &mut [[f32; 4]]) -> Result<(), Box<dyn std::error::Error>>,
) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    if window.flags & (ABOVE | BELOW) != 0
        && std::thread::available_parallelism().is_ok_and(|n| n.get() > 1)
    {
        let colors = 1 + (window.flags & (ABOVE | BELOW)).count_ones() as usize;
        let masks = (window.flags & (MASK | FEATHER)).count_ones() as usize;
        let raw_bytes = window.side * window.side * (colors * 4 + masks) * std::mem::size_of::<f32>();
        let mut wire = crate::parallel_deflate::StreamingGzip::new(raw_bytes);
        write_brush_tile(window, mask, render, &mut wire)?;
        return Ok(wire.finish()?);
    }
    let mut wire = GzEncoder::new(Vec::new(), Compression::new(3));
    write_brush_tile(window, mask, render, &mut wire)?;
    Ok(wire.finish()?)
}

fn write_brush_tile(
    window: &BrushWindow, mask: Option<&DrawingMask>,
    mut render: impl FnMut(u8, &mut [[f32; 4]]) -> Result<(), Box<dyn std::error::Error>>,
    mut wire: impl Write,
) -> Result<(), Box<dyn std::error::Error>> {
    wire.write_all(&u32::from(window.flags).to_le_bytes())?;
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
            render(plane, &mut canvas)?;
            window.plane(&canvas, &mut wire)?;
        }
    }
    if window.flags & MASK != 0 {
        if window.flags & FEATHER != 0 {
            let mut raw = vec![1.0; count];
            if let Some(mask) = mask {
                unsafe { mask.read(|i| i as isize, &mut raw) };
            }
            window.plane(raw.as_chunks::<1>().0, &mut wire)?;
            // Filter on the same padded grid, with the original axis order.
            let (half, edge) = gaussian_box(window.feather);
            blur(&mut raw, window.size, window.size, 1, half, edge);
            window.plane(raw.as_chunks::<1>().0, &mut wire)?;
        } else {
            let mut coverage = vec![1.0; window.side];
            for row in window.rows() {
                let first = row * window.size + window.x;
                if let Some(mask) = mask {
                    unsafe { mask.read(|i| (first + i) as isize, &mut coverage) };
                }
                samples(&coverage, &mut wire)?;
            }
        }
    }
    Ok(())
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
