//! Inspect actual layer coverage, including native projection clipping and masks.
//! The sampled frame resolution and the intended output size are independent.
#[path = "../../texel_density.rs"]
mod texel_density;
use texel_density::{minimum, stretch};

type Face = [u32; 16];
// Bits 0..2 belong to the opposite triangle edges. Preserve a separate
// marker for a covered collision texel through the crease matching pass.
const SHARED_HIT: u8 = 8;

fn measure(face: &Face, size: [usize; 2], axis: [f64; 3], source: f64) -> [f32; 2] {
    let at = |i: usize| f32::from_bits(face[i]) as f64;
    let xyz = [1, 6, 11].map(|i| [at(i), at(i + 1), at(i + 2)]);
    let uv = [4, 9, 14].map(|i| [at(i) * size[0] as f64, at(i + 1) * size[1] as f64]);
    let Some(metric) = stretch(xyz, uv) else {
        return [0., 0.];
    };
    let mut density = minimum(metric);
    let mut ratio = metric.0;
    if source > 0. {
        // In an orthographic projection the weak axis is shortened by cos(theta).
        // Both the source and the receiving UV must resolve the requested line.
        let [a, b, c] = xyz;
        let [x, y, z] = [0, 1, 2].map(|i| b[i] - a[i]);
        let [u, v, w] = [0, 1, 2].map(|i| c[i] - a[i]);
        let normal = [y * w - z * v, z * u - x * w, x * v - y * u];
        let dot: f64 = normal.iter().zip(axis).map(|(a, b)| a * b).sum();
        let cos = (dot.abs() / metric.1).min(1.);
        density = density.min(source * cos);
        ratio = ratio.max(1. / cos.max(1e-6));
    }
    [density as f32, ratio as f32]
}

// Count samples in this triangle, not its bounding box or just its centroid.
// Shared edges may contribute to both incident faces; these are per-face counts.
fn samples(face: &Face, map: &[u8], side: usize, budget: &mut usize) -> Option<([f32; 2], u8)> {
    let at = |i: usize| f32::from_bits(face[i]) as f64 * side as f64;
    let [[x, y], [u, v], [s, t]] = [4, 9, 14].map(|i| [at(i), at(i + 1)]);
    let (a, b, c, d) = (u - x, v - y, s - x, t - y);
    let det = a * d - b * c;
    if det == 0. {
        return Some(([0., 0.], 0));
    }
    let bounds = |a: f64, b: f64, c: f64| {
        let start = ((a.min(b).min(c) - 0.5).ceil() as usize).min(side);
        let end = ((a.max(b).max(c) + 0.5).floor() as usize).min(side);
        start..end
    };
    let cols = bounds(x, u, s);
    let rows = bounds(y, v, t);
    *budget = budget.checked_sub(cols.len() * rows.len())?;
    let mut total = 0;
    let mut hit = 0;
    // Barycentric distance to each opposite edge, two texels in this frame.
    let near = [(u - s).hypot(v - t), c.hypot(d), a.hypot(b)].map(|len| 2. * len / det.abs());
    let mut edges = 0;
    for j in rows {
        let dy = j as f64 + 0.5 - y;
        for i in cols.clone() {
            let dx = i as f64 + 0.5 - x;
            let r = (dx * d - dy * c) / det;
            let q = (dy * a - dx * b) / det;
            if r >= 0. && q >= 0. && r + q <= 1. {
                total += 1;
                let sample = map[j * side + i];
                if sample == 1 || sample == 3 {
                    hit += 1;
                    if sample == 3 {
                        edges |= SHARED_HIT;
                    }
                    edges |= u8::from(1. - r - q <= near[0])
                        | (u8::from(r <= near[1]) << 1)
                        | (u8::from(q <= near[2]) << 2);
                }
            }
        }
    }
    Some(([hit as f32, total as f32], edges))
}

// Only mark steep inward folds touched on both UV charts. Never promote a
// crease into a whole-component exclusion. Ignore open and ambiguous edges.
fn creases(faces: &[Face], flags: &mut [u8]) {
    let vertex = |face: &Face, i: usize| {
        let k = 1 + i % 3 * 5;
        [face[k], face[k + 1], face[k + 2]].map(|v| if v == (-0f32).to_bits() { 0 } else { v })
    };
    let mut edges = Vec::new();
    for (i, (face, mask)) in faces.iter().zip(flags.iter_mut()).enumerate() {
        for k in 0..3 {
            if *mask & (1 << k) == 0 {
                continue;
            }
            let a = vertex(face, k + 1);
            let b = vertex(face, k + 2);
            edges.push(((face[0], a.min(b), a.max(b)), (3 * i + k) as u32));
        }
        *mask &= SHARED_HIT;
    }
    edges.sort_unstable();
    let delta = |a: [u32; 3], b: [u32; 3]| {
        [0, 1, 2].map(|j| f32::from_bits(a[j]) as f64 - f32::from_bits(b[j]) as f64)
    };
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let normal =
        |[x, y, z]: [f64; 3], [u, v, w]: [f64; 3]| [y * w - z * v, z * u - x * w, x * v - y * u];
    for group in edges.chunk_by(|a, b| a.0 == b.0) {
        let [(_, i), (_, j)] = group else { continue };
        let (i, j) = (*i as usize, *j as usize);
        let (left, right) = (&faces[i / 3], &faces[j / 3]);
        let (a, b) = (vertex(left, i + 1), vertex(left, i + 2));
        if a != vertex(right, j + 2) {
            continue;
        }
        let edge = delta(b, a);
        let c = delta(vertex(left, i), a);
        let d = delta(vertex(right, j), a);
        let (n, m) = (normal(edge, c), normal(d, edge));
        let scale = (dot(n, n) * dot(m, m)).sqrt();
        if scale > 0. && dot(n, d) > 0. && dot(n, m) < 0.70710679 * scale {
            flags[i / 3] |= 1 << (i % 3);
            flags[j / 3] |= 1 << (j % 3);
        }
    }
}

/// # Safety
/// Disjoint buffers allocated by the host for n component faces, side² mask
/// bytes, n four-float results and n crease bytes. Input is in viewport world coordinates.
#[no_mangle]
pub unsafe extern "C" fn material_preflight(
    ptr: *const Face,
    n: usize,
    mask: *const u8,
    side: usize,
    output: *mut [f32; 4],
    crease: *mut u8,
    w: usize,
    h: usize,
    x: f64,
    y: f64,
    z: f64,
    source: f64,
) -> bool {
    if n == 0
        || n > 2_000_000
        || !crate::material_resolution::PREVIEW_SIDES.contains(&side)
        || !(1..=8192).contains(&w)
        || !(1..=8192).contains(&h)
        || ![x, y, z, source].iter().all(|v| v.is_finite())
        || source < 0.
    {
        return false;
    }
    let faces = unsafe { std::slice::from_raw_parts(ptr, n) };
    let map = unsafe { std::slice::from_raw_parts(mask, side * side) };
    let out = unsafe { std::slice::from_raw_parts_mut(output, n) };
    let flags = unsafe { std::slice::from_raw_parts_mut(crease, n) };
    let mut budget = 512_000_000usize;
    for ((face, result), flag) in faces.iter().zip(out).zip(flags.iter_mut()) {
        if !face[1..].iter().all(|&v| f32::from_bits(v).is_finite()) {
            return false;
        }
        let Some(([hit, total], edges)) = samples(face, map, side, &mut budget) else {
            return false;
        };
        let [density, ratio] = measure(face, [w, h], [x, y, z], source);
        *result = [density, ratio, hit, total];
        *flag = edges;
    }
    creases(faces, flags);
    true
}
