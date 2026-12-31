//! Bilinear sampling for editable image transforms and material textures.

use crate::color_pixels::{texture_decode_table, working_decode_table, LINEAR_BYTES};
use crate::filters::alpha_bounds_from_rows;
use crate::material_ramp::GraphSamples;
use crate::mask::Mask;
use crate::paint_sample::{stage_samples, CloneSamples, PaintFrame};
use crate::shapes::Shape;
use crate::transfer::linear_luminance64;
use crate::uv_selection::uv_pixel_bounds;
use crate::warp_setup::{bezier_controls, AuthoredWarp, PackedWarp};
use crate::{Cell, Grid};
use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::ops::Range;
use std::slice::{from_raw_parts, from_raw_parts_mut};

pub(crate) fn sample_axis(coordinate: f64, size: usize) -> (usize, usize, f64) {
    let source = (coordinate * size as f64 - 0.5).clamp(0.0, (size - 1) as f64);
    let near = source as usize;
    (near, (near + 1).min(size - 1), source - near as f64)
}

fn bilinear_pixel(image: &[[f32; 4]], width: usize, height: usize, u: f64, v: f64) -> ([f32; 4], bool) {
    let (x0, x1, x) = sample_axis(u, width);
    let (y0, y1, y) = sample_axis(v, height);
    let lo = &image[y0 * width..(y0 + 1) * width];
    let hi = &image[y1 * width..(y1 + 1) * width];
    bilinear_taps([lo[x0], lo[x1], hi[x0], hi[x1]], x, y)
}

#[inline]
pub(crate) fn bilinear_taps([a, b, c, d]: [[f32;4];4], x: f64, y: f64) -> ([f32;4], bool) {
    let interpolate = |channel: usize| {
        let top = f64::from(a[channel]) * (1.0 - x) + f64::from(b[channel]) * x;
        let bottom = f64::from(c[channel]) * (1.0 - x) + f64::from(d[channel]) * x;
        top * (1.0 - y) + bottom * y
    };
    let alpha = interpolate(3);
    let pixel = [
        interpolate(0) as f32,
        interpolate(1) as f32,
        interpolate(2) as f32,
        alpha as f32,
    ];
    (pixel, alpha > 0.0)
}

/// Sample a premultiplied RGBA source at top-left-origin normalized points.
///
/// # Safety
/// The source has width * height pixels and positive dimensions. Both input
/// coordinate arrays and both independent outputs have count elements. The
/// caller retains all aligned buffers and coordinates are finite.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_bilinear_v1(
    image: *const [f32; 4],
    width: usize,
    height: usize,
    u: *const f64,
    v: *const f64,
    count: usize,
    output: *mut [f32; 4],
    occupied: *mut u8,
) {
    use std::slice::{from_raw_parts, from_raw_parts_mut};
    let (image, u, v, output, occupied) = unsafe {
        (
            from_raw_parts(image, width * height),
            from_raw_parts(u, count),
            from_raw_parts(v, count),
            from_raw_parts_mut(output, count),
            from_raw_parts_mut(occupied, count),
        )
    };
    for index in 0..count {
        let (pixel, keep) = bilinear_pixel(image, width, height, u[index], v[index]);
        output[index] = pixel;
        occupied[index] = keep as u8;
    }
}

#[repr(C)]
pub struct WarpFrame {
    size: usize,
    raster: usize,
    left: usize,
    bottom: usize,
    width: f64,
    height: f64,
    cosine: f64,
    sine: f64,
    center_x: f64,
    center_y: f64,
}

#[repr(C)]
struct WarpTriangle {
    origin: [f64; 2],
    inverse: [[f64; 2]; 2],
    destination: [f64; 2],
    edge_u: [f64; 2],
    edge_v: [f64; 2],
}

enum WarpMap<'a> {
    Identity,
    Quad(&'a [f64; 9]),
    Mesh(&'a [WarpTriangle]),
    Smooth(Grid<'a>),
}

impl<'a> WarpMap<'a> {
    fn from_packed(parameters: &'a [f64], nu: usize, nv: usize) -> Self {
        if nu != 0 {
            let (u, rest) = parameters.split_at(nu);
            let (v, coefficients) = rest.split_at(nv);
            // Cell is a row-major array of 32 doubles.
            let cells = unsafe {
                from_raw_parts(coefficients.as_ptr().cast::<Cell>(), coefficients.len() / 32)
            };
            Self::Smooth(Grid { u, v, cells })
        } else if parameters.is_empty() {
            Self::Identity
        } else if let Ok(matrix) = parameters.try_into() {
            Self::Quad(matrix)
        } else {
            // WarpTriangle is a repr(C) record of 12 doubles.
            Self::Mesh(unsafe {
                from_raw_parts(parameters.as_ptr().cast::<WarpTriangle>(), parameters.len() / 12)
            })
        }
    }

    fn project(
        &self, x: f64, y: f64, inverse: bool, cached: &mut (usize, usize),
    ) -> Option<(f64, f64)> {
        match self {
            Self::Identity => Some((x, y)),
            Self::Quad(matrix) => project_quad(matrix, x, y),
            Self::Mesh(triangles) => project_mesh(triangles, x, y),
            Self::Smooth(grid) if inverse => project_smooth_inverse(grid, x, y, cached),
            Self::Smooth(grid) => {
                let ([u, v], _, _) = grid.evaluate(x, y, cached);
                Some((u, v))
            }
        }
    }
}

#[inline]
fn project_smooth_inverse(
    grid: &Grid<'_>, x: f64, y: f64, cached: &mut (usize, usize),
) -> Option<(f64, f64)> {
    let (u, v, valid) = grid.inverse(x, y, cached);
    (valid != 0).then_some((u, v))
}

fn project_mesh(triangles: &[WarpTriangle], u: f64, v: f64) -> Option<(f64, f64)> {
    for triangle in triangles {
        let x = u - triangle.origin[0];
        let y = v - triangle.origin[1];
        let [[i, j], [k, l]] = triangle.inverse;
        let a = i * x + j * y;
        let b = k * x + l * y;
        if a >= -1e-9 && b >= -1e-9 && a + b <= 1.0 + 1e-9 {
            let [x, y] = triangle.destination;
            let [ux, uy] = triangle.edge_u;
            let [vx, vy] = triangle.edge_v;
            // On an edge, the first matching triangle owns the pixel.
            return Some((x + a * ux + b * vx, y + a * uy + b * vy));
        }
    }
    None
}

fn project_quad(matrix: &[f64; 9], u: f64, v: f64) -> Option<(f64, f64)> {
    let denominator = matrix[6] * u + matrix[7] * v + matrix[8];
    if !(denominator.abs() > 1e-10) {
        return None;
    }
    Some((
        (matrix[0] * u + matrix[1] * v + matrix[2]) / denominator,
        (matrix[3] * u + matrix[4] * v + matrix[5]) / denominator,
    ))
}

fn warp_sample_tile(
    frame: &WarpFrame,
    rows: Range<usize>,
    columns: Range<usize>,
    map: &WarpMap<'_>,
    sample: impl Fn(f64, f64) -> ([f32; 4], bool),
    mut write: impl FnMut(usize, [f32; 4]),
) {
    visit_warp_tile(frame, rows, columns, map, |id, u, v| {
        let (pixel, keep) = sample(u, v);
        if keep {
            write(id, pixel);
        }
    });
}

fn visit_warp_tile(
    frame: &WarpFrame,
    rows: Range<usize>,
    columns: Range<usize>,
    map: &WarpMap<'_>,
    mut visit: impl FnMut(usize, f64, f64),
) {
    let mut cached = (0, 0);
    let raster = frame.raster as f64;
    for row in rows {
        let row_offset = row * frame.size;
        let v = 1.0 - ((row + frame.bottom) as f64 + 0.5) / raster - frame.center_y;
        for col in columns.clone() {
            let u = ((col + frame.left) as f64 + 0.5) / raster - frame.center_x;
            let x = 0.5 + (frame.cosine * u + frame.sine * v) / frame.width;
            let y = 0.5 + (-frame.sine * u + frame.cosine * v) / frame.height;
            let Some((u, v)) = map.project(x, y, true, &mut cached) else {
                continue;
            };
            if !(0.0..=1.0).contains(&u) || !(0.0..=1.0).contains(&v) {
                continue;
            }
            visit(row_offset + col, u, v);
        }
    }
}

pub(crate) enum WarpedLayer<'a> {
    Image(&'a [[f32; 4]], [usize; 2]),
    Shape(&'a Shape, [f64; 2]),
    Path(&'a crate::vector_path::PathPaint, [f64; 2]),
}

impl WarpedLayer<'_> {
    fn size(&self) -> [f64; 2] {
        match *self {
            Self::Image(_, size) => size.map(|dimension| dimension as f64),
            Self::Shape(_, size) | Self::Path(_, size) => size,
        }
    }

    fn sample(&self, u: f64, v: f64) -> ([f32; 4], bool) {
        match *self {
            Self::Image(pixels, [width, height]) => bilinear_pixel(pixels, width, height, u, v),
            Self::Path(path, [width, height]) => {
                let pixel = path.sample((u - 0.5) * width, (v - 0.5) * height);
                (pixel, pixel[3] > 0.0)
            }
            Self::Shape(shape, [width, height]) => {
                let pixel = shape.local_pixel((u - 0.5) * width, (v - 0.5) * height);
                (pixel, pixel[3] > 0.0)
            }
        }
    }
}

pub(crate) fn draw_warped_layer(
    grid: [usize; 4],
    placement: [f64; 6],
    warp: &AuthoredWarp,
    source: WarpedLayer<'_>,
    mut draw: impl FnMut(&[(usize, [f32; 4])]),
) -> Result<(), &'static str> {
    let mut pixels = Vec::new();
    warped_bands(grid, placement, warp, source.size(), |frame, rows, columns, map| {
        pixels.clear();
        pixels.reserve(rows.len() * columns.len());
        warp_sample_tile(frame, rows, columns, map, |u, v| source.sample(u, v),
            |id, pixel| pixels.push((id, pixel)));
        draw(&pixels);
    })
}

/// Project first, then let the drawing preview fetch its taps in PNG row order.
/// Use identical bands and solver state to the in-memory image path.
pub(crate) fn visit_image_warp(
    grid: [usize; 4],
    placement: [f64; 6],
    warp: &AuthoredWarp,
    size: [usize; 2],
    mut visit: impl FnMut(usize, f64, f64),
) -> Result<(), &'static str> {
    warped_bands(grid, placement, warp, size.map(|n| n as f64), |frame, rows, columns, map| {
        visit_warp_tile(frame, rows, columns, map, &mut visit);
    })
}

fn warped_bands(
    grid: [usize; 4],
    placement: [f64; 6],
    warp: &AuthoredWarp,
    dimensions: [f64; 2],
    mut render: impl FnMut(&WarpFrame, Range<usize>, Range<usize>, &WarpMap<'_>),
) -> Result<(), &'static str> {
    let packed = warp.pack(true)?;
    let [nu, nv] = packed.knots;
    let map = WarpMap::from_packed(&packed.parameters, nu, nv);
    let (frame, [row0, row1, col0, col1]) = prepare_warp_frame(grid, dimensions, placement, &warp.points, &map);
    if row0 >= row1 || col0 >= col1 {
        return Ok(());
    }
    // Match the window and the solver's initial cell for each existing band.
    let budget = if warp.smooth() { 32768 } else { crate::mask::DOCUMENT_TILE_PIXELS };
    let step = (budget / (col1 - col0)).max(1);
    for start in (row0..row1).step_by(step) {
        render(&frame, start..(start + step).min(row1), col0..col1, &map);
    }
    Ok(())
}

/// Map native-resolution output coordinates and emit occupied pixels in raster order.
///
/// # Safety
/// Image storage has width * height pixels and positive dimensions. The
/// frame and tile describe valid ranges in the output raster. For a smooth
/// grid, parameters hold nu horizontal knots, nv vertical knots and then
/// (nu - 1) * (nv - 1) row-major cells. For a planar warp, nu and nv are
/// zero and parameters hold a projective matrix or packed triangles in
/// traversal order. No parameters represents an identity map. Both
/// outputs are disjoint and have (row1 - row0) * (col1 - col0) slots.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_image_warp_v1(
    image: *const [f32; 4],
    width: usize,
    height: usize,
    frame: *const WarpFrame,
    parameters: *const f64,
    parameter_count: usize,
    nu: usize,
    nv: usize,
    row0: usize,
    row1: usize,
    col0: usize,
    col1: usize,
    ids: *mut MaybeUninit<isize>,
    output: *mut MaybeUninit<[f32; 4]>,
) -> usize {
    let count = (row1 - row0) * (col1 - col0);
    let (image, frame, ids, output) = unsafe {
        (
            from_raw_parts(image, width * height),
            &*frame,
            from_raw_parts_mut(ids, count),
            from_raw_parts_mut(output, count),
        )
    };
    let sample = |u, v| bilinear_pixel(image, width, height, u, v);
    let parameters = unsafe { from_raw_parts(parameters, parameter_count) };
    let mut used = 0;
    warp_sample_tile(
        frame,
        row0..row1,
        col0..col1,
        &WarpMap::from_packed(parameters, nu, nv),
        sample,
        |id, pixel| { ids[used].write(id as isize); output[used].write(pixel); used += 1; },
    );
    used
}

