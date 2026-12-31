//! Model transform deltas and viewport guide clipping.

use super::model_bounds::expand;
use crate::{
    draft::round_for_drag,
    mesh_vectors::{difference, dot, Point},
    model_aliases::first_visit,
    model_matrix::{multiply, rotation, solve, Matrix, IDENTITY},
};
use std::{
    collections::{HashMap, HashSet},
    slice::{from_raw_parts, from_raw_parts_mut},
};

fn affine(rows: [Point; 3]) -> Matrix {
    let mut matrix = IDENTITY;
    for (dst, src) in matrix.iter_mut().zip(rows) {
        dst[..3].copy_from_slice(&src);
    }
    matrix
}

fn translation([x, y, z]: Point) -> Matrix {
    let mut matrix = IDENTITY;
    [matrix[0][3], matrix[1][3], matrix[2][3]] = [x, y, z];
    matrix
}

fn transpose(matrix: Matrix) -> Matrix {
    std::array::from_fn(|i| std::array::from_fn(|j| matrix[j][i]))
}

type ModelFrame = [Matrix; 2];

#[no_mangle]
pub extern "C" fn prepare_local_model_frames(frames: *mut ModelFrame, count: usize) {
    // The bridge provides count aligned pairs in column-major order.
    for [basis, world] in unsafe { from_raw_parts_mut(frames, count) } {
        *basis = solve(transpose(*basis), IDENTITY).unwrap_or([[0.0; 4]; 4]);
        *world = transpose(*world);
    }
}

#[no_mangle]
pub extern "C" fn apply_local_model_frames(
    output: *mut Matrix,
    frames: *const ModelFrame,
    delta: &Matrix,
    count: usize,
) {
    // Input frames and output matrices occupy disjoint spans of the bridge buffer.
    let frames = unsafe { from_raw_parts(frames, count) };
    let output = unsafe { from_raw_parts_mut(output, count) };
    let delta = transpose(*delta);
    for (local, [inverse, world]) in output.iter_mut().zip(frames) {
        *local = transpose(multiply(multiply(*inverse, delta), *world));
    }
}

fn about(pivot: Point, delta: Matrix) -> Matrix {
    multiply(
        multiply(translation(pivot), delta),
        translation(pivot.map(|v| -v)),
    )
}

#[no_mangle]
pub extern "C" fn numeric_model_delta(
    output: &mut Matrix,
    values: &Point,
    pivot: &Point,
    orientation: &[f64; 4],
    action: u32,
) -> bool {
    let limit = match action {
        0 => 1000.0,
        1 => 36000.0,
        2 => 100.0,
        _ => return false,
    };
    if values
        .iter()
        .any(|v| !v.is_finite() || v.abs() > limit || action == 2 && v.abs() < 0.01)
    {
        return false;
    }
    let local = match action {
        0 => translation(*values),
        1 => {
            let [(sx, cx), (sy, cy), (sz, cz)] = values.map(|v| (v.to_radians() / 2.0).sin_cos());
            affine(rotation([
                sx * cy * cz + cx * sy * sz,
                cx * sy * cz - sx * cy * sz,
                cx * cy * sz + sx * sy * cz,
                cx * cy * cz - sx * sy * sz,
            ]))
        }
        _ => {
            let [x, y, z] = *values;
            affine([[x, 0.0, 0.0], [0.0, y, 0.0], [0.0, 0.0, z]])
        }
    };
    let basis = affine(rotation(*orientation));
    let inverse = solve(basis, IDENTITY).unwrap_or([[0.0; 4]; 4]);
    *output = transpose(about(*pivot, multiply(multiply(basis, local), inverse)));
    true
}

pub(super) fn rotate_model_about_axis(
    output: &mut Matrix,
    pivot: &Point,
    axis: &Point,
    degrees: f64,
) {
    let (s, c) = degrees.to_radians().sin_cos();
    let [x, y, z] = *axis;
    let t = 1.0 - c;
    let (tx, ty) = (t * x, t * y);
    let local = affine([
        [tx * x + c, tx * y - s * z, tx * z + s * y],
        [tx * y + s * z, ty * y + c, ty * z - s * x],
        [tx * z - s * y, ty * z + s * x, t * z * z + c],
    ]);
    *output = transpose(about(*pivot, local));
}

