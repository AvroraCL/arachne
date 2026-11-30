//! Picking on the registered triangles used by strokes and region masks.

use crate::registration_cache::FaceIndices;
use std::ffi::c_void;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f32; 3];
type Triangle = [Point; 3];

pub(crate) fn difference(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub(crate) fn cross(a: Point, b: Point) -> Point {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

pub(crate) fn dot(a: Point, b: Point) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub(crate) fn normalized(normal: Point) -> Option<Point> {
    let magnitude = dot(normal, normal).sqrt();
    (magnitude > 0.0).then(|| normal.map(|coordinate| coordinate / magnitude))
}

fn distance_to_face([a, b, c]: Triangle, point: Point, tolerance: f32) -> Option<f32> {
    let x = difference(b, a);
    let y = difference(c, a);
    let normal = cross(x, y);
    let squared = dot(normal, normal);
    if !(squared > 1e-20) {
        return None;
    }
    let offset = difference(point, a);
    let u = dot(cross(offset, y), normal) / squared;
    let v = dot(cross(x, offset), normal) / squared;
    if !(u >= -0.01 && v >= -0.01 && u + v <= 1.01) {
        return None;
    }
    let distance = dot(offset, normal).abs() / squared.sqrt();
    (distance < tolerance).then_some(distance)
}

fn best_face(
    triangles: &[Triangle], candidates: impl Iterator<Item = (usize, f32)>,
    point: Point, tolerance: f32,
) -> Option<usize> {
    let mut hit = None;
    let mut best = f32::INFINITY;
    for (id, facing) in candidates {
        if !(facing > 0.6) {
            continue;
        }
        let Some(&face) = triangles.get(id) else { continue };
        if let Some(distance) = distance_to_face(face, point, tolerance) {
            let score = distance + (1.0 - facing) * 0.0005;
            // Equal scores keep the first registered triangle.
            if score < best {
                best = score;
                hit = Some(id);
            }
        }
    }
    hit
}

pub(crate) fn pick_registered_face(
    triangles: &[Triangle], normals: &[Point], point: Point, normal: Point,
) -> Option<usize> {
    const TOLERANCE: f32 = 0.0005;
    let normal = normalized(normal)?;
    let candidates = triangles.iter().zip(normals).enumerate().filter_map(|(id, (triangle, &face_normal))| {
        (0..3).all(|axis| {
            let [a, b, c] = triangle.map(|vertex| vertex[axis]);
            a.min(b).min(c) <= point[axis] + TOLERANCE &&
                a.max(b).max(c) >= point[axis] - TOLERANCE
        }).then(|| (id, dot(face_normal, normal)))
    });
    best_face(triangles, candidates, point, TOLERANCE)
}

fn triangle_bounds(triangle: &Triangle) -> [Point; 2] {
    let [a, b, c] = triangle;
    [
        std::array::from_fn(|i| a[i].min(b[i]).min(c[i])),
        std::array::from_fn(|i| a[i].max(b[i]).max(c[i])),
    ]
}

struct FaceBins {
    axes: [usize; 2],
    origin: Point,
    scale: [f32; 2],
    side: usize,
    cells: Vec<Vec<usize>>,
}

impl FaceBins {
    fn cell(&self, point: Point) -> [usize; 2] {
        std::array::from_fn(|i| {
            let axis = self.axes[i];
            (((point[axis] - self.origin[axis]) * self.scale[i]) as usize).min(self.side - 1)
        })
    }

    fn new(bounds: &[[Point; 2]]) -> Option<Self> {
        if bounds.len() < 1024 { return None; }
        let mut origin = [f32::INFINITY; 3];
        let mut end = [f32::NEG_INFINITY; 3];
        for [low, high] in bounds {
            for i in 0..3 {
                origin[i] = origin[i].min(low[i]);
                end[i] = end[i].max(high[i]);
            }
        }
        let span = difference(end, origin);
        let mut axes = [0, 1, 2];
        axes.sort_by(|&a, &b| span[a].total_cmp(&span[b]));
        let axes = [axes[1], axes[2]];
        for side in [64, 32, 16, 8] {
            let scale = axes.map(|axis| side as f32 / span[axis].max(1e-8));
            let mut grid = Self { axes, origin, scale, side, cells: Vec::new() };
            let windows: Vec<_> = bounds.iter().map(|b| b.map(|point| grid.cell(point))).collect();
            let entries: usize = windows.iter().map(|&[[x0,y0],[x1,y1]]| (x1-x0+1)*(y1-y0+1)).sum();
            if entries > 8 * bounds.len() { continue; }
            grid.cells.resize_with(side * side, Vec::new);
            for (face, [[x0,y0],[x1,y1]]) in windows.into_iter().enumerate() {
                for y in y0..=y1 {
                    for x in x0..=x1 { grid.cells[y*side+x].push(face); }
                }
            }
            return Some(grid);
        }
        None
    }
}

pub(crate) struct RegisteredFacePicker {
    bounds: Vec<[Point; 2]>,
    bins: Option<FaceBins>,
}

impl RegisteredFacePicker {
    pub(crate) fn new(triangles: &[Triangle]) -> Self {
        let bounds: Vec<_> = triangles.iter().map(triangle_bounds).collect();
        let bins = FaceBins::new(&bounds);
        Self { bounds, bins }
    }

    pub(crate) fn pick(
        &self, triangles: &[Triangle], normals: &[Point], point: Point, normal: Point, tolerance: f32,
        scratch: &mut Vec<usize>,
    ) -> Option<usize> {
        let low = point.map(|c| c - tolerance);
        let high = point.map(|c| c + tolerance);
        let select = |id: usize| {
            let [a,b] = self.bounds[id];
            (0..3).all(|axis| a[axis] <= high[axis] && b[axis] >= low[axis]).then(|| (id, dot(normals[id], normal)))
        };
        if let Some(grid) = &self.bins {
            let [x0,y0] = grid.cell(low);
            let [x1,y1] = grid.cell(high);
            let faces = if x0 == x1 && y0 == y1 {
                &grid.cells[y0 * grid.side + x0]
            } else {
                scratch.clear();
                for y in y0..=y1 {
                    for x in x0..=x1 { scratch.extend_from_slice(&grid.cells[y * grid.side + x]); }
                }
                // Triangle order is the tie-breaker at coincident faces.
                scratch.sort_unstable();
                scratch.dedup();
                scratch
            };
            best_face(triangles, faces.iter().copied().filter_map(select), point, tolerance)
        } else {
            best_face(triangles, (0..self.bounds.len()).filter_map(select), point, tolerance)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brush_face_bins_keep_coincident_faces_in_registered_order() {
        let mut triangles = Vec::new();
        for y in 0..40 {
            for x in 0..40 {
                let (x, y) = (x as f32, y as f32);
                triangles.push([[x, y, 0.0], [x + 1.0, y, 0.0], [x, y + 1.0, 0.0]]);
            }
        }
        let face = 14 * 40 + 8;
        triangles.push(triangles[face]);
        let normals = vec![[0.0, 0.0, 1.0]; triangles.len()];
        let picker = RegisteredFacePicker::new(&triangles);
        let grid = picker.bins.as_ref().expect("large surface is indexed");
        let mut scratch = Vec::new();
        let tolerance = 0.008;
        let point = [8.123, 14.32, 0.003];
        assert_ne!(grid.cell([point[0] - tolerance, point[1], 0.0]),
                   grid.cell([point[0] + tolerance, point[1], 0.0]));
        assert_eq!(picker.pick(&triangles, &normals, point, normals[0], tolerance, &mut scratch), Some(face));
        assert_eq!(picker.pick(&triangles, &normals, point, normals[0], 0.0005, &mut scratch), None);
    }
}

/// Pick the best candidate in incoming atlas face order.
///
/// # Safety
/// Triangles has triangle_count aligned triples of points. IDs has count
/// aligned signed integers of the indicated width, facing has count samples,
/// and point has three f32 coordinates. Returns -1 for an empty hit.
#[no_mangle]
pub unsafe extern "C" fn arachne_pick_paint_face_v1(
    triangles: *const Triangle, triangle_count: usize, ids: *const c_void, count: usize,
    wide: bool, facing: *const f32, point: &Point, tolerance: f32,
) -> i64 {
    let (triangles, facing) = unsafe { (from_raw_parts(triangles, triangle_count), from_raw_parts(facing, count)) };
    macro_rules! pick {
        ($id:ty) => {{
            let ids = unsafe { from_raw_parts(ids.cast::<$id>(), count) };
            let candidates = ids.iter().zip(facing).map(|(&id, &facing)| (id as usize, facing));
            best_face(triangles, candidates, *point, tolerance).map_or(-1, |id| id as i64)
        }};
    }
    if wide { pick!(i64) } else { pick!(i32) }
}

fn root(parents: &mut [i32], mut face: usize) -> usize {
    while parents[face] as usize != face {
        let grandparent = parents[parents[face] as usize];
        parents[face] = grandparent;
        face = grandparent as usize;
    }
    face
}

/// Label connected faces in paint topology, optionally breaking at UV seams.
///
/// # Safety
/// Edges has count pairs. Seams is null or contains count flags, and parents
/// has face_count writable initialized slots. Face count fits in an i32.
#[no_mangle]
pub unsafe extern "C" fn arachne_paint_face_components_v1(
    edges: *const [i32; 2], seams: *const u8, count: usize,
    parents: *mut i32, face_count: usize,
) -> bool {
    let (edges, parents) = unsafe { (from_raw_parts(edges, count), from_raw_parts_mut(parents, face_count)) };
    let seams = (!seams.is_null()).then(|| unsafe { from_raw_parts(seams, count) });
    face_components(edges, seams, parents)
}

pub(crate) fn face_components(edges: &[[i32; 2]], seams: Option<&[u8]>, parents: &mut [i32]) -> bool {
    let face_count = parents.len();
    for (face, parent) in parents.iter_mut().enumerate() {
        *parent = face as i32;
    }
    for (edge, &[a, b]) in edges.iter().enumerate() {
        if seams.is_some_and(|seams| seams[edge] != 0) {
            continue;
        }
        if a as usize >= face_count || b as usize >= face_count {
            return false;
        }
        let left = root(parents, a as usize);
        let right = root(parents, b as usize);
        parents[left] = right as i32;
    }
    for face in 0..face_count {
        parents[face] = root(parents, face) as i32;
    }
    true
}

#[repr(C)]
pub struct Region {
    face: usize,
    groups: *const i64,
    objects: *const i64,
    faces: usize,
    permitted: *const u8,
    opacity: f32,
    ink: f32,
}

pub(crate) struct RegionFill<'a> {
    pub(crate) face: usize,
    pub(crate) groups: Option<&'a [i64]>,
    pub(crate) objects: Option<&'a [i64]>,
    pub(crate) permitted: Option<&'a [u8]>,
    pub(crate) opacity: f32,
    pub(crate) ink: f32,
}

fn fill_region<O: Copy + Into<i64>, const GROUPED: bool, const OBJECT_BOUND: bool>(
    alpha: &mut [f32], value: &mut [f32], ids: &[i32], owners: &[O],
    groups: &[i64], objects: &[i64], region: &RegionFill<'_>,
) {
    let group = if GROUPED { groups[region.face] } else { 0 };
    let object = if OBJECT_BOUND { objects[region.face] } else { 0 };
    let remaining = 1.0 - region.opacity;
    let ink = region.ink * region.opacity;
    for &id in ids {
        let index = id as usize;
        let owner = owners[index].into() as usize;
        let selected = if GROUPED {
            groups.get(owner) == Some(&group) && (!OBJECT_BOUND || objects[owner] == object)
        } else {
            owner == region.face
        };
        if selected && region.permitted.is_none_or(|flags| flags[index] != 0) {
            value[index] = value[index] * remaining + ink;
            alpha[index] = alpha[index] * remaining + region.opacity;
        }
    }
}

impl RegionFill<'_> {
    fn apply<O: Copy + Into<i64>>(
        &self, alpha: &mut [f32], value: &mut [f32], ids: &[i32], owners: &[O],
    ) {
        match (self.groups, self.objects) {
            (Some(groups), Some(objects)) => fill_region::<O, true, true>(
                alpha, value, ids, owners, groups, objects, self),
            (Some(groups), None) => fill_region::<O, true, false>(
                alpha, value, ids, owners, groups, &[], self),
            (None, _) => fill_region::<O, false, false>(
                alpha, value, ids, owners, &[], &[], self),
        }
    }

    pub(crate) fn apply_registered(
        &self, alpha: &mut [f32], value: &mut [f32], ids: &[i32], owners: &FaceIndices,
    ) {
        match owners {
            FaceIndices::Narrow(owners) => self.apply(alpha, value, ids, owners),
            FaceIndices::Wide(owners) => self.apply(alpha, value, ids, owners),
        }
    }
}

/// Replay a uniform region fill in the authored order without materializing
/// UV IDs or per-pixel opacity for the fill.
///
/// # Safety
/// Alpha and value each have atlas_count disjoint slots. Owners has that
/// many aligned signed integers. IDs has count valid nonnegative indices
/// into the atlas. The optional permitted mask has atlas_count bytes.
/// When groups is non-null, it and any non-null objects have faces entries
/// and include the chosen face.
#[no_mangle]
pub unsafe extern "C" fn arachne_apply_paint_region_v1(
    alpha: *mut f32, value: *mut f32, atlas_count: usize, ids: *const i32, count: usize,
    owners: *const c_void, wide: bool, region: &Region,
) {
    let (alpha, value, ids) = unsafe {
        (from_raw_parts_mut(alpha, atlas_count), from_raw_parts_mut(value, atlas_count),
         from_raw_parts(ids, count))
    };
    let fill = RegionFill {
        face: region.face,
        groups: (!region.groups.is_null()).then(|| unsafe { from_raw_parts(region.groups, region.faces) }),
        objects: (!region.objects.is_null()).then(|| unsafe { from_raw_parts(region.objects, region.faces) }),
        permitted: (!region.permitted.is_null()).then(|| unsafe { from_raw_parts(region.permitted, atlas_count) }),
        opacity: region.opacity,
        ink: region.ink,
    };
    if wide {
        fill.apply(alpha, value, ids, unsafe { from_raw_parts(owners.cast::<i64>(), atlas_count) });
    } else {
        fill.apply(alpha, value, ids, unsafe { from_raw_parts(owners.cast::<i32>(), atlas_count) });
    }
}