/// Rasterize a deformed editable shape using the same placement and warp
/// that sample image layers.
/// # Safety
/// Warp and output requirements are the same as for arachne_sample_image_warp_v1.
/// Shape describes a valid authored shape; its dimensions match width and height.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_shape_warp_v1(
    shape: &Shape,
    width: f64,
    height: f64,
    frame: &WarpFrame,
    parameters: *const f64,
    parameter_count: usize,
    nu: usize,
    nv: usize,
    row0: usize,
    row1: usize,
    col0: usize,
    col1: usize,
    ids: *mut MaybeUninit<isize>,
    output: *mut MaybeUninit<[f32; 4]>,
) -> usize {
    let count = (row1 - row0) * (col1 - col0);
    let (parameters, ids, output) = unsafe {
        (
            from_raw_parts(parameters, parameter_count),
            from_raw_parts_mut(ids, count),
            from_raw_parts_mut(output, count),
        )
    };
    let mut used = 0;
    let source = WarpedLayer::Shape(shape, [width, height]);
    warp_sample_tile(
        frame,
        row0..row1,
        col0..col1,
        &WarpMap::from_packed(parameters, nu, nv),
        |u, v| source.sample(u, v),
        |id, pixel| { ids[used].write(id as isize); output[used].write(pixel); used += 1; },
    );
    used
}

/// Calculate the projected frame and a conservative pixel rectangle from
/// the authored vertices or the smooth grid's full Bézier control hull.
/// # Safety
/// The grid is within a positive raster. Placement holds center XY, scale,
/// angle in degrees and stretch XY. Points holds the authored points;
/// packed warp parameters follow arachne_sample_image_warp_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_prepare_warp_frame_v1(
    grid: &[usize; 4],
    dimensions: &[f64; 2],
    placement: &[f64; 6],
    points: *const [f64; 2],
    point_count: usize,
    parameters: *const f64,
    parameter_count: usize,
    nu: usize,
    nv: usize,
    frame: &mut WarpFrame,
    bounds: &mut [usize; 4],
) {
    let parameters = unsafe { from_raw_parts(parameters, parameter_count) };
    let points = unsafe { from_raw_parts(points, point_count) };
    (*frame, *bounds) = prepare_warp_frame(*grid, *dimensions, *placement, points, &WarpMap::from_packed(parameters, nu, nv));
}

fn prepare_warp_frame(
    grid: [usize; 4], [w, h]: [f64; 2],
    [center_x, center_y, scale, angle, stretch_x, stretch_y]: [f64; 6],
    points: &[[f64; 2]], warp: &WarpMap<'_>,
) -> (WarpFrame, [usize; 4]) {
    let [size, raster, left, bottom] = grid;
    let ratio = scale / w.max(h);
    let width = w * ratio * stretch_x;
    let height = h * ratio * stretch_y;
    let (sine, cosine) = angle.to_radians().sin_cos();
    let frame = WarpFrame {
        size,
        raster,
        left,
        bottom,
        width,
        height,
        cosine,
        sine,
        center_x,
        center_y,
    };

    let mut extent = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    let mut include = |[u, v]: [f64; 2]| {
        let x = (u - 0.5) * width;
        let y = (v - 0.5) * height;
        let x_out = center_x + x * cosine - y * sine;
        let y_out = center_y + x * sine + y * cosine;
        extent[0] = extent[0].min(x_out);
        extent[1] = extent[1].min(y_out);
        extent[2] = extent[2].max(x_out);
        extent[3] = extent[3].max(y_out);
    };
    if let WarpMap::Smooth(mesh) = warp {
        for cell in mesh.cells {
            for point in bezier_controls(cell, 0.0, 1.0).into_iter().flatten() {
                include(point);
            }
        }
    } else {
        for &point in points {
            include(point);
        }
    }
    // Include one local texel of padding, matching the original frame.
    let pad = 1.0 / size as f64;
    let bounds = uv_pixel_bounds(grid, [extent[0] - pad, extent[1] - pad,
                                       extent[2] + pad, extent[3] + pad]);
    (frame, bounds)
}

type Space = [f64; 6];

pub(crate) fn to_space(u: f64, v: f64, [a, b, d, e, x, y]: Space) -> (f64, f64) {
    let determinant = a * e - b * d;
    (
        (e * (u - x) - d * (v - y)) / determinant,
        (-b * (u - x) + a * (v - y)) / determinant,
    )
}

pub(crate) fn from_space(u: f64, v: f64, [a, b, d, e, x, y]: Space) -> (f64, f64) {
    (a * u + d * v + x, b * u + e * v + y)
}

#[repr(C)]
struct WarpParameters {
    data: *const f64,
    count: usize,
    nu: usize,
    nv: usize,
}

impl WarpParameters {
    fn packed(warp: &PackedWarp) -> Self {
        let [nu, nv] = warp.knots;
        Self { data: warp.parameters.as_ptr(), count: warp.parameters.len(), nu, nv }
    }

    unsafe fn borrow(&self) -> WarpMap<'_> {
        WarpMap::from_packed(unsafe { from_raw_parts(self.data, self.count) }, self.nu, self.nv)
    }
}

#[repr(C)]
pub struct MaskWarpStep {
    frame: Space,
    placement: Space,
    inverse: WarpParameters,
    forward: WarpParameters,
}

impl MaskWarpStep {
    pub(crate) fn packed(frame: Space, placement: Space, inverse: &PackedWarp, forward: &PackedWarp) -> Self {
        Self { frame, placement, inverse: WarpParameters::packed(inverse), forward: WarpParameters::packed(forward) }
    }
}

// Keep the coordinate and sparse coverage reads in short runs.
pub(crate) const MASK_REPLAY_BLOCK: usize = 1024;

pub(crate) fn blend_mapped_mask(
    projection: &mut MaskProjection<'_>,
    ids: impl Iterator<Item = isize>,
    source: [usize; 4],
    mask: &Mask<'_>,
    cursors: &mut [[usize; 2]; 2],
    output: &mut [f32],
) {
    let mut coords = [(0.0, 0.0); MASK_REPLAY_BLOCK];
    projection.coordinates(ids, |i, point| coords[i] = point);
    for (base, &point) in output.iter_mut().zip(&coords) {
        let (alpha, value) = mask.sample(source, point, cursors);
        *base = *base * (1.0 - alpha) + value;
    }
}

// A padded Bézier hull encloses all points the inverse is allowed to retain,
// including overshoot between grid nodes. Outside it the Newton solve cannot
// contribute any coverage.
const MASK_EDGE: f64 = 1e-9;

fn smooth_mask_bounds(grid: &Grid<'_>) -> [f64; 4] {
    let gap = |knots: &[f64]| {
        knots
            .windows(2)
            .map(|pair| pair[1] - pair[0])
            .fold(1.0, f64::min)
    };
    let pad = MASK_EDGE / gap(grid.u).min(gap(grid.v));
    let low = -pad;
    let high = 1.0 + pad;
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for cell in grid.cells {
        let controls = bezier_controls(cell, low, high);
        for axis in 0..2 {
            // Include the solver residual and roundoff at the scale of the cell.
            let magnitude = cell.iter().flatten().map(|pair| pair[axis].abs()).sum::<f64>();
            let error = crate::RESIDUAL + 256.0 * f64::EPSILON * magnitude * high.powi(6);
            for edge in controls.iter().flatten().map(|point| point[axis]) {
                bounds[axis] = bounds[axis].min(edge - error);
                bounds[2 + axis] = bounds[2 + axis].max(edge + error);
            }
        }
    }
    bounds
}

#[test]
fn smooth_mask_bounds_include_between_node_overshoot_and_tolerated_edges() {
    let knots = [0.0, 1.0];
    let mut cell = [[[0.0; 2]; 4]; 4];
    // The corners are the unit square, but x = u + .4*v*(1-v).
    cell[0][1][0] = 1.0;
    cell[1][0] = [0.4, 1.0];
    cell[2][0][0] = -0.4;
    let grid = Grid { u: &knots, v: &knots, cells: &[cell] };
    let [left, bottom, right, top] = smooth_mask_bounds(&grid);
    let (u, v, valid) = grid.inverse(1.09, 0.5, &mut (0, 0));
    assert_eq!(valid, 1);
    assert!((u - 0.99).abs() < 1e-8 && (v - 0.5).abs() < 1e-8);
    assert!(left <= -MASK_EDGE && bottom <= -MASK_EDGE && top >= 1.0 + MASK_EDGE);
    assert!((1.09..1.134).contains(&right));
}

struct MaskProjectionStep<'a> {
    step: &'a MaskWarpStep,
    inverse: WarpMap<'a>,
    forward: WarpMap<'a>,
    bounds: Option<[f64; 4]>,
    inverse_cell: (usize, usize),
    forward_cell: (usize, usize),
}