/// # Safety
/// Points has count initialized positions. The accumulator is initialized to
/// zero before its first batch and remains disjoint from the point buffer.
#[no_mangle]
pub unsafe extern "C" fn accumulate_model_pivot(
    accumulator: &mut [f64; 10],
    points: *const Point,
    count: usize,
    bounds: bool,
) {
    for &point in unsafe { from_raw_parts(points, count) } {
        push_pivot(accumulator, point, bounds);
    }
    let center = pivot_center(accumulator, bounds);
    accumulator[7..].copy_from_slice(&center);
}

fn push_pivot(accumulator: &mut [f64], point: Point, bounds: bool) {
    if bounds && accumulator[0] == 0.0 {
        accumulator[1..4].copy_from_slice(&point);
        accumulator[4..7].copy_from_slice(&point);
    }
    for (axis, value) in point.into_iter().enumerate() {
        if bounds {
            accumulator[axis + 1] = accumulator[axis + 1].min(value);
            accumulator[axis + 4] = accumulator[axis + 4].max(value);
        } else {
            accumulator[axis + 1] += value;
        }
    }
    accumulator[0] += 1.0;
}

fn pivot_center(accumulator: &[f64], bounds: bool) -> Point {
    let count = accumulator[0];
    if count == 0.0 {
        return [0.0; 3];
    }
    std::array::from_fn(|axis| {
        if bounds {
            (accumulator[axis + 1] + accumulator[axis + 4]) * 0.5
        } else {
            accumulator[axis + 1] * (1.0 / count)
        }
    })
}

#[derive(Default)]
struct PivotRows {
    samples: usize,
    dense: Vec<u32>,
    sparse: HashSet<u32>,
}

impl PivotRows {
    fn scope(scopes: &mut HashMap<u32, Self>, id: u32, count: usize) -> &mut Self {
        let rows = scopes.entry(id).or_default();
        rows.samples = rows.samples.saturating_add(count);
        // A small material can precede a large primitive. Size the bitmap
        // from the streamed rows, never from the largest authored ID.
        let words = count.max(rows.samples.div_ceil(32));
        let dense = &mut rows.dense;
        if words > dense.len() {
            dense.resize(words.max(dense.len() * 2), 0);
            // An earlier sparse ID can now land inside the bitmap. Keep its
            // original representative even across UV and material splits.
            rows.sparse.retain(|&id| {
                if (id / 32) as usize >= dense.len() {
                    return true;
                }
                first_visit(dense, id);
                false
            });
        }
        rows
    }

    fn insert(&mut self, id: u32) -> bool {
        if (id / 32) as usize >= self.dense.len() {
            self.sparse.insert(id)
        } else {
            first_visit(&mut self.dense, id)
        }
    }
}

pub struct EditModelPivot {
    owners: HashMap<u32, PivotRows>,
    meshes: HashMap<u32, PivotRows>,
    values: [f64; 7],
    bounds: bool,
}

#[no_mangle]
pub extern "C" fn open_edit_model_pivot(bounds: bool) -> *mut EditModelPivot {
    Box::into_raw(Box::new(EditModelPivot {
        owners: HashMap::new(),
        meshes: HashMap::new(),
        values: [0.0; 7],
        bounds,
    }))
}

/// # Safety
/// Points contains count initialized positions. Optional indices contains
/// count mesh-local indices into the supplied identity window (at first).
/// Without indices, the identity arrays contain one row per sampled point.
/// Optional sources and welds each contain identity_count initialized rows.
#[no_mangle]
pub unsafe extern "C" fn append_edit_model_pivot(
    pivot: &mut EditModelPivot,
    world: &Matrix,
    points: *const Point,
    count: usize,
    indices: *const u32,
    first: u32,
    sources: *const i32,
    welds: *const u32,
    identity_count: usize,
    mesh: u32,
    owner: u32,
) -> bool {
    let points = unsafe { from_raw_parts(points, count) };
    let (indices, sources, welds) = unsafe {
        (
            (!indices.is_null()).then(|| from_raw_parts(indices, count)),
            (!sources.is_null()).then(|| from_raw_parts(sources, identity_count)),
            (!welds.is_null()).then(|| from_raw_parts(welds, identity_count)),
        )
    };
    let identity = |row: usize| indices.map_or(row, |indices| (indices[row] - first) as usize);
    let source = |row: usize| sources.map_or(-1, |sources| sources[row]);
    // Ask for welds before changing the accumulator, so the caller can
    // compute them lazily and resubmit this batch.
    if welds.is_none() && (0..count).any(|row| source(identity(row)) < 0) {
        return false;
    }
    let mut authored = sources.map(|_| PivotRows::scope(&mut pivot.owners, owner, count));
    let mut local = welds.map(|_| PivotRows::scope(&mut pivot.meshes, mesh, count));
    for (row, &point) in points.iter().enumerate() {
        let row = identity(row);
        let id = source(row);
        let first = if id >= 0 {
            authored.as_mut().unwrap().insert(id as u32)
        } else {
            local.as_mut().unwrap().insert(welds.unwrap()[row])
        };
        if first {
            push_pivot(
                &mut pivot.values,
                project_columns(point, world),
                pivot.bounds,
            );
        }
    }
    true
}

