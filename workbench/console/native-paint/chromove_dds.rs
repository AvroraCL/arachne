// SPDX-License-Identifier: GPL-3.0-only
// Port of HAREKAZE-467/Chromove (38580bf), chromove-dds and chromove-wt-maps.
// Consume unassociated PBR bytes. No canvas premultiplication, including alpha=0.
use std::cell::RefCell;
#[cfg(not(target_arch = "wasm32"))]
#[path = "dds-wasm/native.rs"]
pub mod native;
#[cfg(any(target_arch = "wasm32", test))]
mod wt_assist;
mod wt_protection;

const HEADER: usize = 128;
const STRIDE: usize = 15;
const ROWS: usize = 32;

type Extent = [usize; 2];

fn levels([w, h]: Extent) -> impl Iterator<Item = Extent> {
    (0..=w.max(h).ilog2()).map(move |level| [(w >> level).max(1), (h >> level).max(1)])
}

fn header([side, height]: Extent) -> [u8; HEADER] {
    let mut b = [0; HEADER];
    for (offset, value) in [
        (0, 0x20534444u32),
        (4, 124),
        (8, 0x2100f),
        (12, height as u32),
        (16, side as u32),
        (20, side as u32 * 4),
        (28, side.max(height).ilog2() + 1),
        (76, 32),
        (80, 0x41),
        (88, 32),
        (92, 0xff0000),
        (96, 0xff00),
        (100, 255),
        (104, 0xff000000),
        (108, 0x401008),
    ] {
        b[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
    }
    b
}
fn length(size: Extent) -> usize {
    HEADER + levels(size).map(|[w, h]| w * h * 4).sum::<usize>()
}

#[derive(Default, Clone, Copy)]
struct Options {
    flip: bool,
    wt_source: bool,
    bc3: bool,
    alpha: Option<u8>,
}

fn map_band(dst: &mut [u8], src: &[u8], material: bool, options: Options) -> bool {
    if src.len() % STRIDE != 0 || dst.len() != src.len() / STRIDE * 4 {
        return false;
    }
    for (d, s) in dst.chunks_exact_mut(4).zip(src.chunks_exact(STRIDE)) {
        let y = if options.flip { 255 - s[7] } else { s[7] };
        let pixel = if material && options.wt_source {
            // Inverse of wt-assets::model::split. The file stores BGRA.
            [s[3], 255 - y, 255 - s[4], s[6]]
        } else if material {
            [s[3], s[6], 255 - s[4], y]
        } else {
            [s[2], s[1], s[0], options.alpha.unwrap_or(s[13])]
        };
        d.copy_from_slice(&pixel);
    }
    // Read the encoded BGRA planes back as RGBA while the source is still available.
    dst.chunks_exact(4)
        .zip(src.chunks_exact(STRIDE))
        .all(|(b, s)| {
            let rgba = [b[2], b[1], b[0], b[3]];
            if material && options.wt_source {
                rgba == [
                    255 - s[4],
                    s[7] ^ if options.flip { 0 } else { 255 },
                    s[3],
                    s[6],
                ]
            } else if material {
                rgba == [
                    255 - s[4],
                    s[6],
                    s[3],
                    s[7] ^ if options.flip { 255 } else { 0 },
                ]
            } else {
                rgba == [s[0], s[1], s[2], options.alpha.unwrap_or(s[13])]
            }
        })
}

fn mips(bytes: &mut [u8], size: Extent, verify: bool) -> bool {
    if !size.iter().all(|n| n.is_power_of_two())
        || bytes.len() != length(size)
        || bytes[..HEADER] != header(size)
    {
        return false;
    }
    let mut tail = &mut bytes[HEADER..];
    for [w, h] in levels(size).take_while(|s| *s != [1, 1]) {
        let (src, rest) = tail.split_at_mut(w * h * 4);
        let (nw, nh) = ((w / 2).max(1), (h / 2).max(1));
        let row = if h > 1 { w * 4 } else { 0 };
        let col = if w > 1 { 4 } else { 0 };
        for (i, dst) in rest[..nw * nh * 4].chunks_exact_mut(4).enumerate() {
            let base = (i / nw * w + i % nw) * 8;
            for (c, byte) in dst.iter_mut().enumerate() {
                let p = base + c;
                let sum = src[p] as u16
                    + src[p + col] as u16
                    + src[p + row] as u16
                    + src[p + row + col] as u16;
                let average = ((sum + 2) / 4) as u8;
                if verify {
                    if *byte != average {
                        return false;
                    }
                } else {
                    *byte = average;
                }
            }
        }
        tail = rest;
    }
    true
}

// Compress each verified mip independently, including the final sub-block levels.
fn compress(bytes: &mut Vec<u8>, size: Extent) {
    use texpresso::{Algorithm, Format, Params};
    let format = Format::Bc3;
    let mut out = bytes[..HEADER].to_vec();
    out[8..12].copy_from_slice(&0xa1007u32.to_le_bytes());
    out[20..24].copy_from_slice(&(format.compressed_size(size[0], size[1]) as u32).to_le_bytes());
    out[80..108].fill(0);
    out[80] = 4;
    out[84..88].copy_from_slice(b"DXT5");
    let mut data = &mut bytes[HEADER..];
    for [w, h] in levels(size) {
        let (pixels, rest) = data.split_at_mut(w * h * 4);
        for pixel in pixels.chunks_exact_mut(4) {
            pixel.swap(0, 2);
        }
        let start = out.len();
        out.resize(start + format.compressed_size(w, h), 0);
        format.compress(
            pixels,
            w,
            h,
            Params {
                algorithm: Algorithm::RangeFit,
                ..Default::default()
            },
            &mut out[start..],
        );
        data = rest;
    }
    *bytes = out;
}

#[derive(Default)]
struct Encoder {
    side: usize,
    targets: [Extent; 2],
    row: usize,
    input: Vec<u8>,
    color: Vec<u8>,
    material: Vec<u8>,
    options: Options,
    output_len: usize,
}
thread_local! {static ENCODER:RefCell<Encoder>=RefCell::default();}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn begin(side: usize, material: bool, flip: bool) -> *mut u8 {
    begin_skin(side, material, flip, false, false, 0)
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn begin_skin(
    side: usize,
    material: bool,
    flip: bool,
    wt_source: bool,
    bc3: bool,
    alpha: u32,
) -> *mut u8 {
    if !(ROWS..=4096).contains(&side) || !side.is_power_of_two() {
        return std::ptr::null_mut();
    }
    ENCODER.with_borrow_mut(|e| {
        e.side = side;
        e.targets = [[side, side]; 2];
        e.row = 0;
        e.options = Options {
            flip,
            wt_source,
            bc3,
            alpha: match alpha {
                1 => Some(0),
                2 => Some(255),
                _ => None,
            },
        };
        e.output_len = 0;
        e.input.resize(side * ROWS * STRIDE, 0);
        e.color.resize(length([side, side]), 0);
        e.material
            .resize(if material { length([side, side]) } else { 0 }, 0);
        for bytes in [&mut e.color, &mut e.material] {
            if !bytes.is_empty() {
                bytes[..HEADER].copy_from_slice(&header([side, side]));
            }
        }
        e.input.as_mut_ptr()
    })
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn push(top: usize) -> bool {
    ENCODER.with_borrow_mut(|e| {
        if e.row != top || top >= e.side {
            return false;
        }
        let start = HEADER + top * e.side * 4;
        let range = start..start + ROWS * e.side * 4;
        if !map_band(&mut e.color[range.clone()], &e.input, false, e.options)
            || !e.material.is_empty()
                && !map_band(&mut e.material[range], &e.input, true, e.options)
        {
            return false;
        }
        e.row += ROWS;
        true
    })
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn resize_plane(material: bool, w: usize, h: usize) -> *const u8 {
    ENCODER.with_borrow_mut(|e| {
        let side = e.side;
        let target = &mut e.targets[material as usize];
        let bytes = if material {
            &mut e.material
        } else {
            &mut e.color
        };
        if e.row != side
            || e.output_len != 0
            || *target != [side, side]
            || bytes.is_empty()
            || ![w, h].iter().all(|&n| n.is_power_of_two() && n <= side)
        {
            return std::ptr::null();
        }
        // PBR streams use a square UV domain. Compact each plane in place by
        // averaging the exact footprint, preserving RGB under zero alpha.
        if [w, h] != [side, side] {
            let (dx, dy) = (side / w, side / h);
            let count = (dx * dy) as u32;
            let pixels = &mut bytes[HEADER..];
            for y in 0..h {
                for x in 0..w {
                    let mut sum = [0u32; 4];
                    for row in y * dy..(y + 1) * dy {
                        let start = (row * side + x * dx) * 4;
                        for p in pixels[start..start + 4 * dx].chunks_exact(4) {
                            for c in 0..4 {
                                sum[c] += p[c] as u32;
                            }
                        }
                    }
                    let offset = (y * w + x) * 4;
                    pixels[offset..offset + 4]
                        .copy_from_slice(&sum.map(|v| ((v + count / 2) / count) as u8));
                }
            }
            *target = [w, h];
            bytes.truncate(length(*target));
            bytes[..HEADER].copy_from_slice(&header(*target));
        }
        bytes[HEADER..].as_ptr()
    })
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn finish(material: bool) -> *const u8 {
    ENCODER.with_borrow_mut(|e| {
        let bytes = if material {
            &mut e.material
        } else {
            &mut e.color
        };
        let size = e.targets[material as usize];
        if e.side == 0 || e.row != e.side || !mips(bytes, size, false) || !mips(bytes, size, true) {
            return std::ptr::null();
        }
        if e.options.bc3 {
            compress(bytes, size);
        }
        e.output_len = bytes.len();
        bytes.as_ptr()
    })
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn byte_len() -> usize {
    ENCODER.with_borrow(|e| e.output_len)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[cfg(not(target_arch = "wasm32"))]
    fn linked_image_rebuilds_rectangular_mips_preserving_original_alpha() {
        let mut b = vec![0; length([2, 1])];
        b[..HEADER].copy_from_slice(&header([2, 1]));
        b[HEADER + 3] = 80;
        assert!(mips(&mut b, [2, 1], false));
        let mut data = Vec::new();
        let mut encoder = png::Encoder::new(&mut data, 2, 1);
        encoder.set_color(png::ColorType::Rgba);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&[10, 20, 30, 255, 30, 40, 50, 0])
            .unwrap();
        native::replace_image(&mut b, &data, true).unwrap();
        assert_eq!(
            &b[HEADER..],
            &[30, 20, 10, 80, 50, 40, 30, 0, 40, 30, 20, 40]
        );
        native::replace_image(&mut b, &data, false).unwrap();
        assert_eq!(b[HEADER + 3], 255);
        b.pop();
        assert!(native::verify_original(&mut b).is_err());
    }
    #[test]
    fn reject_damage_and_truncation() {
        let mut b = vec![0; length([4, 4])];
        b[..HEADER].copy_from_slice(&header([4, 4]));
        b[HEADER + 3] = 255;
        assert!(mips(&mut b, [4, 4], false));
        assert_eq!(b[HEADER + 64 + 3], 64);
        assert!(mips(&mut b, [4, 4], true));
        *b.last_mut().unwrap() = 0;
        assert!(!mips(&mut b, [4, 4], true));
        b.pop();
        assert!(!mips(&mut b, [4, 4], true));
    }
    #[test]
    fn bands_must_be_contiguous() {
        assert!(begin(33, false, false).is_null());
        begin(64, false, false);
        assert!(!push(32));
        assert!(push(0));
        assert!(!push(0));
        assert!(finish(false).is_null());
        assert!(push(32));
        assert!(!finish(false).is_null());
        assert!(finish(true).is_null());
    }
}

#[cfg(target_arch = "wasm32")]
#[path = "dds-wasm/archive.rs"]
mod archive;

#[path = "dds-wasm/template.rs"]
mod template;

#[cfg(any(target_arch = "wasm32", test))]
#[path = "dds-wasm/scalar_paint.rs"]
mod scalar_paint;