pub(crate) struct MaskProjection<'a> {
    grid: [usize; 4],
    current: Space,
    authored: Space,
    steps: Vec<MaskProjectionStep<'a>>,
}

impl<'a> MaskProjection<'a> {
    // The warp descriptors borrow packed coefficients owned by the caller.
    pub(crate) unsafe fn new(
        grid: [usize; 4],
        current: Space,
        authored: Space,
        steps: &'a [MaskWarpStep],
    ) -> Self {
        let steps = steps
            .iter()
            .rev()
            .map(|step| {
                let inverse = unsafe { step.inverse.borrow() };
                let bounds = match &inverse {
                    WarpMap::Smooth(grid) => Some(smooth_mask_bounds(grid)),
                    _ => None,
                };
                MaskProjectionStep {
                    step,
                    inverse,
                    forward: unsafe { step.forward.borrow() },
                    bounds,
                    inverse_cell: (0, 0),
                    forward_cell: (0, 0),
                }
            })
            .collect();
        Self {
            grid,
            current,
            authored,
            steps,
        }
    }

    pub(crate) fn affine_source_grid(grid: [usize; 4], current: Space, authored: Space) -> [usize; 4] {
        Self { grid, current, authored, steps: Vec::new() }.source_grid()
    }

    /// Smallest square needed for bilinear reads in the authored raster.
    pub(crate) fn source_grid(&mut self) -> [usize; 4] {
        let [side, raster, ..] = self.grid;
        if side == raster {
            return self.grid;
        }
        let mut low = [raster; 2];
        let mut high = [0; 2];
        let mut include = |_: usize, (u, v): (f64, f64)| {
            for (axis, pos) in [u, 1.0 - v].into_iter().enumerate() {
                // Leave both bilinear neighbours, including rounding at texel edges.
                let center = ((pos * raster as f64) as usize).min(raster);
                low[axis] = low[axis].min(center.saturating_sub(1));
                high[axis] = high[axis].max((center + 2).min(raster));
            }
        };
        let n = side as isize;
        if self.steps.is_empty() {
            // The extrema of an affine map occur at corners.
            self.coordinates([0, n - 1, n * (n - 1), n * n - 1].into_iter(), include);
        } else {
            // Mesh/perspective mappings can fold back or overshoot internally.
            // Visit the actual output samples rather than guessing a margin.
            self.coordinates(0..n * n, &mut include);
        }
        let size = (high[0] - low[0]).max(high[1] - low[1]);
        [size, raster, low[0].min(raster - size), low[1].min(raster - size)]
    }

    pub(crate) fn coordinates(
        &mut self,
        ids: impl Iterator<Item = isize>,
        mut consume: impl FnMut(usize, (f64, f64)),
    ) {
        let [size, raster, left, bottom] = self.grid;
        let size = size as isize;
        let raster = raster as f64;
        for step in &mut self.steps {
            step.inverse_cell = (0, 0);
            step.forward_cell = (0, 0);
        }
        for (i, id) in ids.enumerate() {
            let u = ((id.rem_euclid(size) + left as isize) as f64 + 0.5) / raster;
            let v = 1.0 - ((id.div_euclid(size) + bottom as isize) as f64 + 0.5) / raster;
            let (mut u, mut v) = to_space(u, v, self.current);
            for mapping in &mut self.steps {
                let step = mapping.step;
                let (x, y) = from_space(u, v, step.frame);
                let (x, y) = to_space(x, y, step.placement);
                if mapping.bounds.is_some_and(|[left, bottom, right, top]| {
                    x < left || x > right || y < bottom || y > top
                }) {
                    continue;
                }
                let Some((x, y)) = mapping
                    .inverse
                    .project(x, y, true, &mut mapping.inverse_cell)
                else {
                    continue;
                };
                let domain = -MASK_EDGE..=1.0 + MASK_EDGE;
                if !domain.contains(&x) || !domain.contains(&y) {
                    continue;
                }
                if let Some((x, y)) =
                    mapping
                        .forward
                        .project(x, y, false, &mut mapping.forward_cell)
                {
                    let (x, y) = from_space(x, y, step.placement);
                    (u, v) = to_space(x, y, step.frame);
                }
            }
            consume(i, from_space(u, v, self.authored));
        }
    }
}

pub(crate) fn sample_transparent<const N: usize>(
    x: f64, y: f64, width: usize, height: usize, read: impl Fn(usize, usize) -> [f32; N],
) -> [f32; N] {
    let left = x.floor();
    let top = y.floor();
    let (fx, fy) = (x - left, y - top);
    let (left, top) = (left as isize, top as isize);
    let mut pixel = [0.0_f32; N];
    // Match the original column-first tap order and round to float32 after
    // each sum. Missing taps outside the image contribute transparent black.
    for (col, wx) in [(left, 1.0 - fx), (left.saturating_add(1), fx)] {
        if !(0..width as isize).contains(&col) {
            continue;
        }
        for (row, wy) in [(top, 1.0 - fy), (top.saturating_add(1), fy)] {
            if !(0..height as isize).contains(&row) {
                continue;
            }
            let weight = wx * wy;
            for (value, source) in pixel.iter_mut().zip(read(row as usize, col as usize)) {
                *value = (f64::from(*value) + f64::from(source) * weight) as f32;
            }
        }
    }
    pixel
}

#[repr(C)]
pub struct RepairInput {
    pixels: *const u8,
    pitch: isize,
    width: usize,
    height: usize,
    space: *const u8,
    space_length: usize,
}

impl RepairInput {
    pub(crate) fn packed([width, height]: [usize; 2], pixels: &[[u8; 4]], space: &str) -> Self {
        Self {
            pixels: pixels.as_ptr().cast(), pitch: (4 * width) as isize, width, height,
            space: space.as_ptr(), space_length: space.len(),
        }
    }
}

struct RepairImage<'a> {
    input: &'a RepairInput,
    decode: [f32; 256],
}

fn healing_color(source: &RepairImage, backdrop: &RepairImage, offset: &[f64; 2], u: f64, v: f64) -> (f32, [f32; 3]) {
    let [r, g, b, opacity] = source.premultiplied(u + offset[0], v + offset[1]);
    let weight = opacity.min(backdrop.alpha(u, v));
    let rgb = if opacity > 0.0 { [r / opacity, g / opacity, b / opacity] } else { [0.0; 3] };
    (weight, rgb)
}

impl<'a> RepairImage<'a> {
    unsafe fn new(input: &'a RepairInput) -> Option<Self> {
        let space = std::str::from_utf8(unsafe { from_raw_parts(input.space, input.space_length) }).ok()?;
        Some(Self { input, decode: working_decode_table(space) })
    }

    fn pixel(&self, row: usize, col: usize) -> [u8; 4] {
        // The entry point borrows the frozen buffer for the whole operation.
        unsafe { *self.input.pixels.offset(row as isize * self.input.pitch).cast::<[u8; 4]>().add(col) }
    }

    fn rgb(&self, rgb: [u8; 3]) -> [f32; 3] {
        rgb.map(|c| self.decode[c as usize])
    }

    fn sample<const N: usize>(
        &self, u: f64, v: f64, convert: impl Fn([u8; 4]) -> [f32; N],
    ) -> [f32; N] {
        // Preserve the pair of complements used by the top-down Python snapshot.
        let (width, height) = (self.input.width, self.input.height);
        let y = (1.0 - (1.0 - v)) * height as f64 - 0.5;
        sample_transparent(u * width as f64 - 0.5, y, width, height, |row, col| {
            convert(self.pixel(row, col))
        })
    }

    fn premultiplied(&self, u: f64, v: f64) -> [f32; 4] {
        self.sample(u, v, |[r, g, b, a]| {
            let alpha = LINEAR_BYTES[usize::from(a)];
            let [r, g, b] = self.rgb([r, g, b]);
            [r * alpha, g * alpha, b * alpha, alpha]
        })
    }

    fn alpha(&self, u: f64, v: f64) -> f32 {
        let [alpha] = self.sample(u, v, |pixel| [LINEAR_BYTES[usize::from(pixel[3])]]);
        alpha
    }
}

/// Sample a frozen clone or healing source with transparent edges.
///
/// # Safety
/// Source borrows an image with signed row pitch. A null space selects
/// aligned premultiplied float32 pixels. Otherwise the image contains packed
/// RGBA bytes and space points to space_length readable UTF-8 bytes.
/// The coordinate and output arrays have count elements and do not overlap.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_clone_source_v2(
    input: &RepairInput, u: *const f64, v: *const f64, count: usize,
    output: *mut MaybeUninit<[f32; 4]>,
) -> bool {
    let (u, v, output) = unsafe {
        (from_raw_parts(u, count), from_raw_parts(v, count), from_raw_parts_mut(output, count))
    };
    if !input.space.is_null() {
        let Some(source) = (unsafe { RepairImage::new(input) }) else { return false };
        for ((&u, &v), pixel) in u.iter().zip(v).zip(output) {
            pixel.write(source.premultiplied(u, v));
        }
    } else {
        let RepairInput { pixels, pitch, width, height, .. } = *input;
        for ((&u, &v), pixel) in u.iter().zip(v).zip(output) {
            let y = (1.0 - v) * height as f64 - 0.5;
            pixel.write(sample_transparent(u * width as f64 - 0.5, y, width, height, |row, col| {
                unsafe { *pixels.offset(row as isize * pitch).cast::<[f32; 4]>().add(col) }
            }));
        }
    }
    true
}

/// Sample a healing source and apply the stroke's local tone correction.
///
/// # Safety
/// Both descriptors hold packed RGBA rows and readable color space names.
/// Coordinates and both non-overlapping outputs have count entries. The
/// correction contains three floats and the color output three floats per
/// pixel, both f64 when wide is true and f32 otherwise. Alpha is always f32.
#[no_mangle]
pub unsafe extern "C" fn arachne_heal_tone_v2(
    source: &RepairInput, backdrop: &RepairInput, offset: &[f64; 2], correction: *const c_void,
    wide: bool, u: *const f64, v: *const f64, count: usize,
    alpha: *mut MaybeUninit<f32>, color: *mut c_void,
) -> bool {
    let (Some(source), Some(backdrop)) = (unsafe { (RepairImage::new(source), RepairImage::new(backdrop)) })
        else { return false };
    let (u, v, alpha) = unsafe {
        (from_raw_parts(u, count), from_raw_parts(v, count), from_raw_parts_mut(alpha, count))
    };
    macro_rules! heal {
        ($storage:ty) => {{
            let (correction, color) = unsafe {
                (&*correction.cast::<[$storage; 3]>(),
                 from_raw_parts_mut(color.cast::<MaybeUninit<[$storage; 3]>>(), count))
            };
            for ((&u, &v), (alpha, color)) in u.iter().zip(v).zip(alpha.iter_mut().zip(color)) {
                let (weight, rgb) = healing_color(&source, &backdrop, offset, u, v);
                alpha.write(weight);
                color.write([0, 1, 2].map(|i| {
                    (rgb[i] as $storage + correction[i]).clamp(0.0, 1.0) * weight as $storage
                }));
            }
        }};
    }
    if wide { heal!(f64) } else { heal!(f32) }
    true
}