#[no_mangle]
pub extern "C" fn read_edit_model_pivot(pivot: &EditModelPivot, output: &mut Point) {
    *output = pivot_center(&pivot.values, pivot.bounds);
}

/// # Safety
/// Pivot was returned by open_edit_model_pivot and has not been freed.
#[no_mangle]
pub unsafe extern "C" fn close_edit_model_pivot(pivot: *mut EditModelPivot) {
    drop(unsafe { Box::from_raw(pivot) });
}

#[no_mangle]
pub extern "C" fn clip_model_constraint(
    output: &mut [Point; 2],
    projection: &Matrix,
    view: &Matrix,
    center: &Point,
    direction: &Point,
) -> bool {
    let clip = multiply(transpose(*projection), transpose(*view));
    let mut first = f64::NEG_INFINITY;
    let mut last = f64::INFINITY;
    // WebGL clip volume. Shrink the final interval away from the clip planes.
    for (axis, sign) in [
        (0, -1.0),
        (0, 1.0),
        (1, 1.0),
        (1, -1.0),
        (2, -1.0),
        (2, 1.0),
    ] {
        let [x, y, z, offset] = std::array::from_fn(|i| clip[3][i] + sign * clip[axis][i]);
        let normal = [x, y, z];
        let reciprocal = 1.0 / dot(normal, normal).sqrt();
        let distance = dot(normal.map(|n| n * reciprocal), *center) + offset * reciprocal;
        let rate = dot(normal.map(|n| n * reciprocal), *direction);
        if rate.abs() < 1e-12 {
            if distance < 0.0 {
                return false;
            }
            continue;
        }
        let t = -distance / rate;
        if rate > 0.0 {
            first = first.max(t);
        } else {
            last = last.min(t);
        }
    }
    if !first.is_finite() || !last.is_finite() || first > last {
        return false;
    }
    let inset = ((last - first) * 1e-5).min(1e-4);
    *output = [first + inset, last - inset]
        .map(|t| std::array::from_fn(|i| center[i] + direction[i] * t));
    true
}

type Screen = [f64; 2];

#[repr(C)]
#[derive(Clone, Copy)]
pub struct ModelView {
    // Camera matrices are stored in the browser's column order.
    projection: Matrix,
    inverse_projection: Matrix,
    world: Matrix,
    view: Matrix,
    viewport: [f64; 4],
    pub(super) center: Point,
    near: f64,
    far: f64,
}

fn transform_columns<const AFFINE: bool>([x, y, z]: Point, matrix: &Matrix) -> Point {
    let component = |i| matrix[0][i] * x + matrix[1][i] * y + matrix[2][i] * z + matrix[3][i];
    if AFFINE {
        return [component(0), component(1), component(2)];
    }
    let reciprocal = 1.0 / component(3);
    [
        component(0) * reciprocal,
        component(1) * reciprocal,
        component(2) * reciprocal,
    ]
}

pub(super) fn project_columns(point: Point, matrix: &Matrix) -> Point {
    transform_columns::<false>(point, matrix)
}

pub struct ModelVertexDrag {
    original: Vec<[f32; 3]>,
    preview: Vec<[f32; 3]>,
    selected: Option<Vec<usize>>,
}

// viewport_vertex_span bounds rows by twice the number of picks. A bitmap
// deduplicates rows in linear time and visits them in ascending buffer order.
// An empty mask denotes the whole span.
fn vertex_mask(rows: usize, first: u32, indices: &[u32]) -> Vec<u32> {
    let mut mask = vec![0; rows.div_ceil(32)];
    let mut remaining = rows;
    for &index in indices {
        if first_visit(&mut mask, index - first) {
            remaining -= 1;
        }
    }
    if remaining == 0 {
        Vec::new()
    } else {
        mask
    }
}

