//! Orthographic decal visibility at the original UV sample positions.

use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f32; 3];
type Triangle = [Point; 3];

struct Occluder {
    origin: [f32; 2],
    weight_a: [f32; 2],
    weight_b: [f32; 2],
    denominator: f32,
    depths: [f32; 3],
}

impl Occluder {
    fn new([a, b, c]: Triangle) -> Option<Self> {
        let weight_a = [b[1] - c[1], c[0] - b[0]];
        let weight_b = [c[1] - a[1], a[0] - c[0]];
        let denominator = weight_a[0] * (a[0] - c[0]) + weight_a[1] * (a[1] - c[1]);
        (denominator.abs() > 1e-12).then_some(Self {
            origin: [c[0], c[1]], weight_a, weight_b, denominator, depths: [a[2], b[2], c[2]],
        })
    }

    fn blocks(&self, [x, y, z]: Point) -> bool {
        let [dx, dy] = [x - self.origin[0], y - self.origin[1]];
        // Dividing each numerator preserves rounding at triangle edges.
        let a = (self.weight_a[0] * dx + self.weight_a[1] * dy) / self.denominator;
        let b = (self.weight_b[0] * dx + self.weight_b[1] * dy) / self.denominator;
        let c = 1.0 - a - b;
        if a >= -1e-6 && b >= -1e-6 && c >= -1e-6 {
            let [za, zb, zc] = self.depths;
            a * za + b * zb + c * zc > z + 0.0002
        } else {
            false
        }
    }
}

fn bin(value: f32, bins: usize) -> isize {
    let scaled = (value + 0.5) * bins as f32;
    // Match the cast used by the NumPy projector for indices outside the integer range.
    if scaled >= isize::MAX as f32 || scaled.is_nan() {
        isize::MIN
    } else {
        scaled.floor() as isize
    }
}

fn block_samples(triangles: &[Triangle], points: &[Point], visible: &mut [MaybeUninit<u8>]) {
    let bins = if points.len() > 500_000 { 64 } else { 32 };
    let last = bins as isize - 1;
    let mut cells = vec![Vec::new(); bins * bins];
    let mut faces = Vec::new();
    for &triangle in triangles {
        let Some(face) = Occluder::new(triangle) else { continue };
        let bounds = |axis| {
            let [a, b, c]: [f32; 3] = triangle.map(|point| point[axis]);
            let low = bin(a.min(b).min(c), bins).max(0);
            let high = bin(a.max(b).max(c), bins).min(last);
            low..=high
        };
        let cols = bounds(0);
        for row in bounds(1) {
            for col in cols.clone() {
                cells[row as usize * bins + col as usize].push(faces.len());
            }
        }
        faces.push(face);
    }

    for (&point, flag) in points.iter().zip(visible) {
        let [col, row] = [point[0], point[1]].map(|value| bin(value, bins).clamp(0, last) as usize);
        let blocked = cells[row * bins + col].iter().any(|&face| faces[face].blocks(point));
        flag.write(u8::from(!blocked));
    }
}

/// Evaluate occlusion in projector space for a batch of UV samples.
///
/// # Safety
/// Both input arrays are aligned and initialized for their declared lengths.
/// Visible is a disjoint writable buffer of point_count bytes.
#[no_mangle]
pub unsafe extern "C" fn arachne_projector_visibility_v1(
    triangles: *const Triangle, triangle_count: usize, points: *const Point, point_count: usize,
    visible: *mut MaybeUninit<u8>,
) {
    if point_count == 0 {
        return;
    }
    let (triangles, points, visible) = unsafe {
        (from_raw_parts(triangles, triangle_count), from_raw_parts(points, point_count),
         from_raw_parts_mut(visible, point_count))
    };
    block_samples(triangles, points, visible);
}