/// # Safety
/// Both images and their color space names are initialized. Stamps has len initialized
/// UV pairs. The output is writable when the ring has a usable pixel pair.
#[no_mangle]
pub unsafe extern "C" fn arachne_healing_correction_v2(
    source: &RepairInput,
    backdrop: &RepairInput,
    offset: &[f64; 2],
    radius: f64,
    stamps: *const [f64; 2],
    len: usize,
    output: &mut MaybeUninit<[f32; 3]>,
) -> bool {
    let (Some(source), Some(backdrop)) = (unsafe { (RepairImage::new(source), RepairImage::new(backdrop)) })
        else { return false };
    let stamps = unsafe { from_raw_parts(stamps, len) };
    let [u, v] = stamps.iter().fold([0.0; 2], |[u, v], &[x, y]| [u + x, v + y])
        .map(|sum| sum / len as f64);
    let mut values = [[0.0_f32; 24]; 3];
    let mut count = 0;
    for i in 0..24 {
        let angle = i as f64 * (std::f64::consts::TAU / 24.0);
        let x = u + angle.cos() * radius * 1.5;
        let y = v + angle.sin() * radius * 1.5;
        let [r, g, b, a] = source.premultiplied(x + offset[0], y + offset[1]);
        let [rr, gg, bb, aa] = backdrop.premultiplied(x, y);
        if a > 0.1 && aa > 0.1 {
            for (channel, correction) in [rr / aa - r / a, gg / aa - g / a, bb / aa - b / a].into_iter().enumerate() {
                values[channel][count] = correction;
            }
            count += 1;
        }
    }
    if count == 0 {
        return false;
    }
    output.write(values.map(|mut values| {
        values[..count].sort_unstable_by(f32::total_cmp);
        let middle = count / 2;
        if count % 2 == 0 { (values[middle - 1] + values[middle]) * 0.5 } else { values[middle] }
    }));
    true
}

/// # Safety
/// Image descriptors borrow initialized pixels and color space names. Targets and
/// coverage contain count values. Output arrays have count writable slots.
/// A null correction selects the legacy f64 color path; otherwise output
/// color holds f32 and correction points to three f32 values.
#[no_mangle]
pub unsafe extern "C" fn arachne_stage_heal_v2(
    source: &RepairInput,
    backdrop: &RepairInput,
    frame: &PaintFrame,
    offset: &[f64; 2],
    correction: *const [f32; 3],
    targets: *const i32,
    coverage: *const f32,
    count: usize,
    output: &CloneSamples,
) -> usize {
    let (Some(source), Some(backdrop)) = (unsafe { (RepairImage::new(source), RepairImage::new(backdrop)) })
        else { return 0 };
    if let Some(correction) = unsafe { correction.as_ref() } {
        unsafe { stage_samples(frame, targets, coverage, count, output, |u, v, coverage| {
            let (alpha, rgb) = healing_color(&source, &backdrop, offset, u, v);
            (alpha > 0.0).then(|| (alpha * coverage, [0, 1, 2].map(|i| {
                ((rgb[i] + correction[i]).clamp(0.0, 1.0) * alpha) * coverage
            })))
        }) }
    } else {
        unsafe { stage_samples(frame, targets, coverage, count, output, |u, v, coverage| {
            let (alpha, rgb) = healing_color(&source, &backdrop, offset, u, v);
            (alpha > 0.0).then(|| (alpha * coverage, rgb.map(|value| {
                (f64::from(value).clamp(0.0, 1.0) * f64::from(alpha)) * f64::from(coverage)
            })))
        }) }
    }
}

enum SpotMask<'a> {
    Bytes(&'a [u8]),
    Bits(&'a [u64]),
}

impl SpotMask<'_> {
    fn contains(&self, index: usize) -> bool {
        match self {
            Self::Bytes(mask) => mask[index] != 0,
            Self::Bits(mask) => (mask[index / 64] >> (index % 64)) & 1 != 0,
        }
    }
}

pub(crate) const SPOT_LIMIT: f64 = 5.;

struct SpotRepair<'a> {
    image: RepairImage<'a>,
    occupied: SpotMask<'a>,
    mask_width: usize,
    mask_height: usize,
    window: [usize; 4],
}

impl SpotRepair<'_> {
    fn neighbor(&self, [u, v]: [f64; 2], [dx, dy]: [f64; 2]) -> Option<([f32; 3], f32)> {
        let [width, height, left, bottom] = self.window;
        for step in [1.0, 1.5, 2.25, 3.5, SPOT_LIMIT] {
            let x = u + dx * step;
            let y = v + dy * step;
            // The mask occupies a tile, but source lookup stays in global UVs.
            let col = ((x * width as f64).floor() as isize).saturating_sub(left as isize);
            let row = (((1.0 - y) * height as f64).floor() as isize).saturating_sub(bottom as isize);
            if !(0..self.mask_width as isize).contains(&col) || !(0..self.mask_height as isize).contains(&row)
                || self.occupied.contains(row as usize * self.mask_width + col as usize)
            {
                continue;
            }
            let (width, height) = (self.image.input.width, self.image.input.height);
            let col = ((x * width as f64).floor() as usize).min(width - 1);
            let row = ((y * height as f64).floor() as usize).min(height - 1);
            let [r, g, b, a] = self.image.pixel(row, col);
            if a >= 26 {
                return Some((self.image.rgb([r, g, b]), step as f32));
            }
        }
        None
    }

    fn repair(&self, u: f64, v: f64, radius: f64) -> (f32, [f32; 3]) {
        let mut best = f32::INFINITY;
        let mut color = [0.0; 3];
        for [x, y] in [[1.0, 0.0], [0.0, 1.0], [0.707, 0.707], [0.707, -0.707]] {
            let (dx, dy) = (x * radius, y * radius);
            let Some((first, d)) = self.neighbor([u, v], [dx, dy]) else { continue };
            let Some((second, e)) = self.neighbor([u, v], [-dx, -dy]) else { continue };
            let [r, g, b] = [0, 1, 2].map(|i| first[i] - second[i]);
            let distance = d + e;
            let cost = (r * r + g * g + b * b).sqrt() + 0.012 * distance;
            // A tie keeps the previous axis, in the authored search order.
            if cost < best {
                best = cost;
                color = [0, 1, 2].map(|i| (first[i] * e + second[i] * d) / distance);
            }
        }
        if !best.is_finite() {
            return (0.0, [0.0; 3]);
        }
        let alpha = self.image.alpha(u, v);
        (alpha, color.map(|component| component * alpha))
    }
}

/// Estimate premultiplied repair color from opposite clean regions.
///
/// # Safety
/// The packed image and occupied mask cover their declared positive
/// dimensions. The image uses packed RGBA rows and a readable color space
/// name. Occupied contains one byte per mask pixel. The
/// coordinate and output arrays have count elements and the outputs are
/// aligned and disjoint from each other and from every input.
#[no_mangle]
pub unsafe extern "C" fn arachne_spot_repair_v2(
    input: &RepairInput,
    occupied: *const u8, mask_width: usize, mask_height: usize, radius: f64,
    u: *const f64, v: *const f64, count: usize,
    alpha: *mut MaybeUninit<f32>, color: *mut MaybeUninit<[f32; 3]>,
) -> bool {
    let Some(image) = (unsafe { RepairImage::new(input) }) else { return false };
    let occupied = unsafe { from_raw_parts(occupied, mask_width * mask_height) };
    let source = SpotRepair { image, occupied: SpotMask::Bytes(occupied), mask_width, mask_height,
        window: [mask_width, mask_height, 0, 0] };
    let (u, v, alpha, color) = unsafe {
        (from_raw_parts(u, count), from_raw_parts(v, count),
         from_raw_parts_mut(alpha, count), from_raw_parts_mut(color, count))
    };
    for ((&u, &v), (alpha, color)) in u.iter().zip(v).zip(alpha.iter_mut().zip(color)) {
        let (weight, premult) = source.repair(u, v, radius);
        alpha.write(weight);
        color.write(premult);
    }
    true
}

/// # Safety
/// The image descriptor and its color space name are initialized. Frame
/// determines the mask dimensions. The occupied IDs are valid mask
/// indices. Targets, coverage and outputs have count entries. Output uses f32.
#[no_mangle]
pub unsafe extern "C" fn arachne_stage_spot_repair_v2(
    input: &RepairInput,
    frame: &PaintFrame,
    radius: f64,
    occupied_ids: *const i32,
    occupied_len: usize,
    targets: *const i32,
    coverage: *const f32,
    count: usize,
    output: &CloneSamples,
) -> usize {
    let Some(image) = (unsafe { RepairImage::new(input) }) else { return 0 };
    let (mask_width, mask_height) = (frame.width, frame.height);
    let occupied_ids = unsafe { from_raw_parts(occupied_ids, occupied_len) };
    let mut mask = vec![0_u64; (mask_width * mask_height).div_ceil(64)];
    for &id in occupied_ids {
        let i = id as usize;
        mask[i / 64] |= 1 << (i % 64);
    }
    let source = SpotRepair { image, occupied: SpotMask::Bits(&mask), mask_width, mask_height,
        window: frame.raster_window() };
    unsafe { stage_samples(frame, targets, coverage, count, output, |u, v, coverage| {
        let (alpha, color) = source.repair(u, v, radius);
        (alpha > 0.0).then(|| (alpha * coverage, color.map(|value| value * coverage)))
    }) }
}

pub(crate) fn affine_axis(center: f64, size: usize) -> (usize, usize, f64) {
    let coordinate = center - 0.5;
    let near = coordinate.floor() as isize;
    (
        near.max(0) as usize,
        ((near + 1) as usize).min(size - 1),
        coordinate - near as f64,
    )
}

fn lower_x(width: usize, before: impl Fn(usize) -> bool) -> usize {
    let (mut start, mut end) = (0, width);
    while start < end {
        let mid = start + (end - start) / 2;
        if before(mid) {
            start = mid + 1;
        } else {
            end = mid;
        }
    }
    start
}

pub(crate) fn affine_row_span(width: usize, span: Range<f64>, coordinate: impl Fn(usize) -> f64) -> Range<usize> {
    let (min, max) = (span.start, span.end);
    let (first, last) = (coordinate(0), coordinate(width - 1));
    if (first < min && last < min) || (first >= max && last >= max) {
        return 0..0;
    }
    // Search the same mapping used to sample the row, including
    // pixels whose centers land exactly on a source edge.
    if first <= last {
        let start = if first >= min {
            0
        } else {
            lower_x(width, |x| coordinate(x) < min)
        };
        let end = if last < max {
            width
        } else {
            lower_x(width, |x| coordinate(x) < max)
        };
        start..end
    } else {
        let start = if first < max {
            0
        } else {
            lower_x(width, |x| coordinate(x) >= max)
        };
        let end = if last >= min {
            width
        } else {
            lower_x(width, |x| coordinate(x) >= min)
        };
        start..end
    }
}