fn for_each_picked(mask: &[u32], mut visit: impl FnMut(usize)) {
    for (word, &bits) in mask.iter().enumerate() {
        let mut bits = bits;
        while bits != 0 {
            visit(32 * word + bits.trailing_zeros() as usize);
            bits &= bits - 1;
        }
    }
}

/// # Safety
/// The positions span contains rows writable XYZ triples. The disjoint
/// indices slice has count indices, all inside the span starting at first.
#[no_mangle]
pub unsafe extern "C" fn replay_model_vertex_transform(
    input: *mut [f32; 3],
    rows: usize,
    indices: *const u32,
    count: usize,
    first: u32,
    matrix: &Matrix,
) {
    let points = unsafe { from_raw_parts_mut(input, rows) };
    let mask = vertex_mask(rows, first, unsafe { from_raw_parts(indices, count) });
    let transform = |point: &mut [f32; 3]| {
        *point = project_columns(point.map(f64::from), matrix).map(|v| v as f32);
    };
    if mask.is_empty() {
        for point in points {
            transform(point);
        }
    } else {
        for_each_picked(&mask, |index| transform(&mut points[index]));
    }
}

/// # Safety
/// Input holds rows initialized XYZ values and count vertex indices. The
/// indices are relative to the full mesh and fall inside the supplied span.
#[no_mangle]
pub unsafe extern "C" fn open_model_vertex_drag(
    input: *const [f32; 3],
    rows: usize,
    indices: *const u32,
    count: usize,
    first: u32,
) -> Box<ModelVertexDrag> {
    let original = unsafe { from_raw_parts(input, rows) }.to_vec();
    let preview = original.clone();
    let mask = vertex_mask(rows, first, unsafe { from_raw_parts(indices, count) });
    // Decode sparse spans once. Every preview frame visits the same rows.
    let selected = (!mask.is_empty()).then(|| {
        let size = mask.iter().map(|bits| bits.count_ones() as usize).sum();
        let mut selected = Vec::with_capacity(size);
        for_each_picked(&mask, |index| selected.push(index));
        selected
    });
    Box::new(ModelVertexDrag {
        original,
        preview,
        selected,
    })
}

fn write_vertex_drag<const AFFINE: bool>(
    drag: &mut ModelVertexDrag,
    matrix: &Matrix,
    mut bounds: Option<&mut [Point; 2]>,
) -> *const [f32; 3] {
    let transform = |from: [f32; 3], bounds: Option<&mut [Point; 2]>| {
        let point = transform_columns::<AFFINE>(from.map(f64::from), matrix);
        if let Some(bounds) = bounds {
            expand(bounds, point);
        }
        point.map(|value| value as f32)
    };
    if let Some(selected) = &drag.selected {
        for &index in selected {
            drag.preview[index] = transform(drag.original[index], bounds.as_deref_mut());
        }
    } else {
        for (&from, to) in drag.original.iter().zip(&mut drag.preview) {
            *to = transform(from, bounds.as_deref_mut());
        }
    }
    drag.preview.as_ptr()
}

#[no_mangle]
pub extern "C" fn apply_model_vertex_drag(
    drag: &mut ModelVertexDrag,
    matrix: &Matrix,
    bounds: Option<&mut [Point; 2]>,
) -> *const [f32; 3] {
    if matrix.map(|column| column[3]) == [0.0, 0.0, 0.0, 1.0] {
        write_vertex_drag::<true>(drag, matrix, bounds)
    } else {
        write_vertex_drag::<false>(drag, matrix, bounds)
    }
}

#[no_mangle]
pub extern "C" fn close_model_vertex_drag(_drag: Box<ModelVertexDrag>) {}

pub(super) fn normalize(vector: Point) -> Point {
    let length = dot(vector, vector).sqrt();
    vector.map(|v| v * if length == 0.0 { 1.0 } else { 1.0 / length })
}

fn subtract([x, y]: Screen, [u, v]: Screen) -> Screen {
    [x - u, y - v]
}

fn scalar([x, y]: Screen, [u, v]: Screen) -> f64 {
    x * u + y * v
}

