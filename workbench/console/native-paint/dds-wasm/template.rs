//! Custom RGBA export using Chromove's verified DDS mip chain and BC3 codec.
//! The worker feeds one shared PBR stream and optional per-tile overrides.
//! All RGBA components are independent data; never premultiply them.
use super::{compress, header, length, mips, HEADER, ROWS, STRIDE};
use std::{cell::RefCell, io::Cursor, ptr};

#[derive(Default)]
struct Pack {
    side: usize,
    next: usize,
    lanes: [u8; 4],
    pixels: Vec<u8>,
    scratch: Vec<u8>,
    done: bool,
}
thread_local! {static PACK:RefCell<Pack>=RefCell::default();}

// 0..14 = live channel, 15 = constant zero or a later override. Bit 7 inverts.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn recipe_begin(side: usize, channels: u32) -> *mut u8 {
    PACK.with_borrow_mut(|p| {
        *p = Pack::default();
        let lanes = channels.to_le_bytes();
        if !matches!(side, 512 | 1024 | 2048 | 4096 | 8192)
            || lanes.iter().any(|c| c & 127 > 15 || c & 127 == 5)
        {
            return ptr::null_mut();
        }
        p.side = side;
        p.lanes = lanes;
        p.pixels.resize(HEADER + side * side * 4, 0);
        if lanes.iter().all(|c| c & 127 == 15) {
            p.next = side;
            for pixel in p.pixels[HEADER..].chunks_exact_mut(4) {
                pixel.copy_from_slice(&lanes.map(|v| if v >= 128 { 255 } else { 0 }));
            }
        }
        p.scratch.resize(side * ROWS * STRIDE, 0);
        p.scratch.as_mut_ptr()
    })
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn recipe_rows(top: usize, rows: usize) -> bool {
    PACK.with_borrow_mut(|p| {
        if p.done || rows == 0 || rows > ROWS || top != p.next || top + rows > p.side {
            return false;
        }
        let start = HEADER + top * p.side * 4;
        for (pixel, source) in p.pixels[start..start + rows * p.side * 4]
            .chunks_exact_mut(4)
            .zip(p.scratch.chunks_exact(STRIDE))
        {
            for (out, k) in pixel.iter_mut().zip(p.lanes) {
                *out = source.get((k & 127) as usize).copied().unwrap_or(0)
                    ^ if k >= 128 { 255 } else { 0 };
            }
        }
        p.next += rows;
        true
    })
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn recipe_source(len: usize) -> *mut u8 {
    PACK.with_borrow_mut(|p| {
        if p.done || p.side == 0 || p.next != p.side || len == 0 || len > 384 * 1024 * 1024 {
            return ptr::null_mut();
        }
        p.scratch.resize(len, 0);
        p.scratch.as_mut_ptr()
    })
}

// Decode a PNG override once even when it supplies several channels. Zero
// skips a lane, 1..4 choose RGBA. The primary stream stays in straight RGBA.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn recipe_overlay(channels: u32) -> bool {
    PACK.with_borrow_mut(|p| {
        if p.done || p.side == 0 || p.next != p.side {
            return false;
        }
        let lanes = channels.to_le_bytes();
        let mut decoder = png::Decoder::new(Cursor::new(&p.scratch));
        decoder.set_transformations(png::Transformations::normalize_to_color8());
        let Ok(mut reader) = decoder.read_info() else {
            return false;
        };
        let info = reader.info();
        if info.width as usize != p.side || info.height != info.width {
            return false;
        }
        let stride = reader.output_color_type().0.samples();
        // Adam7 pass rows are sparse, so only these inputs need a temporary
        // frame. Let png scatter the samples, then apply the same lane mask.
        // Ordinary assets continue to decode one scanline at a time.
        let mut frame = Vec::new();
        let line = p.side * stride;
        if info.interlaced {
            let len = line * p.side;
            if reader.output_buffer_size() != Some(len) || frame.try_reserve_exact(len).is_err() {
                return false;
            }
            frame.resize(len, 0);
            if reader.next_frame(&mut frame).is_err() {
                return false;
            }
        }
        let mut decoded = frame.chunks_exact(line);
        for row in p.pixels[HEADER..].chunks_exact_mut(p.side * 4) {
            let scanline;
            let bytes = if let Some(bytes) = decoded.next() {
                bytes
            } else {
                let Ok(Some(src)) = reader.next_row() else {
                    return false;
                };
                scanline = src;
                scanline.data()
            };
            for (pixel, input) in row.chunks_exact_mut(4).zip(bytes.chunks_exact(stride)) {
                for (out, k) in pixel.iter_mut().zip(lanes) {
                    if k == 0 {
                        continue;
                    }
                    let idx = (k & 127).wrapping_sub(1) as usize;
                    if idx > 3 {
                        return false;
                    }
                    let v = if idx == 3 {
                        if stride % 2 == 0 {
                            input[stride - 1]
                        } else {
                            255
                        }
                    } else if stride < 3 {
                        input[0]
                    } else {
                        input[idx]
                    };
                    *out = v ^ if k >= 128 { 255 } else { 0 };
                }
            }
        }
        reader.finish().is_ok()
    })
}

fn png_output(p: &Pack, mode: u8) -> Result<Vec<u8>, png::EncodingError> {
    let mut out = Vec::new();
    let mut enc = png::Encoder::new(&mut out, p.side as u32, p.side as u32);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.set_compression(match mode {
        0 => png::Compression::Fast,
        1 => png::Compression::Balanced,
        _ => png::Compression::High,
    });
    let mut writer = enc.write_header()?;
    writer.write_image_data(&p.pixels[HEADER..])?;
    writer.finish()?;
    Ok(out)
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn recipe_finish(mode: u8) -> *const u8 {
    PACK.with_borrow_mut(|p| {
        if p.side == 0 || p.next != p.side || p.done || mode > 4 {
            return ptr::null();
        }
        p.scratch = Vec::new();
        if mode < 3 {
            let Ok(data) = png_output(p, mode) else {
                return ptr::null();
            };
            p.pixels = data;
        } else {
            p.pixels[..HEADER].copy_from_slice(&header([p.side; 2]));
            for pixel in p.pixels[HEADER..].chunks_exact_mut(4) {
                pixel.swap(0, 2);
            }
            p.pixels.resize(length([p.side; 2]), 0);
            if !mips(&mut p.pixels, [p.side; 2], false) || !mips(&mut p.pixels, [p.side; 2], true) {
                return ptr::null();
            }
            if mode == 4 {
                compress(&mut p.pixels, [p.side; 2])
            }
        }
        p.done = true;
        p.pixels.as_ptr()
    })
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn recipe_len() -> usize {
    PACK.with_borrow(|p| if p.done { p.pixels.len() } else { 0 })
}