#[inline]
pub(crate) fn affine_multiply_add(value: f64, scale: f64, offset: f64) -> f64 {
    // Match the packaged Pillow wheel: Apple Clang contracts these operations
    // on arm64. Windows x64 MSVC uses separate operations under /fp:precise.
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        value.mul_add(scale, offset)
    } else {
        value * scale + offset
    }
}

pub(crate) fn affine_channel([p00, p01, p10, p11]: [f32; 4], dx: f64, dy: f64) -> f32 {
    // Take horizontal differences at source precision before the f64 lerps.
    let hi = affine_multiply_add(f64::from(p01 - p00), dx, f64::from(p00));
    let lo = affine_multiply_add(f64::from(p11 - p10), dx, f64::from(p10));
    affine_multiply_add(lo - hi, dy, hi) as f32
}

fn placement_rows(
    [a, b, c, d, e, f]: [f64; 6], source: [usize; 2], extent: [usize; 2],
) -> [usize; 2] {
    let [width, height] = source.map(|value| value as f64);
    let [columns, rows] = extent.map(|value| value as f64);
    let determinant = a * e - b * d;
    if determinant == 0.0 || !determinant.is_finite() {
        return [0, extent[1]];
    }
    let corners = [[0.0, 0.0], [width, 0.0], [0.0, height], [width, height]]
        .map(|[u, v]| {
            let (u, v) = (u - c, v - f);
            [(e * u - b * v) / determinant, (a * v - d * u) / determinant]
        });
    if corners.iter().flatten().any(|value| !value.is_finite()) {
        return [0, extent[1]];
    }
    let [left, top] = corners.iter().fold([f64::INFINITY; 2],
        |[x, y], &[u, v]| [x.min(u), y.min(v)]);
    let [right, bottom] = corners.iter().fold([f64::NEG_INFINITY; 2],
        |[x, y], &[u, v]| [x.max(u), y.max(v)]);
    // Keep a guard pixel where forward and inverse arithmetic can round a
    // pixel center differently. Sampling still makes the exact edge decision.
    if right < -1.0 || left > columns + 1.0 {
        return [0, 0];
    }
    [
        (rows - bottom - 1.0).floor().clamp(0.0, rows) as usize,
        (rows - top + 1.0).ceil().clamp(0.0, rows) as usize,
    ]
}

/// Prepare the inverse transform for a placed image and, for sparse sampling,
/// the range of bottom-up output rows that can reach the source.
#[no_mangle]
pub extern "C" fn arachne_plan_image_placement_v1(
    source: &[usize; 2], extent: &[usize; 2], size: usize,
    placement: &[f64; 6], offsets: &[isize; 4], sparse: bool,
    coefficients: &mut [f64; 6], rows: &mut [usize; 2],
) {
    let [x, y, scale, rotation, stretch_x, stretch_y] = *placement;
    let [width, height] = source.map(|value| value as f64);
    let raster = size as f64;
    let angle = rotation.to_radians();
    let (cos, sin) = (angle.cos(), angle.sin());
    let ratio = width.max(height) / raster / scale;
    let (cx, cy) = (x * raster, y * raster);
    let (a, b) = (cos * ratio / stretch_x, sin * ratio / stretch_x);
    let (d, e) = (-sin * ratio / stretch_y, cos * ratio / stretch_y);
    let mut c = width / 2.0 - (cos * cx + sin * cy) * ratio / stretch_x;
    let mut f = height / 2.0 - (-sin * cx + cos * cy) * ratio / stretch_y;
    for offset in offsets.chunks_exact(2) {
        let (left, top) = (offset[0] as f64, offset[1] as f64);
        c = c + a * left + b * top;
        f = f + d * left + e * top;
    }
    *coefficients = [a, b, c, d, e, f];
    *rows = if sparse { placement_rows(*coefficients, *source, *extent) } else { [0, extent[1]] };
}

/// Apply an inverse affine transform to a packed premultiplied RGBA image
/// using the rounding of the packaged Pillow wheel. With indices,
/// emit just the occupied pixels. Both outputs follow bottom-to-top row order.
///
/// # Safety
/// The source and the disjoint output hold the specified pixel counts, their
/// dimensions are positive, and transformed coordinates are finite.
/// Output has rows * out_width slots, with bottom_start + rows <= out_height.
/// Non-null indices is disjoint and has the same capacity. In this case only
/// the returned prefix of both output arrays is initialized.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_affine_v3(
    image: *const [f32; 4],
    width: usize,
    height: usize,
    coefficients: *const [f64; 6],
    out_width: usize,
    out_height: usize,
    bottom_start: usize,
    rows: usize,
    output: *mut MaybeUninit<[f32; 4]>,
    indices: *mut MaybeUninit<isize>,
) -> usize {
    let (image, [a, b, c, d, e, f], output) = unsafe {
        (
            from_raw_parts(image, width * height),
            *coefficients,
            from_raw_parts_mut(output, out_width * rows),
        )
    };
    let indices = (!indices.is_null()).then(|| unsafe { from_raw_parts_mut(indices, output.len()) });
    sample_affine_region(image, [width, height], [0, 0, width], [a, b, c, d, e, f],
        [out_width, out_height], 0..out_width, bottom_start, output, indices)
}

/// Map output pixel centers to the smallest source rectangle containing
/// both bilinear taps on each axis. Use the sampler's rounding at the corners
/// (affine extrema); edge clamping leaves a 1px validation crop for misses.
pub(crate) fn affine_footprint(
    size: [usize; 2], affine: [f64; 6], side: usize,
) -> [usize; 4] {
    affine_window_footprint(size, affine, [0, 0, side, side])
}

pub(crate) fn affine_window_footprint(
    [width, height]: [usize; 2], [a, b, c, d, e, f]: [f64; 6],
    [left, top, right, bottom]: [usize; 4],
) -> [usize; 4] {
    let axis = |u: f64, v: f64, offset: f64, size: usize| {
        let mut lo = size - 1;
        let mut hi = 0;
        for x in [left as f64 + 0.5, right as f64 - 0.5] {
            for y in [top as f64 + 0.5, bottom as f64 - 0.5] {
                let pos = affine_multiply_add(u, x, v * y) + offset;
                if !pos.is_finite() {
                    return (0, size);
                }
                let (first, last, _) = affine_axis(pos.clamp(0., size as f64), size);
                lo = lo.min(first);
                hi = hi.max(last);
            }
        }
        (lo, hi + 1 - lo)
    };
    let (x, w) = axis(a, b, c, width);
    let (y, h) = axis(d, e, f, height);
    [x, y, w, h]
}

/// Keep the transform and interpolation in full-image coordinates. Translating
/// the floating-point matrix to the crop would change rounding at tile seams.
pub(crate) fn sample_affine_region(
    image: &[[f32; 4]], [width, height]: [usize; 2], [left_offset, top_offset, stride]: [usize; 3],
    [a, b, c, d, e, f]: [f64; 6], [out_width, out_height]: [usize; 2],
    columns: Range<usize>, bottom_start: usize, output: &mut [MaybeUninit<[f32; 4]>],
    mut indices: Option<&mut [MaybeUninit<isize>]>,
) -> usize {
    let rows = output.len() / columns.len();
    let sparse = indices.is_some();
    let mut used = 0;
    // Plain placement, scaling and mirroring use the same pair of horizontal
    // taps on every row. Keep the exact affine rounding and sparse ID order.
    if b == 0.0 && d == 0.0 && rows >= 4 {
        if let Some(ids) = indices.as_deref_mut() {
            let u = |x: usize| affine_multiply_add(a, x as f64 + 0.5, b * 0.5) + c;
            let span = affine_row_span(out_width, 0.0..width as f64, u);
            let first = span.start.max(columns.start);
            let taps = (first..span.end.min(columns.end))
                .map(|x| affine_axis(u(x), width)).collect::<Vec<_>>();
            if taps.is_empty() { return 0; }
            for row in bottom_start..bottom_start + rows {
                let y = (out_height - 1 - row) as f64 + 0.5;
                let v = affine_multiply_add(d, 0.5, e * y) + f;
                if !(0.0..height as f64).contains(&v) { continue; }
                let (top, bottom, dy) = affine_axis(v, height);
                let line = |y| {
                    let start = (y - top_offset) * stride;
                    &image[start..start + stride]
                };
                let (hi, lo) = (line(top), line(bottom));
                for (i, &(left, right, dx)) in taps.iter().enumerate() {
                    let (l, r) = (left - left_offset, right - left_offset);
                    let (p00, p01, p10, p11) = (hi[l], hi[r], lo[l], lo[r]);
                    let sample = |c: usize| affine_channel([p00[c], p01[c], p10[c], p11[c]], dx, dy);
                    let alpha = sample(3);
                    if alpha > 0.0 {
                        ids[used].write((row * out_width + first + i) as isize);
                        output[used].write([sample(0), sample(1), sample(2), alpha]);
                        used += 1;
                    }
                }
            }
            return used;
        }
    }
    for row in 0..rows {
        let bottom_row = bottom_start + row;
        let y = (out_height - 1 - bottom_row) as f64 + 0.5;
        let u = |x: usize| affine_multiply_add(a, x as f64 + 0.5, b * y) + c;
        let v = |x: usize| affine_multiply_add(d, x as f64 + 0.5, e * y) + f;
        let span = if sparse {
            let horizontal = affine_row_span(out_width, 0.0..width as f64, u);
            let vertical = affine_row_span(out_width, 0.0..height as f64, v);
            horizontal.start.max(vertical.start).max(columns.start)..horizontal.end.min(vertical.end).min(columns.end)
        } else {
            columns.clone()
        };
        for x in span {
            let (source_x, source_y) = (u(x), v(x));
            if !(0.0..width as f64).contains(&source_x) || !(0.0..height as f64).contains(&source_y) {
                if !sparse {
                    output[row * columns.len() + x - columns.start].write([0.0; 4]);
                }
                continue;
            }
            let (left, right, dx) = affine_axis(source_x, width);
            let (top, bottom, dy) = affine_axis(source_y, height);
            let pixel = |x, y| image[(y - top_offset) * stride + (x - left_offset)];
            let (p00, p01) = (pixel(left, top), pixel(right, top));
            let (p10, p11) = (pixel(left, bottom), pixel(right, bottom));
            let sample = |channel: usize| {
                affine_channel([p00[channel], p01[channel], p10[channel], p11[channel]], dx, dy)
            };
            let alpha = sample(3);
            if let Some(ids) = indices.as_mut() {
                if alpha > 0.0 {
                    ids[used].write((bottom_row * out_width + x) as isize);
                    output[used].write([sample(0), sample(1), sample(2), alpha]);
                    used += 1;
                }
            } else {
                output[row * columns.len() + x - columns.start].write([sample(0), sample(1), sample(2), alpha]);
            }
        }
    }
    if sparse {
        used
    } else {
        output.len()
    }
}