impl ModelView {
    fn project(&self, point: Point) -> Screen {
        let [x, y, _] = project_columns(project_columns(point, &self.view), &self.projection);
        let [left, top, width, height] = self.viewport;
        [
            left + (x + 1.0) * width / 2.0,
            top + (1.0 - y) * height / 2.0,
        ]
    }

    fn unproject(&self, [x, y]: Screen, normal: Point, perspective: bool) -> Point {
        let [left, top, width, height] = self.viewport;
        let depth = if perspective {
            0.5
        } else {
            (self.near + self.far) / (self.near - self.far)
        };
        let clip = [
            (x - left) / width * 2.0 - 1.0,
            1.0 - (y - top) / height * 2.0,
            depth,
        ];
        let sample = project_columns(project_columns(clip, &self.inverse_projection), &self.world);
        let (origin, direction) = if perspective {
            let [x, y, z, _] = self.world[3];
            let origin = [x, y, z];
            (origin, normalize(difference(sample, origin)))
        } else {
            (sample, normal)
        };
        let distance = dot(origin, normal) - dot(self.center, normal);
        let denominator = dot(direction, normal);
        let t = if denominator == 0.0 {
            if distance != 0.0 {
                return self.center;
            }
            0.0
        } else {
            -distance / denominator
        };
        if t >= 0.0 {
            std::array::from_fn(|i| origin[i] + direction[i] * t)
        } else {
            self.center
        }
    }

    fn axis_screen(&self, axis: Point, screen_center: Screen) -> Screen {
        subtract(
            self.project(std::array::from_fn(|i| self.center[i] + axis[i])),
            screen_center,
        )
    }
}

pub(super) fn start_model_pointer(view: &ModelView, output: &mut [f64; 8], x: f64, y: f64) {
    let [u, v] = view.project(view.center);
    let x = if x.is_nan() { u + 80.0 } else { x };
    let y = if y.is_nan() { v } else { y };
    let [nx, ny, nz, _] = view.world[2];
    let [nx, ny, nz] = normalize([-nx, -ny, -nz]);
    *output = [x, y, u, v, nx, ny, nz, (y - v).atan2(x - u)];
}

pub(super) fn track_model_rotation(tracking: &mut [f64; 2], dx: f64, dy: f64) {
    if dx * dx + dy * dy > 4.0 {
        let angle = dy.atan2(dx);
        let delta = ((angle - tracking[0]) * 180.0 / std::f64::consts::PI + 180.0)
            .rem_euclid(360.0)
            - 180.0;
        tracking[0] = angle;
        tracking[1] += delta;
    }
}

pub(super) fn model_world_axis(output: &mut Point, orientation: &[f64; 4], axis: usize) {
    *output = rotation(*orientation).map(|row| row[axis]);
}

#[repr(C)]
pub struct ModelPointer {
    pub(super) start: Screen,
    pub(super) current: Screen,
    pub(super) screen_center: Screen,
    pub(super) normal: Point,
    pub(super) turned: f64,
    pub(super) orientation: [f64; 4],
}

