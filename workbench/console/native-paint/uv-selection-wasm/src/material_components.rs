//! Material-local connected surfaces. A render seam splits vertex indices but
//! keeps its geometric edge. A single coincident corner is not a connection.
use super::model_connectivity::{join, root};
use std::collections::HashMap;

// Object id, then three XYZ/UV corners. The first word becomes a component
// label, and on rasterization is supplied by the caller as a selection bit.
type Face = [u32; 16];

fn components(faces: &mut [Face]) -> Option<()> {
    let mut parents = vec![-1; faces.len()];
    let mut owners = HashMap::new();
    for (i, f) in faces.iter().enumerate() {
        if !f[1..].iter().all(|&n| f32::from_bits(n).is_finite()) {
            return None;
        }
        let vertices = [1, 6, 11].map(|k| {
            [f[k], f[k + 1], f[k + 2]].map(|v| if v == (-0.0_f32).to_bits() { 0 } else { v })
        });
        for j in 0..3 {
            let a = vertices[j];
            let b = vertices[(j + 1) % 3];
            if a == b {
                continue;
            }
            let key = (f[0], a.min(b), a.max(b));
            let first = *owners.entry(key).or_insert(i);
            if first != i {
                join(&mut parents, first, i);
            }
        }
    }
    for (i, f) in faces.iter_mut().enumerate() {
        f[0] = root(&mut parents, i) as u32;
    }
    Some(())
}

const SELECTED: u8 = 1;
const OTHER: u8 = 2;
const FRINGE: u8 = 4;
fn raster(
    faces: &[Face],
    out: &mut [u8],
    w: usize,
    h: usize,
    exclude: bool,
    pad: usize,
) -> Option<[u32; 2]> {
    out.fill(0);
    // Bound pathological stacks of large, coincident triangles.
    let mut budget = 512_000_000usize;
    for f in faces {
        let uv = [4, 9, 14].map(|k| [f32::from_bits(f[k]) as f64, f32::from_bits(f[k + 1]) as f64]);
        if !uv.iter().flatten().all(|v| (0.0..=1.0).contains(v)) {
            return None;
        }
        let p = uv.map(|[u, v]| [u * w as f64, v * h as f64]);
        let [[x, y], [u, v], [s, t]] = p;
        let (a, b, c, d) = (u - x, v - y, s - x, t - y);
        let det = a * d - b * c;
        if det == 0. {
            continue;
        }
        let flag = if f[0] == 1 { SELECTED } else { OTHER };
        let left = x.min(u).min(s) as usize;
        let top = y.min(v).min(t) as usize;
        let right = x.max(u).max(s).ceil() as usize;
        let bottom = y.max(v).max(t).ceil() as usize;
        budget = budget.checked_sub((right - left) * (bottom - top))?;
        let mut hit = false;
        for j in top..bottom {
            let dy = j as f64 + 0.5 - y;
            for i in left..right {
                let dx = i as f64 + 0.5 - x;
                let r = (dx * d - dy * c) / det;
                let q = (dy * a - dx * b) / det;
                if r >= 0. && q >= 0. && r + q <= 1. {
                    hit = true;
                    out[j * w + i] |= flag;
                }
            }
        }
        // Thin bevels may miss every pixel center. Edges may seed empty space
        // only, never overwrite an adjacent UV island's interior.
        if flag == SELECTED && !hit {
            for i in 0..3 {
                let [x, y] = p[i];
                let [u, v] = p[(i + 1) % 3];
                let count = (((u - x).abs().max((v - y).abs()) * 2.).ceil() as usize).max(1);
                budget = budget.checked_sub(count)?;
                for j in 0..=count {
                    let r = j as f64 / count as f64;
                    let a = ((x + (u - x) * r) as usize).min(w - 1);
                    let b = ((y + (v - y) * r) as usize).min(h - 1);
                    out[b * w + a] |= FRINGE;
                }
            }
        }
    }
    let (mut covered, mut shared) = (0, 0);
    for v in out.iter_mut() {
        let owner = *v & (SELECTED | OTHER);
        if owner == 3 {
            shared += 1;
        }
        let keep = owner == SELECTED || (exclude && owner == 3);
        if keep {
            covered += 1;
        }
        *v = if keep || *v == FRINGE {
            1
        } else if owner != 0 {
            255
        } else {
            0
        };
    }
    for depth in 1..=pad as u8 {
        for i in 0..out.len() {
            if out[i] != depth {
                continue;
            }
            let (x, y) = (i % w, i / w);
            for j in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for a in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    let v = &mut out[j * w + a];
                    if *v == 0 {
                        *v = depth + 1;
                    }
                }
            }
        }
    }
    for v in out {
        *v = if (*v > 0 && *v < 255) != exclude {
            255
        } else {
            0
        };
    }
    Some([covered, shared])
}

#[no_mangle]
pub unsafe extern "C" fn material_components(ptr: *mut Face, n: usize) -> bool {
    if n == 0 || n > 2_000_000 {
        return false;
    }
    components(unsafe { std::slice::from_raw_parts_mut(ptr, n) }).is_some()
}

#[no_mangle]
pub unsafe extern "C" fn component_mask(
    ptr: *const Face,
    n: usize,
    buffer: *mut u8,
    w: usize,
    h: usize,
    exclude: bool,
    pad: usize,
) -> bool {
    if n == 0 || n > 2_000_000 || !(1..=4096).contains(&w) || !(1..=4096).contains(&h) || pad > 8 {
        return false;
    }
    let faces = unsafe { std::slice::from_raw_parts(ptr, n) };
    let pixels = unsafe { std::slice::from_raw_parts_mut(buffer, w * h) };
    let Some(stats) = raster(faces, pixels, w, h, exclude, pad) else {
        return false;
    };
    unsafe {
        buffer.add(w * h).cast::<[u32; 2]>().write_unaligned(stats);
    }
    true
}