#[test]
fn scaled_sparse_bands_match_single_rows_in_a_cropped_source() {
    let source: Vec<_> = (0..17 * 11)
        .map(|i| {
            let c = i as f32 / 191.;
            [c, c * c, 1. - c, if i % 9 < 4 { 0. } else { c }]
        })
        .collect();
    for (a, c) in [(1.125, 2.), (-1.125, 20.)] {
        for (e, f) in [(1.125, 1.25), (-1.125, 13.625)] {
            let sample = |start: usize, rows: usize| {
                let mut pixels = vec![MaybeUninit::uninit(); 14 * rows];
                let mut ids = vec![MaybeUninit::uninit(); pixels.len()];
                let used = sample_affine_region(
                    &source, [29, 21], [3, 2, 17], [a, -0., c, 0., e, f],
                    [16, 11], 1..15, start, &mut pixels, Some(&mut ids),
                );
                // The sampler initializes both returned prefixes.
                (0..used).map(|i| unsafe {
                    (ids[i].assume_init(), pixels[i].assume_init().map(f32::to_bits))
                }).collect::<Vec<_>>()
            };
            let rows: Vec<_> = (1..10).flat_map(|row| sample(row, 1)).collect();
            assert!(!rows.is_empty());
            assert_eq!(sample(1, 9), rows);
        }
    }
}

/// Sample a tile of a selection mask in full-canvas coordinates. Missing
/// source pixels are transparent and the canvas edges retain Pillow clamping.
///
/// # Safety
/// Starting at source, each of tile_height rows at the signed byte stride
/// contains tile_width bytes. The tile fits inside the source canvas. The
/// disjoint output holds out_width * out_height bytes. Both canvases have
/// positive dimensions and transformed coordinates are finite.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_affine_mask_v3(
    source: *const u8,
    stride: isize,
    tile: &[usize; 4],
    canvas: &[usize; 2],
    coefficients: *const [f64; 6],
    out_width: usize,
    out_height: usize,
    output: *mut MaybeUninit<u8>,
) {
    let [tile_x, tile_y, tile_width, tile_height] = *tile;
    let [width, height] = *canvas;
    let [a, b, c, d, e, f] = unsafe { *coefficients };
    let output = unsafe { from_raw_parts_mut(output, out_width * out_height) };
    output.fill(MaybeUninit::new(0));
    if tile_width == 0 || tile_height == 0 {
        return;
    }
    let tile_row = |y: usize| unsafe {
        from_raw_parts(source.offset(y as isize * stride), tile_width)
    };
    let rows = (0..tile_height).map(tile_row);
    let [top, bottom, left, right] = alpha_bounds_from_rows(rows, tile_width, tile_height, 1);
    if bottom == 0 {
        return;
    }
    // Bilinear coverage extends half a pixel past the occupied pixel edges.
    let footprint = |start: usize, end: usize, size: usize| {
        (start as f64 - 0.5).max(0.0)..(end as f64 + 0.5).min(size as f64)
    };
    let x_span = footprint(tile_x + left, tile_x + right, width);
    let y_span = footprint(tile_y + top, tile_y + bottom, height);
    let lerp = |first: f64, second: f64, fraction: f64| affine_multiply_add(second - first, fraction, first);
    let full_canvas = tile_width == width && tile_height == height;
    let source_row = |y: usize| {
        if full_canvas {
            return tile_row(y);
        }
        let local = y.wrapping_sub(tile_y);
        if local < tile_height { tile_row(local) } else { &[] }
    };
    let sample_row = |row: &[u8], x: usize| {
        let value = if full_canvas { row[x] } else { row.get(x.wrapping_sub(tile_x)).copied().unwrap_or(0) };
        f64::from(value)
    };
    for (row, destination) in output.chunks_exact_mut(out_width).enumerate() {
        let y = row as f64 + 0.5;
        let u = |x: usize| affine_multiply_add(a, x as f64 + 0.5, b * y) + c;
        let v = |x: usize| affine_multiply_add(d, x as f64 + 0.5, e * y) + f;
        let horizontal = affine_row_span(out_width, x_span.clone(), u);
        let vertical = affine_row_span(out_width, y_span.clone(), v);
        let start = horizontal.start.max(vertical.start);
        let end = horizontal.end.min(vertical.end);
        let Some(span) = destination.get_mut(start..end) else {
            continue;
        };
        for (x, pixel) in (start..end).zip(span) {
            let (left, right, dx) = affine_axis(u(x), width);
            let (top, bottom, dy) = affine_axis(v(x), height);
            let (top, bottom) = (source_row(top), source_row(bottom));
            let upper = lerp(sample_row(top, left), sample_row(top, right), dx);
            let lower = lerp(sample_row(bottom, left), sample_row(bottom, right), dx);
            pixel.write(lerp(upper, lower, dy) as u8);
        }
    }
}

#[repr(C)]
pub struct TextureImage {
    pixels: *const u8,
    strides: [isize; 3],
    width: usize,
    height: usize,
}

impl TextureImage {
    pub(crate) fn is_empty(&self) -> bool {
        self.pixels.is_null()
    }

    unsafe fn read<const C: usize>(&self, y: usize, x: usize) -> [u8; C] {
        let [row, column, channel] = self.strides;
        let pixel = unsafe { self.pixels.offset(y as isize * row + x as isize * column) };
        if channel == 1 {
            unsafe { *pixel.cast::<[u8; C]>() }
        } else {
            std::array::from_fn(|i| unsafe { *pixel.offset(i as isize * channel) })
        }
    }
}

#[repr(C)]
pub struct TextureCoordinates {
    u: GraphSamples,
    v: GraphSamples,
    flip_v: bool,
}

impl TextureCoordinates {
    fn locate<const MODE: u8>(&self, row: usize, image: &TextureImage) -> Option<(TextureAddress, TextureAddress)> {
        Some((texture_axis::<MODE>(&self.u, row, image.width, false)?,
              texture_axis::<MODE>(&self.v, row, image.height, self.flip_v)?))
    }
}

type TextureAddress = (usize, usize, f64);

fn texture_address<const MODE: u8>(source: f64, size: usize) -> Option<TextureAddress> {
    let near = source.floor();
    if !source.is_finite() || MODE == 2 && !(i64::MIN as f64..i64::MAX as f64).contains(&near) {
        // NumPy's integer overflow behavior depends on the platform.
        return None;
    }
    let index = match MODE {
        0 => near as usize,
        1 if near < 0.0 => size - 1,
        1 => near as usize,
        2 => (near as i64).rem_euclid(size as i64) as usize,
        _ => unreachable!(),
    };
    if index >= size { return None; }
    let far = if index + 1 < size { index + 1 } else if MODE == 0 { index } else { 0 };
    Some((index, far, source - near))
}

fn clamped_texel(coordinate: f32, size: usize) -> TextureAddress {
    texture_address::<0>(f64::from(coordinate.clamp(0.0, 1.0) * (size - 1) as f32), size).unwrap()
}

fn texture_axis<const MODE: u8>(axis: &GraphSamples, row: usize, size: usize, flip: bool) -> Option<TextureAddress> {
    // Preserve the input precision for the V flip and the half-texel address.
    macro_rules! address {
        ($kind:ty) => {{
            let coordinate = unsafe { axis.sample::<$kind>(row, 0) };
            let value = if flip { 1.0 - coordinate } else { coordinate };
            f64::from(match MODE {
                0 => value.clamp(0.0, 1.0) * (size - 1) as $kind,
                1 => (value - value.floor()) * size as $kind - 0.5,
                2 => value * size as $kind - 0.5,
                _ => unreachable!(),
            })
        }};
    }
    let source = if axis.kind == 0 { address!(f32) } else { address!(f64) };
    texture_address::<MODE>(source, size)
}

fn sample_texture<const C: usize, const PREMULTIPLY: bool, const OUTPUT: usize>(
    read: impl Fn(usize, usize) -> [u8; C],
    output: &mut [MaybeUninit<[f64; OUTPUT]>], color: &[f32; 256], linear: &[f32; 256],
    locate: impl Fn(usize) -> Option<(TextureAddress, TextureAddress)>,
    finish: impl Fn([f64; C]) -> [f64; OUTPUT],
) -> bool {
    let texel = |pixel: &[u8; C], channel| {
        if C == 4 && channel == 3 {
            linear[pixel[3] as usize]
        } else if PREMULTIPLY {
            color[pixel[channel] as usize] * linear[pixel[3] as usize]
        } else {
            color[pixel[channel] as usize]
        }
    };
    for (i, destination) in output.iter_mut().enumerate() {
        let Some(((x0, x1, x), (y0, y1, y))) = locate(i) else {
            return false;
        };
        let (p00, p01, p10, p11) = (read(y0, x0), read(y0, x1), read(y1, x0), read(y1, x1));
        let pixel = std::array::from_fn(|c| {
            let hi = f64::from(texel(&p00, c)) * (1.0 - x) + f64::from(texel(&p01, c)) * x;
            let lo = f64::from(texel(&p10, c)) * (1.0 - x) + f64::from(texel(&p11, c)) * x;
            hi * (1.0 - y) + lo * y
        });
        destination.write(finish(pixel));
    }
    true
}

pub(crate) fn sample_material_fill<const C: usize>(
    bytes: &[u8], [width, height]: [usize; 2], uv: &[[f64; 2]], repeat: bool, srgb: bool,
) -> Option<Vec<[f64; C]>> {
    assert_eq!(bytes.len(), width * height * C);
    let pixels = bytes.as_chunks::<C>().0;
    let mut output = Vec::with_capacity(uv.len());
    let locate = |coordinate: f64, size: usize| {
        if repeat {
            texture_address::<1>((coordinate - coordinate.floor()) * size as f64 - 0.5, size)
        } else {
            texture_address::<0>(coordinate.clamp(0.0, 1.0) * (size - 1) as f64, size)
        }
    };
    if !sample_texture::<C, false, C>(
        |y, x| pixels[y * width + x], &mut output.spare_capacity_mut()[..uv.len()],
        texture_decode_table(srgb), &LINEAR_BYTES,
        |i| Some((locate(uv[i][0], width)?, locate(uv[i][1], height)?)), |pixel| pixel,
    ) {
        return None;
    }
    // The sampling kernel initialized each of the requested output rows.
    unsafe { output.set_len(uv.len()) };
    Some(output)
}