pub(super) fn update_model_pointer(
    view: &ModelView,
    pointer: &ModelPointer,
    output: &mut Point,
    action: u32,
    axis: i32,
    exclude: bool,
    shift: bool,
    ctrl: bool,
    increment: f64,
    perspective: bool,
) {
    let frame = rotation(pointer.orientation);
    let axis = usize::try_from(axis).ok().filter(|&axis| axis < 3);
    let direction = axis.map(|axis| frame.map(|row| row[axis]));
    let active_axis = direction.filter(|_| !exclude);
    let precision = if shift { 0.1 } else { 1.0 };
    let snap = |value| {
        if !ctrl {
            return value;
        }
        let step = if !shift {
            increment
        } else if action == 1 {
            increment.min(1.)
        } else {
            increment * 0.1
        };
        round_for_drag(value / step) * step
    };
    let constrain = |values: Point, neutral| {
        std::array::from_fn(|i| {
            if axis.is_none_or(|axis| (i == axis) != exclude) {
                values[i]
            } else {
                neutral
            }
        })
    };
    let offset = subtract(pointer.current, pointer.start);
    let screen_start = subtract(pointer.start, pointer.screen_center);
    *output = match action {
        0 => {
            let initial = view.unproject(pointer.start, pointer.normal, perspective);
            if let Some((axis, direction)) = axis.zip(active_axis) {
                let screen_axis = view.axis_screen(direction, pointer.screen_center);
                let length = scalar(screen_axis, screen_axis);
                let amount = if length > 1e-4 {
                    scalar(offset, screen_axis) / length
                } else {
                    let [x, y] = pointer.start;
                    let move_y = difference(
                        view.unproject([x, y + 1.0], pointer.normal, perspective),
                        initial,
                    );
                    -offset[1] * dot(move_y, move_y).sqrt()
                };
                let mut values = [0.0; 3];
                values[axis] = snap(amount * precision);
                values
            } else {
                let displacement = difference(
                    view.unproject(pointer.current, pointer.normal, perspective),
                    initial,
                )
                .map(|v| v * precision);
                // A unit orientation quaternion has inverse frame equal to its transpose.
                constrain(
                    std::array::from_fn(|i| snap(dot(frame.map(|row| row[i]), displacement))),
                    0.0,
                )
            }
        }
        2 => {
            let direction = active_axis.map_or(screen_start, |axis| {
                view.axis_screen(axis, pointer.screen_center)
            });
            let length = scalar(direction, direction).sqrt();
            let direction = if length == 0.0 {
                [1.0, 0.0]
            } else {
                direction.map(|v| v * (1.0 / length))
            };
            let lever = scalar(screen_start, direction);
            let lever = if lever.abs() < 40.0 { 80.0 } else { lever };
            constrain(
                [snap(1.0 + scalar(offset, direction) / lever * precision); 3],
                1.0,
            )
        }
        _ => {
            let angle = if scalar(screen_start, screen_start) < 144.0 {
                offset[0] * 0.5
            } else {
                pointer.turned
            };
            let angle = if direction.is_some_and(|axis| dot(axis, pointer.normal) < 0.0) {
                -angle
            } else {
                angle
            };
            [snap(angle * precision), 0.0, 0.0]
        }
    };
}

/// Conjugate a world delta around each offset from the original shared pivot.
/// # Safety
/// offsets and out are disjoint arrays of count points and matrices respectively.
#[no_mangle]
pub unsafe extern "C" fn model_origin_deltas(
    delta: &Matrix,
    offsets: *const Point,
    out: *mut Matrix,
    count: usize,
) {
    let delta = transpose(*delta);
    let offsets = from_raw_parts(offsets, count);
    for (matrix, &offset) in from_raw_parts_mut(out, count).iter_mut().zip(offsets) {
        *matrix = transpose(about(offset, delta));
    }
}

#[test]
fn pivot_remembers_aliases_when_material_batches_grow() {
    let mut scopes = HashMap::new();
    let small = PivotRows::scope(&mut scopes, 1, 3);
    for id in [96, 131072, u32::MAX] {
        assert!(small.insert(id));
    }
    let large = PivotRows::scope(&mut scopes, 1, 4096);
    assert!(!large.insert(96));
    assert!(large.insert(97));
    assert_eq!(large.sparse.len(), 2);
    for _ in 1..32 {
        PivotRows::scope(&mut scopes, 1, 4096);
    }
    let rows = PivotRows::scope(&mut scopes, 1, 5);
    assert_eq!(rows.sparse.len(), 1);
    for id in [96, 97, 131072, u32::MAX] {
        assert!(!rows.insert(id));
    }
    assert!(rows.insert(131073));
    assert!(PivotRows::scope(&mut scopes, 2, 1).insert(131072));
}

#[test]
fn history_mask_keeps_gaps_and_applies_duplicate_rows_only_once() {
    let mut points = [[0.0f32; 3]; 35];
    let mut shift = IDENTITY;
    shift[3][0] = 2.0;
    let picks = [
        66, 63, 64, 32, 32, 35, 66, 64, 37, 39, 41, 43, 45, 47, 49, 51, 53, 55, 57, 59, 61,
    ];
    unsafe {
        replay_model_vertex_transform(
            points.as_mut_ptr(),
            points.len(),
            picks.as_ptr(),
            picks.len(),
            32,
            &shift,
        );
    }
    for (i, point) in points.iter().enumerate() {
        assert_eq!(
            point[0],
            if picks.contains(&(32 + i as u32)) {
                2.0
            } else {
                0.0
            }
        );
    }
    assert!(vertex_mask(35, 32, &(32..67).rev().collect::<Vec<_>>()).is_empty());
}
