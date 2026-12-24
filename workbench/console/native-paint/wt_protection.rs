//! UV coverage and original PNG restoration before mipmap generation.
//! UVs are glTF TEXCOORD_0 (top-left origin). Never premultiply color by alpha.
use super::{ENCODER, HEADER};
use std::{cell::RefCell, io::Cursor};

#[derive(Default)]
struct Protection {
    size: [usize; 2],
    mask: Vec<u8>, // bit 0: protected, bit 1: also covered by another object
    input: Vec<u8>,
    budget: usize,
}
thread_local! {static STATE:RefCell<Protection>=RefCell::default();}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn protection_reset(size: usize) -> *const u8 {
    protection_rect(size, size)
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn protection_rect(w: usize, h: usize) -> *const u8 {
    if ![w, h]
        .iter()
        .all(|n| (1..=4096).contains(n) && n.is_power_of_two())
    {
        return std::ptr::null();
    }
    STATE.with_borrow_mut(|s| {
        s.size = [w, h];
        s.mask.resize(w * h, 0);
        s.mask.fill(0);
        s.budget = 128 * w * h + 16_000_000;
        s.mask.as_ptr()
    })
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn protection_buffer(bytes: usize) -> *mut u8 {
    if bytes == 0 || bytes > 96 * 1024 * 1024 {
        return std::ptr::null_mut();
    }
    STATE.with_borrow_mut(|s| {
        s.input.resize(bytes, 0);
        s.input.as_mut_ptr()
    })
}

type Point = [f64; 2];
fn edge(a: Point, b: Point, p: Point) -> f64 {
    (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
}
fn triangle(
    mask: &mut [u8],
    size: [usize; 2],
    budget: &mut usize,
    tri: [Point; 3],
    flag: u8,
) -> Option<()> {
    let [a, b, c] = tri;
    let area = edge(a, b, c);
    if area == 0.0 {
        return Some(());
    }
    let limits = |i: usize| {
        let min = a[i].min(b[i]).min(c[i]);
        let max = a[i].max(b[i]).max(c[i]);
        ((min - 0.5).ceil() as i32, (max - 0.5).floor() as i32)
    };
    let (left, right) = limits(0);
    let (top, bottom) = limits(1);
    if right < left || bottom < top {
        return Some(());
    }
    *budget = budget.checked_sub((right - left + 1) as usize * (bottom - top + 1) as usize)?;
    let sign = area.signum();
    let [w, h] = size;
    for y in top..=bottom {
        for x in left..=right {
            let p = [x as f64 + 0.5, y as f64 + 0.5];
            if edge(a, b, p) * sign >= 0.0
                && edge(b, c, p) * sign >= 0.0
                && edge(c, a, p) * sign >= 0.0
            {
                mask[(y as usize & (h - 1)) * w + (x as usize & (w - 1))] |= flag;
            }
        }
    }
    Some(())
}

impl Protection {
    fn mesh(&mut self, uv_bytes: usize, protected: bool) -> Option<()> {
        if self.size.contains(&0) || uv_bytes % 8 != 0 || uv_bytes >= self.input.len() {
            return None;
        }
        let (uv, indices) = self.input.split_at(uv_bytes);
        if indices.len() % 12 != 0 {
            return None;
        }
        let mut points = Vec::with_capacity(uv.len() / 8);
        for xy in uv.chunks_exact(8) {
            let coord = |p: &[u8], dim: usize| {
                let v = f32::from_le_bytes(p.try_into().ok()?);
                (-2.0..=3.0).contains(&v).then_some(v as f64 * dim as f64)
            };
            points.push([
                coord(&xy[..4], self.size[0])?,
                coord(&xy[4..], self.size[1])?,
            ]);
        }
        for index in indices.chunks_exact(12) {
            let point = |p: &[u8]| {
                points
                    .get(u32::from_le_bytes(p.try_into().ok()?) as usize)
                    .copied()
            };
            let tri = [
                point(&index[..4])?,
                point(&index[4..8])?,
                point(&index[8..])?,
            ];
            triangle(
                &mut self.mask,
                self.size,
                &mut self.budget,
                tri,
                if protected { 1 } else { 2 },
            )?;
        }
        Some(())
    }

    fn restore(&self, plane: u32) -> Option<()> {
        let mut reader = png::Decoder::new(Cursor::new(&self.input))
            .read_info()
            .ok()?;
        let info = reader.info();
        let (w, h) = (info.width as usize, info.height as usize);
        if w == 0
            || w > 4096
            || h == 0
            || h > 4096
            || info.color_type != png::ColorType::Rgba
            || info.bit_depth != png::BitDepth::Eight
            || info.animation_control.is_some()
        {
            return None;
        }
        let mut rgba = vec![0; w * h * 4];
        reader.next_frame(&mut rgba).ok()?;
        reader.finish().ok()?;
        ENCODER.with_borrow_mut(|e| {
            if self.size.contains(&0)
                || self.size != e.targets[usize::from(plane != 0)]
                || e.row != e.side
                || e.output_len != 0
                || (plane != 0 && (!e.options.wt_source || e.material.is_empty() || plane > 2))
            {
                return None;
            }
            let dst = if plane == 0 {
                &mut e.color
            } else {
                &mut e.material
            };
            for (i, &bits) in self.mask.iter().enumerate() {
                if bits & 1 == 0 {
                    continue;
                }
                let (x, y) = (i % self.size[0], i / self.size[0]);
                let sx = (2 * x + 1) * w / (2 * self.size[0]);
                let sy = (2 * y + 1) * h / (2 * self.size[1]);
                let k = 4 * (sy * w + sx);
                let p = &rgba[k..k + 4];
                let offset = HEADER + 4 * i;
                let d = &mut dst[offset..offset + 4];
                // BGRA. Invert only the exact transforms from wt-assets::split.
                match plane {
                    0 => d.copy_from_slice(&[p[2], p[1], p[0], p[3]]),
                    1 => {
                        d[3] = p[0];
                        d[1] = 255 - p[1];
                    }
                    _ => {
                        d[0] = p[2];
                        d[2] = 255 - p[1];
                    }
                }
            }
            Some(())
        })
    }
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn protection_mesh(uv_bytes: usize, protected: bool) -> bool {
    STATE.with_borrow_mut(|s| s.mesh(uv_bytes, protected).is_some())
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn protection_restore(plane: u32) -> bool {
    STATE.with_borrow(|s| s.restore(plane).is_some())
}

// Only original island texels can donate. In a narrow gutter the closest
// island wins, with stable row order on ties. Copy all four bytes verbatim,
// including RGB under zero alpha and the two packed normal components.
fn pad_edges(mask: &[u8], [w, h]: [usize; 2], pixels: &mut [u8]) {
    let mut distance = vec![10u8; mask.len()];
    for (src, &bits) in mask.iter().enumerate() {
        if bits == 0 {
            continue;
        }
        let (x, y) = (src % w, src / w);
        // Use the same repeat addressing as the UV rasterizer.
        let at = |dx: isize, dy: isize| {
            (y.wrapping_add_signed(dy) & (h - 1)) * w + (x.wrapping_add_signed(dx) & (w - 1))
        };
        if mask[at(-1, 0)] != 0
            && mask[at(1, 0)] != 0
            && mask[at(0, -1)] != 0
            && mask[at(0, 1)] != 0
        {
            continue;
        }
        for dy in -3isize..=3 {
            for dx in -3isize..=3 {
                let d = (dx * dx + dy * dy) as u8;
                if d > 9 {
                    continue;
                }
                let dst = at(dx, dy);
                if mask[dst] == 0 && d < distance[dst] {
                    distance[dst] = d;
                    pixels.copy_within(src * 4..src * 4 + 4, dst * 4);
                }
            }
        }
    }
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn pad_uv_edges(material: bool) -> bool {
    STATE.with_borrow(|s| {
        ENCODER.with_borrow_mut(|e| {
            if s.size.contains(&0)
                || s.size != e.targets[material as usize]
                || e.row != e.side
                || e.output_len != 0
                || !s.mask.iter().any(|&v| v != 0)
            {
                return false;
            }
            let dst = if material {
                &mut e.material
            } else {
                &mut e.color
            };
            let Some(pixels) = dst.get_mut(HEADER..HEADER + s.mask.len() * 4) else {
                return false;
            };
            pad_edges(&s.mask, s.size, pixels);
            true
        })
    })
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn pad_plane(pixels: &mut [u8]) {
    STATE.with_borrow(|s| pad_edges(&s.mask, s.size, pixels))
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn covered() -> bool {
    STATE.with_borrow(|s| s.mask.iter().any(|b| b & 1 != 0))
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn load(parts: &[&[u8]]) -> bool {
    let size = parts.iter().map(|bytes| bytes.len()).sum();
    if protection_buffer(size).is_null() {
        return false;
    }
    STATE.with_borrow_mut(|s| {
        s.input.clear();
        for part in parts {
            s.input.extend_from_slice(part);
        }
    });
    true
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn clear() {
    STATE.with_borrow_mut(|s| *s = Protection::default());
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn three_pixel_gutters_keep_islands_separate() {
        let mut mask = vec![0; 16 * 8];
        let mut pixels = vec![0; mask.len() * 4];
        for (src, color) in [(0, [1, 2, 3, 0]), (5, [4, 5, 6, 7])] {
            mask[src] = 1;
            pixels[src * 4..src * 4 + 4].copy_from_slice(&color);
        }
        pad_edges(&mask, [16, 8], &mut pixels);
        let pixel = |x: usize, y: usize| &pixels[(y * 16 + x) * 4..(y * 16 + x) * 4 + 4];
        for (x, y) in [(0, 0), (2, 0), (0, 3), (2, 2), (13, 0), (0, 5)] {
            assert_eq!(pixel(x, y), [1, 2, 3, 0]);
        }
        for x in [3, 4, 5, 8] {
            assert_eq!(pixel(x, 0), [4, 5, 6, 7]);
        }
        for (x, y) in [(0, 4), (1, 3), (9, 0), (12, 0)] {
            assert_eq!(pixel(x, y), [0; 4]);
        }
    }
    #[test]
    fn shared_pixels_repeat_and_winding() {
        let mut m = vec![0; 16];
        let mut budget = 200;
        let mut t = [[-1., 0.], [1., 0.], [-1., 2.]];
        triangle(&mut m, [4, 4], &mut budget, t, 1).unwrap();
        t.reverse();
        triangle(&mut m, [4, 4], &mut budget, t, 2).unwrap();
        assert_eq!(&m[..8], &[3, 0, 0, 3, 0, 0, 0, 3]);
        assert!(triangle(&mut m, [4, 4], &mut 0, t, 1).is_none());
    }
    #[test]
    fn invalid_indices_or_uvs_fail_closed() {
        let mut s = Protection {
            size: [32, 32],
            input: vec![0; 20],
            ..Default::default()
        };
        s.input[8] = 1;
        assert!(s.mesh(8, true).is_none());
        s.input[8] = 0;
        s.input[..4].copy_from_slice(&f32::NAN.to_le_bytes());
        assert!(s.mesh(8, true).is_none());
    }
}