#[derive(Clone, Copy)]
pub(crate) enum MaterialUv<'a> {
    Narrow(&'a [[f32; 2]]),
    Wide(&'a [[f64; 2]]),
}

// Dense bake UVs repeat the same X coordinates on every row. Check that
// they land exactly on texels before dropping the horizontal interpolation.
// Flipped V need not be integral, even for a native-size mask.
pub(crate) fn sample_grid_mask(
    bytes: &[u8], side: usize, uv: &[[f64; 2]],
) -> Option<Vec<[f64; 1]>> {
    let mut samples = Vec::new();
    visit_grid_mask(bytes, side, uv, false, |_, values| {
        if samples.is_empty() { samples.reserve_exact(uv.len()); }
        samples.extend(values.iter().map(|&v| [v]));
    })?;
    Some(samples)
}

// Apply constant fills in cache-sized slices. Only skip a block if every
// contributing byte is zero, including the neighbour at fractional V.
// Validate all row addresses before calling a visitor that may mutate pixels.
pub(crate) fn visit_grid_mask(
    bytes: &[u8], side: usize, uv: &[[f64; 2]], skip_empty: bool,
    mut visit: impl FnMut(usize, &mut [f64]),
) -> Option<()> {
    let edge = (side.checked_sub(1)?) as f64;
    if bytes.len() != side * side || uv.len() % side != 0
        || uv.get(..side)?.iter().enumerate().any(|(x, p)| p[0] * edge != x as f64)
    {
        return None;
    }
    let addresses = uv.chunks_exact(side)
        .map(|row| texture_address::<0>(row[0][1] * edge, side)).collect::<Option<Vec<_>>>()?;
    const BLOCK: usize = 256;
    let mut samples = [0.; BLOCK];
    for (row, (y0, y1, t)) in addresses.into_iter().enumerate() {
        let top = &bytes[y0 * side..(y0 + 1) * side];
        let bottom = &bytes[y1 * side..(y1 + 1) * side];
        for (i, a) in top.chunks(BLOCK).enumerate() {
            let x = i * BLOCK;
            let b = &bottom[x..x + a.len()];
            let zero = &[0; BLOCK][..a.len()];
            if skip_empty && a == zero && (t == 0. || b == zero) { continue; }
            let dst = &mut samples[..a.len()];
            if t == 0. {
                for (v, &hi) in dst.iter_mut().zip(a) {
                    *v = f64::from(LINEAR_BYTES[hi as usize]);
                }
            } else {
                for ((v, &hi), &lo) in dst.iter_mut().zip(a).zip(b) {
                    *v = f64::from(LINEAR_BYTES[hi as usize]) * (1. - t)
                        + f64::from(LINEAR_BYTES[lo as usize]) * t;
                }
            }
            visit(row * side + x, dst);
        }
    }
    Some(())
}

#[test]
fn sparse_mask_visits_only_populated_spans_and_checks_rows_before_blending() {
    let side = 512;
    let mut pixels = vec![0; side * side];
    pixels[side + 17] = 77;
    let mut uv: Vec<_> = [0.25, 2.].into_iter()
        .flat_map(|y| (0..side).map(move |x| [x as f64 / 511., y / 511.])).collect();
    let mut actual = vec![[0.]; uv.len()];
    let mut blocks = 0;
    visit_grid_mask(&pixels, side, &uv, true, |start, values| {
        blocks += 1;
        for (pixel, &v) in actual[start..].iter_mut().zip(values.iter()) { pixel[0] = v; }
    }).unwrap();
    assert_eq!(blocks, 1);
    assert_eq!(actual, sample_grid_mask(&pixels, side, &uv).unwrap());
    uv[side][1] = f64::NAN;
    assert!(visit_grid_mask(&pixels, side, &uv, true, |_, _| panic!()).is_none());
}

#[test]
fn aligned_mask_rows_are_bit_exact_after_v_flip() {
    let side = 4096;
    let edge = (side - 1) as f64;
    let pixels: Vec<_> = (0..side * side).map(|i| (i % 251) as u8).collect();
    let mut uv: Vec<_> = [0, 1, 999, 2048, 3198, 4094, 4095].into_iter()
        .flat_map(|y| (0..side).map(move |x| [x as f64 / edge, 1. - y as f64 / edge])).collect();
    let expected = sample_material_decal::<1, false>(
        &pixels, [side; 2], MaterialUv::Wide(&uv), false,
    ).unwrap();
    assert_eq!(sample_grid_mask(&pixels, side, &uv).unwrap(), expected);
    uv[1][0] += 1e-10;
    assert!(sample_grid_mask(&pixels, side, &uv).is_none());
}


pub(crate) fn sample_material_decal<const C: usize, const PREMULTIPLY: bool>(
    bytes: &[u8], [width, height]: [usize; 2], uv: MaterialUv<'_>, srgb: bool,
) -> Option<Vec<[f64; C]>> {
    assert_eq!(bytes.len(), width * height * C);
    let pixels = bytes.as_chunks::<C>().0;
    let count = match uv {MaterialUv::Narrow(uv)=>uv.len(),MaterialUv::Wide(uv)=>uv.len()};
    let mut output = Vec::with_capacity(count);
    let locate = |i| match uv {
        MaterialUv::Narrow(uv) => {
            let [u,v] = uv[i];
            Some((clamped_texel(u,width),clamped_texel(v,height)))
        }
        MaterialUv::Wide(uv) => {
            let [u,v] = uv[i];
            let address = |value: f64, size| texture_address::<0>(value.clamp(0.0,1.0) * (size-1) as f64,size);
            Some((address(u,width)?,address(v,height)?))
        }
    };
    if !sample_texture::<C, PREMULTIPLY, C>(
        |y,x| pixels[y * width+x],&mut output.spare_capacity_mut()[..count],
        texture_decode_table(srgb),&LINEAR_BYTES,locate,|pixel|pixel,
    ){
        return None;
    }
    // The shared sampler initialized every output pixel.
    unsafe {output.set_len(count)};
    Some(output)
}

/// Sample 8-bit material texels with clamped, tiled or graph addressing.
/// # Safety
/// Image and coordinate views describe valid element-aligned buffers in their
/// declared stride and precision, including negative strides. Dimensions are
/// positive. Output is disjoint and has count records of 1, 3 or 4 components.
/// Premultiplication requires RGBA.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_texture_v3(
    image: &TextureImage, axes: &TextureCoordinates, count: usize, channels: usize,
    mode: u8, premultiply: bool, srgb: bool, output: *mut f64,
) -> bool {
    let color = texture_decode_table(srgb);
    macro_rules! sample {
        ($channels:literal, $premultiply:literal, $mode:literal, $output:expr) => {{
            let read = |y, x| unsafe { image.read::<$channels>(y, x) };
            sample_texture::<$channels, $premultiply, $channels>(read, $output, color, &LINEAR_BYTES,
                |row| axes.locate::<$mode>(row, image), |pixel| pixel)
        }};
        ($channels:literal, $premultiply:literal) => {{
            let output = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<[f64; $channels]>>(), count) };
            match mode {
                0 => sample!($channels, $premultiply, 0, output),
                1 => sample!($channels, $premultiply, 1, output),
                2 => sample!($channels, $premultiply, 2, output),
                _ => false,
            }
        }};
    }
    match (channels, premultiply) {
        (1, false) => sample!(1, false),
        (3, false) => sample!(3, false),
        (4, false) => sample!(4, false),
        (4, true) => sample!(4, true),
        _ => false,
    }
}

/// Sample an image node's RGBA and linear-light value in a single pass.
///
/// # Safety
/// The source has width * height initialized RGBA texels and positive
/// dimensions. UV describes count aligned pairs in f32 or f64. Output is
/// disjoint and aligned for count records.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_graph_texture_v2(
    image: *const [u8; 4], width: usize, height: usize, uv: &GraphSamples, count: usize,
    srgb: bool, output: *mut MaybeUninit<[f64; 5]>,
) -> bool {
    let (image, output) = unsafe { (from_raw_parts(image, width * height), from_raw_parts_mut(output, count)) };
    let image = GraphImage { bytes: image.as_flattened(), width, height };
    unsafe { image.sample(uv, srgb, output) }
}

// Native graph images can keep opaque grayscale or RGB texels in their
// original layout. External graph descriptors always supply RGBA.
#[derive(Clone, Copy)]
pub(crate) struct GraphImage<'a> {
    pub(crate) bytes: &'a [u8],
    pub(crate) width: usize,
    pub(crate) height: usize,
}

fn graph_texel<const N: usize>(pixel: &[u8; N]) -> [u8; 4] {
    match pixel.as_slice() {
        &[gray] => [gray, gray, gray, 255],
        &[r, g, b] => [r, g, b, 255],
        &[r, g, b, a] => [r, g, b, a],
        _ => unreachable!(),
    }
}

impl GraphImage<'_> {
    fn channels(&self) -> usize {
        let area = self.width * self.height;
        if self.bytes.len() == area { 1 } else if self.bytes.len() == area * 3 { 3 } else { 4 }
    }

    // A power-of-two atlas has exactly representable texel centers. For
    // an integral image-to-atlas ratio, the half-texel shift lands on a
    // single image texel (odd ratio) or four equal taps (even ratio).
    pub(crate) fn sample_grid(
        &self, [width, height]: [i64; 2], indices: &[i64], srgb: bool,
    ) -> Option<Vec<[f64; 5]>> {
        let side = usize::try_from(width).ok()?;
        if width != height || !side.is_power_of_two() || self.width != self.height
            || self.width > 8192 || self.width < side || self.width % side != 0
            || indices.iter().any(|&i| i < 0 || i >= (side * side) as i64)
        {
            return None;
        }
        Some(match self.channels() {
            1 => self.grid_samples::<1>(side, indices, srgb),
            3 => self.grid_samples::<3>(side, indices, srgb),
            _ => self.grid_samples::<4>(side, indices, srgb),
        })
    }

    fn grid_samples<const N: usize>(
        &self, side: usize, indices: &[i64], srgb: bool,
    ) -> Vec<[f64; 5]> {
        let pixels = self.bytes.as_chunks::<N>().0;
        let step = self.width / side;
        let shift = side.trailing_zeros();
        let mask = side - 1;
        let color = texture_decode_table(srgb);
        let decode = |index| {
            let [r, g, b, a] = graph_texel(&pixels[index]);
            [color[r as usize], color[g as usize], color[b as usize], LINEAR_BYTES[a as usize]].map(f64::from)
        };
        let read = |&index: &i64| {
            let index = index as usize;
            let x = (index & mask) * step + (step - 1) / 2;
            let y = (mask - (index >> shift)) * step + (step - 1) / 2;
            let first = y * self.width + x;
            let p00 = decode(first);
            let [r, g, b, a] = if step % 2 != 0 {
                p00
            } else {
                let p01 = decode(first + 1);
                let p10 = decode(first + self.width);
                let p11 = decode(first + self.width + 1);
                std::array::from_fn(|i| {
                    let hi = p00[i] * 0.5 + p01[i] * 0.5;
                    let lo = p10[i] * 0.5 + p11[i] * 0.5;
                    hi * 0.5 + lo * 0.5
                })
            };
            [r, g, b, a, linear_luminance64([r, g, b])]
        };
        indices.iter().map(read).collect()
    }

    pub(crate) fn texel(&self, index: usize) -> [u8; 4] {
        match self.channels() {
            1 => graph_texel(&self.bytes.as_chunks::<1>().0[index]),
            3 => graph_texel(&self.bytes.as_chunks::<3>().0[index]),
            _ => self.bytes.as_chunks::<4>().0[index],
        }
    }

    /// # Safety
    /// The UV descriptor supplies one aligned f32 or f64 pair per output.
    pub(crate) unsafe fn sample(
        &self, uv: &GraphSamples, srgb: bool, output: &mut [MaybeUninit<[f64; 5]>],
    ) -> bool {
        let (width, height) = (self.width, self.height);
        unsafe {
            match self.channels() {
                1 => sample_graph_texture::<1>(self.bytes, width, height, uv, srgb, output),
                3 => sample_graph_texture::<3>(self.bytes, width, height, uv, srgb, output),
                _ => sample_graph_texture::<4>(self.bytes, width, height, uv, srgb, output),
            }
        }
    }
}

