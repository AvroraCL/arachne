//! Camera projection and hit masks for modeling viewport box selection.

use core::slice::{from_raw_parts, from_raw_parts_mut};
use crate::{mesh_attribute::MeshSpan, mesh_position::visit_mesh_positions};

type Point = [f32; 2];
type Rect = [f64; 4];
const OBJECT: u32 = 0;
const VERTEX: u32 = 1;
const EDGE: u32 = 2;
const FACE: u32 = 3;

fn contains(x: f64, y: f64, [left, bottom, right, top]: Rect) -> bool {
    x >= left && x <= right && y >= bottom && y <= top
}

fn inside([x, y]: Point, rect: Rect) -> bool {
    contains(f64::from(x), f64::from(y), rect)
}

fn edge([ax, ay]: Point, [bx, by]: Point, [left, bottom, right, top]: Rect) -> bool {
    if [ax, ay, bx, by].iter().any(|value| value.is_nan()) {
        return false;
    }
    let [ax, ay, bx, by] = [ax, ay, bx, by].map(f64::from);
    if ax.max(bx) < left || ax.min(bx) > right || ay.max(by) < bottom || ay.min(by) > top {
        return false;
    }
    let (dx, dy) = (bx - ax, by - ay);
    let [x0, x1, y0, y1] = [-dy * (left - ax), -dy * (right - ax), dx * (bottom - ay), dx * (top - ay)];
    if [x0, x1, y0, y1].iter().any(|value| value.is_nan()) {
        return false;
    }
    x0.min(x1) + y0.min(y1) <= 0.0 && x0.max(x1) + y0.max(y1) >= 0.0
}

fn triangle_hits_box([a, b, c]: [Point; 3], rect: Rect) -> bool {
    if edge(a, b, rect) || edge(b, c, rect) || edge(c, a, rect) {
        return true;
    }
    let [[ax, ay], [bx, by], [cx, cy]] = [a, b, c].map(|point| point.map(f64::from));
    if !(ax + ay + bx + by + cx + cy).is_finite() {
        return false;
    }
    let area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if area.abs() < 1e-12 {
        return false;
    }
    let [left, bottom, right, top] = rect;
    let (x, y) = ((left + right) / 2.0, (bottom + top) / 2.0);
    let signs = [
        (bx - ax) * (y - ay) - (by - ay) * (x - ax),
        (cx - bx) * (y - by) - (cy - by) * (x - bx),
        (ax - cx) * (y - cy) - (ay - cy) * (x - cx),
    ];
    if area > 0.0 { signs.iter().all(|&value| value >= 0.0) }
    else { signs.iter().all(|&value| value <= 0.0) }
}

fn center(points: impl IntoIterator<Item = Point>, count: usize, rect: Rect) -> bool {
    let (mut x, mut y) = (0.0, 0.0);
    for [px, py] in points {
        x += f64::from(px);
        y += f64::from(py);
    }
    contains(x / count as f64, y / count as f64, rect)
}

/// Project every point once. Produce a mask in editor order for vertex, edge
/// or face selection, or one flag for the entire mesh. Authored polygons use
/// a prefix table into the vertex stream, while authored edges are pairs.
///
/// # Safety
/// All arrays are aligned, disjoint and sized for their declared counts.
/// Positions points to the typed span when supplied, or count packed f64 XYZ
/// positions otherwise. The typed span covers count sequential vertices.
/// The caller supplies one projected pair per position and one result byte
/// per candidate (one per mesh for object selection).
#[no_mangle]
pub unsafe extern "C" fn query_model_marquee(
    positions: *const u8,
    count: usize,
    span: Option<&MeshSpan>,
    matrix: &[f64; 16],
    rect: &Rect,
    operation: u32,
    indexed: bool,
    authored: bool,
    elements: *const u32,
    element_count: usize,
    offsets: *const u32,
    offset_count: usize,
    projected: *mut Point,
    hits: *mut u8,
    hit_count: usize,
) {
    let (elements, offsets, projected, hits) = unsafe {
        (
            from_raw_parts(elements, element_count),
            from_raw_parts(offsets, offset_count),
            from_raw_parts_mut(projected, count),
            from_raw_parts_mut(hits, hit_count),
        )
    };
    let bounds = *rect;
    let mut project = |index: usize, [x, y, z]: [f64; 3]| {
        let row = |axis| matrix[axis] * x + matrix[axis + 4] * y + matrix[axis + 8] * z + matrix[axis + 12];
        let w = row(3);
        let depth = row(2);
        projected[index] = if w <= 0.0 || depth < -w || depth > w {
            [f32::NAN; 2]
        } else {
            [(row(0) / w) as f32, (row(1) / w) as f32]
        };
    };
    if let Some(span) = span {
        unsafe { visit_mesh_positions(positions, span, None, count, project) };
    } else {
        let positions = unsafe { from_raw_parts(positions.cast::<[f64; 3]>(), count) };
        for (index, &point) in positions.iter().enumerate() {
            project(index, point);
        }
    }
    let point = |id| projected.get(id as usize).copied().unwrap_or([f32::NAN; 2]);
    let triangle_count = if indexed { element_count / 3 } else { count / 3 };
    let triangle = |row| {
        let start = row as u32 * 3;
        let ids = [start, start + 1, start + 2];
        if indexed { ids.map(|id| point(elements[id as usize])) } else { ids.map(point) }
    };
    hits.fill(0);
    match operation {
        OBJECT => {
            hits[0] = u8::from(projected.iter().any(|&point| inside(point, bounds)) ||
                (0..triangle_count).any(|row| triangle_hits_box(triangle(row), bounds)));
        }
        VERTEX => {
            for (flag, &point) in hits.iter_mut().zip(projected.iter()) {
                *flag = u8::from(inside(point, bounds));
            }
        }
        EDGE if authored => {
            for (flag, pair) in hits.iter_mut().zip(elements.chunks_exact(2)) {
                *flag = u8::from(edge(point(pair[0]), point(pair[1]), bounds));
            }
        }
        EDGE => {
            for (row, flags) in hits.chunks_exact_mut(3).enumerate() {
                let [a, b, c] = triangle(row);
                flags.copy_from_slice(&[edge(a, b, bounds) as u8, edge(b, c, bounds) as u8, edge(c, a, bounds) as u8]);
            }
        }
        FACE if authored => {
            for (flag, span) in hits.iter_mut().zip(offsets.windows(2)) {
                let ids = &elements[span[0] as usize..span[1] as usize];
                *flag = u8::from(center(ids.iter().copied().map(point), ids.len(), bounds));
            }
        }
        FACE => {
            for (row, flag) in hits.iter_mut().enumerate() {
                *flag = u8::from(center(triangle(row), 3, bounds));
            }
        }
        _ => {}
    }
}