unsafe fn sample_graph_texture<const N: usize>(
    bytes: &[u8], width: usize, height: usize,
    uv: &GraphSamples, srgb: bool, output: &mut [MaybeUninit<[f64; 5]>],
) -> bool {
    let pixels = bytes.as_chunks::<N>().0;
    let read = |y: usize, x: usize| pixels[y * width + x];
    let color = texture_decode_table(srgb);
    // Interpolate only the stored channels. Replicate grayscale and add
    // opaque alpha once per result instead of once for each texture tap.
    let finish = |pixel: [f64; N]| {
        let [r, g, b, a] = match pixel.as_slice() {
            &[gray] => [gray, gray, gray, 1.0],
            &[r, g, b] => [r, g, b, 1.0],
            &[r, g, b, a] => [r, g, b, a],
            _ => unreachable!(),
        };
        [r, g, b, a, linear_luminance64([r, g, b])]
    };
    macro_rules! sample {
        ($kind:ty) => {{
            sample_texture::<N, false, 5>(read, output, color, &LINEAR_BYTES, |row| {
                let u = unsafe { uv.sample::<$kind>(row, 0) };
                let v = unsafe { uv.sample::<$kind>(row, 1) };
                // Flip V before the half-texel shift, in the original UV precision.
                let x = u * width as $kind - 0.5;
                let y = (1.0 - v) * height as $kind - 0.5;
                Some((texture_address::<2>(f64::from(x), width)?, texture_address::<2>(f64::from(y), height)?))
            }, finish)
        }};
    }
    if uv.kind == 0 { sample!(f32) } else { sample!(f64) }
}

#[test]
fn aligned_graph_samples_match_center_uvs_for_partial_reversed_and_repeated_tiles() {
    for edge in [8, 16, 24, 32, 128] {
        for channels in [1, 3, 4] {
            let pixels: Vec<_> = (0..edge * edge * channels)
                .map(|i| (i * 73 + (i / edge) * 11) as u8).collect();
            let image = GraphImage { bytes: &pixels, width: edge, height: edge };
            let ids = [15, 14, 1, 0, 63, 63, 59, 9, 34, 54, 16, 32];
            let uv = ids.map(|i| [((i % 8) as f64 + 0.5) / 8., ((i / 8) as f64 + 0.5) / 8.]);
            let coords = GraphSamples {
                samples: uv.as_ptr().cast(), row_stride: 16, channel_stride: 8, kind: 1,
            };
            for srgb in [false, true] {
                let mut expected = [MaybeUninit::uninit(); 12];
                // The UV array contains one aligned f64 pair per output.
                assert!(unsafe { image.sample(&coords, srgb, &mut expected) });
                let actual = image.sample_grid([8; 2], &ids, srgb).unwrap();
                for (pixel, reference) in actual.iter().zip(expected) {
                    assert_eq!(pixel.map(f64::to_bits), unsafe { reference.assume_init() }.map(f64::to_bits));
                }
            }
            assert!(image.sample_grid([8; 2], &[0, 64], true).is_none());
            assert!(image.sample_grid([8; 2], &[0, 1 << 32], true).is_none());
            assert!(image.sample_grid([8; 2], &[0, -1], true).is_none());
            assert!(image.sample_grid([3; 2], &ids, true).is_none());
            assert!(image.sample_grid([8, 16], &ids, true).is_none());
            assert!(image.sample_grid([256; 2], &ids, true).is_none());
        }
    }
}

#[test]
fn compact_graph_images_match_expanded_rgba_at_wrapped_texel_boundaries() {
    let pixels: Vec<_> = (0..35).map(|n| (n * 17) as u8).collect();
    let rgba: Vec<_> = pixels.iter().map(|&v| [v, v, v, 255]).collect();
    let gray = GraphImage { bytes: &pixels, width: 7, height: 5 };
    let full = GraphImage { bytes: rgba.as_flattened(), ..gray };
    let rgb: Vec<_> = pixels.iter().map(|&v| [v, 255 - v, v / 2]).collect();
    let opaque: Vec<_> = rgb.iter().map(|&[r, g, b]| [r, g, b, 255]).collect();
    let compact = GraphImage { bytes: rgb.as_flattened(), ..gray };
    let expanded = GraphImage { bytes: opaque.as_flattened(), ..gray };
    for i in 0..pixels.len() {
        assert_eq!(gray.texel(i), full.texel(i));
        assert_eq!(compact.texel(i), expanded.texel(i));
    }
    const N: usize = 128;
    let mut uv = std::array::from_fn::<_, N, _>(|i| {
        [(i as f64 - 43.9) / 13.37, (i as f64 + 2.7) / -31.11]
    });
    uv[..5].copy_from_slice(&[[0., 0.], [1., 1.], [1.22, -0.47], [0.315, 0.475], [-50.125, 7.99]]);
    let narrow = uv.map(|v| v.map(|f| f as f32));
    for (data, kind, step) in [
        (uv.as_ptr().cast(), 1, 8),
        (narrow.as_ptr().cast(), 0, 4),
    ] {
        let coords = GraphSamples {
            samples: data, row_stride: step * 2, channel_stride: step, kind,
        };
        for srgb in [false, true] {
            let sample = |image: GraphImage<'_>| {
                let mut rows = [MaybeUninit::uninit(); N];
                // Both UV arrays contain N aligned pairs. A successful
                // sample initializes the full output, including luminance.
                assert!(unsafe { image.sample(&coords, srgb, &mut rows) });
                rows.map(|p| unsafe { p.assume_init() }.map(f64::to_bits))
            };
            assert_eq!(sample(gray), sample(full));
            assert_eq!(sample(compact), sample(expanded));
        }
    }
}

unsafe fn sample_document<const C: usize, const MODE: u8>(
    image: &TextureImage, axes: &TextureCoordinates, color: &[f32; 256], linear: &[f32; 256],
    values: &mut [MaybeUninit<[f32; C]>], opacity: &mut [MaybeUninit<f32>],
) -> bool {
    for (i, (value, opacity)) in values.iter_mut().zip(opacity).enumerate() {
        let Some(((x0, x1, x), (y0, y1, y))) = axes.locate::<MODE>(i, image) else {
            return false;
        };
        let read = |y, x| unsafe { image.read::<4>(y, x) };
        let (rgb, alpha) = filter_document::<C>([read(y0, x0), read(y0, x1), read(y1, x0), read(y1, x1)],
                                                x, y, color, linear);
        opacity.write(alpha);
        value.write(rgb);
    }
    true
}

pub(crate) struct DocumentSamples<const C: usize> {
    pub values: Vec<[f32; C]>,
    pub alpha: Vec<f32>,
}

pub(crate) fn sample_material_document<const C: usize>(
    pixels: &[[u8; 4]], [width, height]: [usize; 2], uv: &[[f64; 2]],
    repeat: bool, srgb: bool, flip_v: bool,
) -> Option<DocumentSamples<C>> {
    let color = texture_decode_table(srgb);
    let read = |y, x| pixels[y * width + x];
    let address = |value: f64, size| {
        if repeat {
            texture_address::<1>((value - value.floor()) * size as f64 - 0.5, size)
        } else {
            texture_address::<0>(value.clamp(0.0, 1.0) * (size - 1) as f64, size)
        }
    };
    let mut values = Vec::with_capacity(uv.len());
    let mut alpha = Vec::with_capacity(uv.len());
    for &[u, v] in uv {
        let (x0, x1, x) = address(u, width)?;
        let (y0, y1, y) = address(if flip_v { 1.0 - v } else { v }, height)?;
        let (pixel, opacity) = filter_document(
            [read(y0, x0), read(y0, x1), read(y1, x0), read(y1, x1)],
            x, y, color, &LINEAR_BYTES,
        );
        values.push(pixel);
        alpha.push(opacity);
    }
    Some(DocumentSamples { values, alpha })
}

fn filter_document<const C: usize>(
    taps: [[u8; 4]; 4], x: f64, y: f64, color: &[f32; 256], linear: &[f32; 256],
) -> ([f32; C], f32) {
    let weights = [(1.0 - x) * (1.0 - y), x * (1.0 - y), (1.0 - x) * y, x * y];
    let mut alpha = 0.0_f32;
    let mut premultiplied = [0.0_f32; C];
    for ([r, g, b, a], weight) in taps.into_iter().zip(weights) {
        let weight = f64::from(linear[a as usize]) * weight;
        alpha = (f64::from(alpha) + weight) as f32;
        let [r, g, b] = [r, g, b].map(|c| color[c as usize]);
        let components = if C == 1 { [r * 0.299 + g * 0.587 + b * 0.114, 0.0, 0.0] }
            else { [r, g, b] };
        for (destination, component) in premultiplied.iter_mut().zip(components) {
            *destination = (f64::from(*destination) + f64::from(component) * weight) as f32;
        }
    }
    (if alpha > 0.0 { premultiplied.map(|c| c / alpha) } else { [0.0; C] }, alpha)
}

pub(crate) fn sample_clamped_document_rgba(
    pixels: &[[u8; 4]], [width, height]: [usize; 2], [u, v]: [f32; 2],
    color: &[f32; 256], linear: &[f32; 256],
) -> ([f32; 3], f32) {
    let (x0, x1, x) = clamped_texel(u, width);
    let (y0, y1, y) = clamped_texel(v, height);
    filter_document([pixels[y0 * width + x0], pixels[y0 * width + x1],
        pixels[y1 * width + x0], pixels[y1 * width + x1]], x, y, color, linear)
}

/// Sample drawing-document RGBA through an alpha-weighted filter.
/// # Safety
/// Image and UV views follow the texture sampler's stride requirements.
/// Values and opacity have count disjoint entries with 1 or 3 components per value.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_material_document_v3(
    image: &TextureImage, axes: &TextureCoordinates, count: usize, repeat: bool,
    srgb: bool, values: *mut f32, opacity: *mut f32, scalar: bool,
) -> bool {
    let opacity = unsafe { from_raw_parts_mut(opacity.cast::<MaybeUninit<f32>>(), count) };
    let color = texture_decode_table(srgb);
    macro_rules! sample {
        ($components:literal) => {{
            let values = unsafe { from_raw_parts_mut(values.cast::<MaybeUninit<[f32; $components]>>(), count) };
            unsafe {
                if repeat {
                    sample_document::<$components, 1>(image, axes, color, &LINEAR_BYTES, values, opacity)
                } else {
                    sample_document::<$components, 0>(image, axes, color, &LINEAR_BYTES, values, opacity)
                }
            }
        }};
    }
    if scalar { sample!(1) } else { sample!(3) }
}
