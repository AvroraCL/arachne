//! Bilinear sampling for editable image transforms and material textures.

use crate::filters::alpha_bounds_from_rows;
use crate::material_ramp::GraphSamples;
use crate::mask::Mask;
use crate::paint_sample::{stage_samples, CloneSamples, PaintFrame};
use crate::transfer::linear_luminance64;
use crate::{Cell, Grid};
use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::ops::Range;
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn sample_axis(coordinate: f64, size: usize) -> (usize, usize, f64) {
    let source = (coordinate * size as f64 - 0.5).clamp(0.0, (size - 1) as f64);
    let near = source as usize;
    (near, (near + 1).min(size - 1), source - near as f64)
}

fn bilinear_pixel(image: &[[f32; 4]], width: usize, height: usize, u: f64, v: f64) -> ([f32; 4], bool) {
    let (x0, x1, x) = sample_axis(u, width);
    let (y0, y1, y) = sample_axis(v, height);
    let lo = &image[y0 * width..(y0 + 1) * width];
    let hi = &image[y1 * width..(y1 + 1) * width];
    let interpolate = |channel: usize| {
        let top = f64::from(lo[x0][channel]) * (1.0 - x) + f64::from(lo[x1][channel]) * x;
        let bottom = f64::from(hi[x0][channel]) * (1.0 - x) + f64::from(hi[x1][channel]) * x;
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
    mut project: impl FnMut(f64, f64) -> Option<(f64, f64)>,
    sample: impl Fn(f64, f64) -> ([f32; 4], bool),
    ids: &mut [MaybeUninit<isize>],
    output: &mut [MaybeUninit<[f32; 4]>],
) -> usize {
    let mut used = 0;
    let raster = frame.raster as f64;
    for row in rows {
        let row_offset = row * frame.size;
        let v = 1.0 - ((row + frame.bottom) as f64 + 0.5) / raster - frame.center_y;
        for col in columns.clone() {
            let u = ((col + frame.left) as f64 + 0.5) / raster - frame.center_x;
            let x = 0.5 + (frame.cosine * u + frame.sine * v) / frame.width;
            let y = 0.5 + (-frame.sine * u + frame.cosine * v) / frame.height;
            let Some((u, v)) = project(x, y) else {
                continue;
            };
            if !(0.0..=1.0).contains(&u) || !(0.0..=1.0).contains(&v) {
                continue;
            }
            let (pixel, keep) = sample(u, v);
            if keep {
                ids[used].write((row_offset + col) as isize);
                output[used].write(pixel);
                used += 1;
            }
        }
    }
    used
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
    let rows = row0..row1;
    let columns = col0..col1;
    match WarpMap::from_packed(parameters, nu, nv) {
        WarpMap::Smooth(grid) => {
            let mut cached = (0, 0);
            let project = |x, y| project_smooth_inverse(&grid, x, y, &mut cached);
            warp_sample_tile(frame, rows, columns, project, sample, ids, output)
        }
        WarpMap::Identity =>
            warp_sample_tile(frame, rows, columns, |u, v| Some((u, v)), sample, ids, output),
        WarpMap::Quad(matrix) => warp_sample_tile(
            frame, rows, columns, |u, v| project_quad(matrix, u, v), sample, ids, output,
        ),
        WarpMap::Mesh(triangles) => warp_sample_tile(
            frame, rows, columns, |u, v| project_mesh(triangles, u, v), sample, ids, output,
        ),
    }
}

type Space = [f64; 6];

pub(crate) fn to_space(u: f64, v: f64, [a, b, d, e, x, y]: Space) -> (f64, f64) {
    let determinant = a * e - b * d;
    (
        (e * (u - x) - d * (v - y)) / determinant,
        (-b * (u - x) + a * (v - y)) / determinant,
    )
}

fn from_space(u: f64, v: f64, [a, b, d, e, x, y]: Space) -> (f64, f64) {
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

/// Map a tile to the canvas coordinates in which its mask edit was authored.
///
/// # Safety
/// Grid has positive side and raster sizes, IDs and disjoint outputs have
/// count slots, current and authored each have six doubles. Steps contain
/// finite invertible spaces and packed warp parameters as in image sampling.
/// All buffers remain live for the call.
#[no_mangle]
pub unsafe extern "C" fn arachne_map_warped_mask_v1(
    grid: *const [usize; 4],
    ids: *const isize,
    count: usize,
    current: *const Space,
    authored: *const Space,
    steps: *const MaskWarpStep,
    step_count: usize,
    output_u: *mut f64,
    output_v: *mut f64,
) {
    let (grid, current, authored, ids, steps, us, vs) = unsafe {
        (
            *grid,
            *current,
            *authored,
            from_raw_parts(ids, count),
            from_raw_parts(steps, step_count),
            from_raw_parts_mut(output_u, count),
            from_raw_parts_mut(output_v, count),
        )
    };
    unsafe {
        mask_coordinates(grid, current, authored, ids, steps, |i, coords| {
            (us[i], vs[i]) = coords;
        });
    }
}

/// Replay the authored sparse mask on the destination after mapping each
/// query into the mask's original raster.
///
/// # Safety
/// The destination inputs follow arachne_map_warped_mask_v1. The sorted
/// source buffers contain mask_len entries and the initialized output
/// contains count entries, disjoint from every input.
#[no_mangle]
pub unsafe extern "C" fn arachne_replay_warped_mask_v1(
    grid: *const [usize; 4],
    ids: *const isize,
    count: usize,
    current: *const Space,
    authored: *const Space,
    steps: *const MaskWarpStep,
    step_count: usize,
    source_grid: *const [usize; 4],
    mask_ids: *const i32,
    alpha: *const f32,
    value: *const f32,
    mask_len: usize,
    output: *mut f32,
) {
    let (grid, current, authored, ids, steps, source_grid, mask, output) = unsafe {
        (
            *grid,
            *current,
            *authored,
            from_raw_parts(ids, count),
            from_raw_parts(steps, step_count),
            *source_grid,
            Mask {
                ids: from_raw_parts(mask_ids, mask_len),
                alpha: from_raw_parts(alpha, mask_len),
                value: from_raw_parts(value, mask_len),
            },
            from_raw_parts_mut(output, count),
        )
    };
    // Keep the coordinate math and sparse reads in short runs. This fits
    // the scratch coordinates in the cache without interleaving both loops.
    const BLOCK: usize = 1024;
    let mut coords = [(0.0, 0.0); BLOCK];
    let mut cursors = [[0; 2]; 2];
    for (ids, output) in ids.chunks(BLOCK).zip(output.chunks_mut(BLOCK)) {
        unsafe {
            mask_coordinates(grid, current, authored, ids, steps, |i, point| {
                coords[i] = point;
            });
        }
        for (base, &point) in output.iter_mut().zip(&coords) {
            let (alpha, value) = mask.sample(source_grid, point, &mut cursors);
            *base = *base * (1.0 - alpha) + value;
        }
    }
}

// The warp descriptors borrow the same packed coefficient storage as the
// exported functions that validate their lifetime.
#[inline]
unsafe fn mask_coordinates(
    [size, raster, left, bottom]: [usize; 4],
    current: Space,
    authored: Space,
    ids: &[isize],
    steps: &[MaskWarpStep],
    mut consume: impl FnMut(usize, (f64, f64)),
) {
    let mut maps: Vec<_> = steps
        .iter()
        .rev()
        .map(|step| unsafe {
            (step, step.inverse.borrow(), step.forward.borrow(), (0, 0), (0, 0))
        })
        .collect();
    let size = size as isize;
    let raster = raster as f64;
    for (i, id) in ids.iter().enumerate() {
        let u = ((id.rem_euclid(size) + left as isize) as f64 + 0.5) / raster;
        let v = 1.0 - ((id.div_euclid(size) + bottom as isize) as f64 + 0.5) / raster;
        let (mut u, mut v) = to_space(u, v, current);
        for (step, inverse, forward, inverse_cell, forward_cell) in &mut maps {
            let (x, y) = from_space(u, v, step.frame);
            let (x, y) = to_space(x, y, step.placement);
            let Some((x, y)) = inverse.project(x, y, true, inverse_cell) else {
                continue;
            };
            if !(-1e-9..=1.0 + 1e-9).contains(&x) || !(-1e-9..=1.0 + 1e-9).contains(&y) {
                continue;
            }
            if let Some((x, y)) = forward.project(x, y, false, forward_cell) {
                let (x, y) = from_space(x, y, step.placement);
                (u, v) = to_space(x, y, step.frame);
            }
        }
        consume(i, from_space(u, v, authored));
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
#[derive(Clone, Copy)]
pub struct RepairImage {
    pixels: *const u8,
    pitch: isize,
    width: usize,
    height: usize,
    decode: *const [f32; 256],
}

fn healing_color(source: &RepairImage, backdrop: &RepairImage, offset: &[f64; 2], u: f64, v: f64) -> (f32, [f32; 3]) {
    let [r, g, b, opacity] = source.premultiplied(u + offset[0], v + offset[1]);
    let weight = opacity.min(backdrop.alpha(u, v));
    let rgb = if opacity > 0.0 { [r / opacity, g / opacity, b / opacity] } else { [0.0; 3] };
    (weight, rgb)
}

impl RepairImage {
    fn pixel(&self, row: usize, col: usize) -> [u8; 4] {
        // The entry point borrows the frozen buffer for the whole operation.
        unsafe { *self.pixels.offset(row as isize * self.pitch).cast::<[u8; 4]>().add(col) }
    }

    fn rgb(&self, rgb: [u8; 3]) -> [f32; 3] {
        let decode = unsafe { &*self.decode };
        rgb.map(|c| decode[c as usize])
    }

    fn sample<const N: usize>(
        &self, u: f64, v: f64, convert: impl Fn([u8; 4]) -> [f32; N],
    ) -> [f32; N] {
        // Preserve the pair of complements used by the top-down Python snapshot.
        let y = (1.0 - (1.0 - v)) * self.height as f64 - 0.5;
        sample_transparent(u * self.width as f64 - 0.5, y, self.width, self.height, |row, col| {
            convert(self.pixel(row, col))
        })
    }

    fn premultiplied(&self, u: f64, v: f64) -> [f32; 4] {
        self.sample(u, v, |[r, g, b, a]| {
            let alpha = f32::from(a) / 255.0;
            let [r, g, b] = self.rgb([r, g, b]);
            [r * alpha, g * alpha, b * alpha, alpha]
        })
    }

    fn alpha(&self, u: f64, v: f64) -> f32 {
        let [alpha] = self.sample(u, v, |pixel| [f32::from(pixel[3]) / 255.0]);
        alpha
    }
}

/// Sample a frozen clone or healing source with transparent edges.
///
/// # Safety
/// The source points to an image with the specified dimensions and signed
/// row pitch in bytes. A null decoding table selects premultiplied float32
/// pixels. Otherwise each pixel contains four u8 components and the table
/// has 256 initialized float32 values. Each coordinate and output array
/// contains count elements. The output is disjoint from all inputs.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_clone_source_v1(
    source: *const u8, pitch: isize, width: usize, height: usize,
    u: *const f64, v: *const f64, count: usize, decode: *const [f32; 256],
    output: *mut MaybeUninit<[f32; 4]>,
) {
    let (u, v, output) = unsafe {
        (from_raw_parts(u, count), from_raw_parts(v, count), from_raw_parts_mut(output, count))
    };
    if !decode.is_null() {
        let source = RepairImage { pixels: source, pitch, width, height, decode };
        for ((&u, &v), pixel) in u.iter().zip(v).zip(output) {
            pixel.write(source.premultiplied(u, v));
        }
    } else {
        for ((&u, &v), pixel) in u.iter().zip(v).zip(output) {
            let y = (1.0 - v) * height as f64 - 0.5;
            pixel.write(sample_transparent(u * width as f64 - 0.5, y, width, height, |row, col| {
                unsafe { *source.offset(row as isize * pitch).cast::<[f32; 4]>().add(col) }
            }));
        }
    }
}

/// Sample a healing source and apply the stroke's local tone correction.
///
/// # Safety
/// Both descriptors hold packed RGBA rows and 256 aligned decoding values.
/// Coordinates and both non-overlapping outputs have count entries. The
/// correction contains three floats and the color output three floats per
/// pixel, both f64 when wide is true and f32 otherwise. Alpha is always f32.
#[no_mangle]
pub unsafe extern "C" fn arachne_heal_tone_v1(
    source: &RepairImage, backdrop: &RepairImage, offset: &[f64; 2], correction: *const c_void,
    wide: bool, u: *const f64, v: *const f64, count: usize,
    alpha: *mut MaybeUninit<f32>, color: *mut c_void,
) {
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
                let (weight, rgb) = healing_color(source, backdrop, offset, u, v);
                alpha.write(weight);
                color.write([0, 1, 2].map(|i| {
                    (rgb[i] as $storage + correction[i]).clamp(0.0, 1.0) * weight as $storage
                }));
            }
        }};
    }
    if wide { heal!(f64) } else { heal!(f32) }
}

/// # Safety
/// Both images and their tables are initialized. Stamps has len initialized
/// UV pairs. The output is writable when the ring has a usable pixel pair.
#[no_mangle]
pub unsafe extern "C" fn arachne_healing_correction_v1(
    source: &RepairImage,
    backdrop: &RepairImage,
    offset: &[f64; 2],
    radius: f64,
    stamps: *const [f64; 2],
    len: usize,
    output: &mut MaybeUninit<[f32; 3]>,
) -> bool {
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
/// Image descriptors borrow initialized pixels and tables. Targets and
/// coverage contain count values. Output arrays have count writable slots.
/// A null correction selects the legacy f64 color path; otherwise output
/// color holds f32 and correction points to three f32 values.
#[no_mangle]
pub unsafe extern "C" fn arachne_stage_heal_v1(
    source: &RepairImage,
    backdrop: &RepairImage,
    frame: &PaintFrame,
    offset: &[f64; 2],
    correction: *const [f32; 3],
    targets: *const i32,
    coverage: *const f32,
    count: usize,
    output: &CloneSamples,
) -> usize {
    if let Some(correction) = unsafe { correction.as_ref() } {
        unsafe { stage_samples(frame, targets, coverage, count, output, |u, v, coverage| {
            let (alpha, rgb) = healing_color(source, backdrop, offset, u, v);
            (alpha > 0.0).then(|| (alpha * coverage, [0, 1, 2].map(|i| {
                ((rgb[i] + correction[i]).clamp(0.0, 1.0) * alpha) * coverage
            })))
        }) }
    } else {
        unsafe { stage_samples(frame, targets, coverage, count, output, |u, v, coverage| {
            let (alpha, rgb) = healing_color(source, backdrop, offset, u, v);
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

struct SpotRepair<'a> {
    image: RepairImage,
    occupied: SpotMask<'a>,
    mask_width: usize,
    mask_height: usize,
}

impl SpotRepair<'_> {
    fn neighbor(&self, [u, v]: [f64; 2], [dx, dy]: [f64; 2]) -> Option<([f32; 3], f32)> {
        for step in [1.0, 1.5, 2.25, 3.5, 5.0] {
            let x = u + dx * step;
            let y = v + dy * step;
            let col = (x * self.mask_width as f64).floor() as isize;
            let row = ((1.0 - y) * self.mask_height as f64).floor() as isize;
            if !(0..self.mask_width as isize).contains(&col) || !(0..self.mask_height as isize).contains(&row)
                || self.occupied.contains(row as usize * self.mask_width + col as usize)
            {
                continue;
            }
            let col = ((x * self.image.width as f64).floor() as usize).min(self.image.width - 1);
            let row = ((y * self.image.height as f64).floor() as usize).min(self.image.height - 1);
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
/// dimensions. The image has four initialized bytes per pixel and supports
/// the signed row pitch. Occupied contains one byte per mask pixel. The
/// coordinate and output arrays have count elements and the outputs are
/// aligned and disjoint from each other and from every input.
#[no_mangle]
pub unsafe extern "C" fn arachne_spot_repair_v1(
    image: *const u8, pitch: isize, width: usize, height: usize, decode: &[f32; 256],
    occupied: *const u8, mask_width: usize, mask_height: usize, radius: f64,
    u: *const f64, v: *const f64, count: usize,
    alpha: *mut MaybeUninit<f32>, color: *mut MaybeUninit<[f32; 3]>,
) {
    let occupied = unsafe { from_raw_parts(occupied, mask_width * mask_height) };
    let image = RepairImage { pixels: image, pitch, width, height, decode };
    let source = SpotRepair { image, occupied: SpotMask::Bytes(occupied), mask_width, mask_height };
    let (u, v, alpha, color) = unsafe {
        (from_raw_parts(u, count), from_raw_parts(v, count),
         from_raw_parts_mut(alpha, count), from_raw_parts_mut(color, count))
    };
    for ((&u, &v), (alpha, color)) in u.iter().zip(v).zip(alpha.iter_mut().zip(color)) {
        let (weight, premult) = source.repair(u, v, radius);
        alpha.write(weight);
        color.write(premult);
    }
}

/// # Safety
/// The image descriptor and its decoding table are initialized. Frame
/// determines the mask dimensions. The occupied IDs are valid mask
/// indices. Targets, coverage and outputs have count entries. Output uses f32.
#[no_mangle]
pub unsafe extern "C" fn arachne_stage_spot_repair_v1(
    image: &RepairImage,
    frame: &PaintFrame,
    radius: f64,
    occupied_ids: *const i32,
    occupied_len: usize,
    targets: *const i32,
    coverage: *const f32,
    count: usize,
    output: &CloneSamples,
) -> usize {
    let (mask_width, mask_height) = (frame.width, frame.height);
    let occupied_ids = unsafe { from_raw_parts(occupied_ids, occupied_len) };
    let mut mask = vec![0_u64; (mask_width * mask_height).div_ceil(64)];
    for &id in occupied_ids {
        let i = id as usize;
        mask[i / 64] |= 1 << (i % 64);
    }
    let source = SpotRepair { image: *image, occupied: SpotMask::Bits(&mask), mask_width, mask_height };
    unsafe { stage_samples(frame, targets, coverage, count, output, |u, v, coverage| {
        let (alpha, color) = source.repair(u, v, radius);
        (alpha > 0.0).then(|| (alpha * coverage, color.map(|value| value * coverage)))
    }) }
}

fn affine_axis(center: f64, size: usize) -> (usize, usize, f64) {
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

fn affine_row_span(width: usize, span: Range<f64>, coordinate: impl Fn(usize) -> f64) -> Range<usize> {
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
fn affine_multiply_add(value: f64, scale: f64, offset: f64) -> f64 {
    // Match the packaged Pillow wheel: Apple Clang contracts these operations
    // on arm64. Windows x64 MSVC uses separate operations under /fp:precise.
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        value.mul_add(scale, offset)
    } else {
        value * scale + offset
    }
}

fn affine_channel([p00, p01, p10, p11]: [f32; 4], dx: f64, dy: f64) -> f32 {
    // Take horizontal differences at source precision before the f64 lerps.
    let hi = affine_multiply_add(f64::from(p01 - p00), dx, f64::from(p00));
    let lo = affine_multiply_add(f64::from(p11 - p10), dx, f64::from(p10));
    affine_multiply_add(lo - hi, dy, hi) as f32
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
    let mut indices = (!indices.is_null()).then(|| unsafe { from_raw_parts_mut(indices, output.len()) });
    let sparse = indices.is_some();
    let mut used = 0;
    for row in 0..rows {
        let bottom_row = bottom_start + row;
        let y = (out_height - 1 - bottom_row) as f64 + 0.5;
        let u = |x: usize| affine_multiply_add(a, x as f64 + 0.5, b * y) + c;
        let v = |x: usize| affine_multiply_add(d, x as f64 + 0.5, e * y) + f;
        let span = if sparse {
            let horizontal = affine_row_span(out_width, 0.0..width as f64, u);
            let vertical = affine_row_span(out_width, 0.0..height as f64, v);
            horizontal.start.max(vertical.start)..horizontal.end.min(vertical.end)
        } else {
            0..out_width
        };
        for x in span {
            let (source_x, source_y) = (u(x), v(x));
            if !(0.0..width as f64).contains(&source_x) || !(0.0..height as f64).contains(&source_y) {
                if !sparse {
                    output[row * out_width + x].write([0.0; 4]);
                }
                continue;
            }
            let (left, right, dx) = affine_axis(source_x, width);
            let (top, bottom, dy) = affine_axis(source_y, height);
            let (p00, p01) = (image[top * width + left], image[top * width + right]);
            let (p10, p11) = (image[bottom * width + left], image[bottom * width + right]);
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
                output[row * out_width + x].write([sample(0), sample(1), sample(2), alpha]);
            }
        }
    }
    if sparse {
        used
    } else {
        output.len()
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

#[derive(Clone, Copy)]
enum TextureAxis<'a> {
    Single(&'a [f32]),
    Double(&'a [f64]),
}

type TextureAddress = (usize, usize, f64);

fn texture_address<const MODE: u8>(source: f64, size: usize) -> Option<TextureAddress> {
    let near = source.floor();
    if MODE == 2 && !(i64::MIN as f64..i64::MAX as f64).contains(&near) {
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
    let far = if index + 1 < size { index + 1 } else if MODE == 0 { index } else { 0 };
    Some((index, far, source - near))
}

fn clamped_texel(coordinate: f32, size: usize) -> TextureAddress {
    texture_address::<0>(f64::from(coordinate.clamp(0.0, 1.0) * (size - 1) as f32), size).unwrap()
}

impl<'a> TextureAxis<'a> {
    unsafe fn borrow(data: *const c_void, count: usize, double: bool) -> Self {
        if double {
            Self::Double(unsafe { from_raw_parts(data.cast::<f64>(), count) })
        } else {
            Self::Single(unsafe { from_raw_parts(data.cast::<f32>(), count) })
        }
    }

    fn texels<const MODE: u8>(self, i: usize, size: usize) -> Option<TextureAddress> {
        // Widen only after applying the addressing transform. Direct and
        // graph textures both accept f32 coordinates, but interpolate in f64.
        macro_rules! scale {
            ($coordinate:expr, $kind:ty) => {
                match MODE {
                    0 => $coordinate.clamp(0.0, 1.0) * (size - 1) as $kind,
                    1 => ($coordinate - $coordinate.floor()) * size as $kind - 0.5,
                    2 => $coordinate * size as $kind - 0.5,
                    _ => unreachable!(),
                }
            };
        }
        let source = match self {
            Self::Single(values) => f64::from(scale!(values[i], f32)),
            Self::Double(values) => scale!(values[i], f64),
        };
        texture_address::<MODE>(source, size)
    }
}

fn sample_texture<const C: usize, const PREMULTIPLY: bool, const OUTPUT: usize>(
    pixels: &[[u8; C]], width: usize,
    output: &mut [MaybeUninit<[f64; OUTPUT]>], color: &[f32; 256], linear: &[f32; 256],
    locate: impl Fn(usize) -> (Option<TextureAddress>, Option<TextureAddress>),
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
        let (Some((x0, x1, x)), Some((y0, y1, y))) = locate(i) else {
            return false;
        };
        let top = &pixels[y0 * width..(y0 + 1) * width];
        let bottom = &pixels[y1 * width..(y1 + 1) * width];
        let pixel = std::array::from_fn(|c| {
            let hi = f64::from(texel(&top[x0], c)) * (1.0 - x) + f64::from(texel(&top[x1], c)) * x;
            let lo = f64::from(texel(&bottom[x0], c)) * (1.0 - x) + f64::from(texel(&bottom[x1], c)) * x;
            hi * (1.0 - y) + lo * y
        });
        destination.write(finish(pixel));
    }
    true
}

/// Sample an 8-bit material texture in one batch. Modes are clamped UV,
/// modulo-first tiled UV, and the graph's direct half-texel addressing.
/// Returns false when graph coordinates exceed its integer address range.
/// # Safety
/// Pixels contain width * height initialized records with channels in
/// {1, 3, 4}. Width and height are positive. Both coordinate buffers hold
/// count finite values of the specified precision. Output covers count
/// writable records of f64 with no overlap. The lookup tables contain
/// 256 floats each. Premultiplication is valid only for RGBA.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_texture_v1(
    image: *const u8, width: usize, height: usize, channels: usize,
    u: *const c_void, v: *const c_void, count: usize, coordinate_precision: u8,
    mode: u8, premultiply: bool, color: *const [f32; 256], linear: *const [f32; 256],
    output: *mut f64,
) -> bool {
    let (u, v, color, linear) = unsafe {
        (TextureAxis::borrow(u, count, coordinate_precision & 1 != 0),
         TextureAxis::borrow(v, count, coordinate_precision & 2 != 0),
         &*color, &*linear)
    };
    macro_rules! sample {
        ($channels:literal, $premultiply:literal, $mode:literal, $image:expr, $output:expr) => {{
            sample_texture::<$channels, $premultiply, $channels>($image, width, $output, color, linear,
                |i| (u.texels::<$mode>(i, width), v.texels::<$mode>(i, height)), |pixel| pixel)
        }};
        ($channels:literal, $premultiply:literal) => {{
            let (image, output) = unsafe {
                (from_raw_parts(image.cast::<[u8; $channels]>(), width * height),
                 from_raw_parts_mut(output.cast::<MaybeUninit<[f64; $channels]>>(), count))
            };
            match mode {
                0 => sample!($channels, $premultiply, 0, image, output),
                1 => sample!($channels, $premultiply, 1, image, output),
                2 => sample!($channels, $premultiply, 2, image, output),
                _ => unreachable!(),
            }
        }};
    }
    match (channels, premultiply) {
        (1, false) => sample!(1, false),
        (3, false) => sample!(3, false),
        (4, false) => sample!(4, false),
        (4, true) => sample!(4, true),
        _ => unreachable!(),
    }
}

/// Sample an image node's RGBA and linear-light value in a single pass.
///
/// # Safety
/// The source has width * height initialized RGBA texels and positive
/// dimensions. UV describes count aligned pairs in f32 or f64. Output is
/// disjoint and aligned for count records, and both tables have 256 entries.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_graph_texture_v1(
    image: *const [u8; 4], width: usize, height: usize, uv: &GraphSamples, count: usize,
    color: &[f32; 256], linear: &[f32; 256], output: *mut MaybeUninit<[f64; 5]>,
) -> bool {
    let (image, output) = unsafe { (from_raw_parts(image, width * height), from_raw_parts_mut(output, count)) };
    let finish = |[r, g, b, a]: [f64; 4]| [r, g, b, a, linear_luminance64([r, g, b])];
    macro_rules! sample {
        ($kind:ty) => {{
            sample_texture::<4, false, 5>(image, width, output, color, linear, |row| {
                let u = unsafe { uv.sample::<$kind>(row, 0) };
                let v = unsafe { uv.sample::<$kind>(row, 1) };
                // Flip V before the half-texel shift, in the original UV precision.
                let x = u * width as $kind - 0.5;
                let y = (1.0 - v) * height as $kind - 0.5;
                (texture_address::<2>(f64::from(x), width), texture_address::<2>(f64::from(y), height))
            }, finish)
        }};
    }
    if uv.kind == 0 { sample!(f32) } else { sample!(f64) }
}

unsafe fn sample_document<const C: usize, const MODE: u8>(
    image: *const u8, pitch: isize, width: usize, height: usize, u: TextureAxis, v: TextureAxis,
    color: &[f32; 256], linear: &[f32; 256],
    values: &mut [MaybeUninit<[f32; C]>], opacity: &mut [MaybeUninit<f32>],
) {
    for (i, (value, opacity)) in values.iter_mut().zip(opacity).enumerate() {
        let (x0, x1, x) = u.texels::<MODE>(i, width).unwrap();
        let (y0, y1, y) = v.texels::<MODE>(i, height).unwrap();
        // Cropped or reversed documents can have physical rows wider than
        // the logical bounds. Only borrow the active pixels of each row.
        let row = |y| unsafe { from_raw_parts(image.offset(y as isize * pitch).cast::<[u8; 4]>(), width) };
        let (top, bottom) = (row(y0), row(y1));
        let (rgb, alpha) = filter_document::<C>([top[x0], top[x1], bottom[x0], bottom[x1]], x, y, color, linear);
        opacity.write(alpha);
        value.write(rgb);
    }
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

/// Sample straight drawing-document RGBA through an alpha-weighted filter.
/// # Safety
/// Image points to the first logical row. Each later row is offset by
/// pitch bytes and has width initialized RGBA pixels. Dimensions are positive.
/// UVs contain count finite coordinates each. The color and linear
/// tables contain 256 floats. Values and opacity each have count
/// independent slots, with 1 or 3 components per value.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_material_document_v1(
    image: *const u8, pitch: isize, width: usize, height: usize,
    u: *const c_void, v: *const c_void, count: usize, coordinate_precision: u8, repeat: bool,
    color: *const [f32; 256], linear: *const [f32; 256],
    values: *mut f32, opacity: *mut f32, scalar: bool,
) {
    let (u, v, color, linear, opacity) = unsafe {
        (TextureAxis::borrow(u, count, coordinate_precision & 1 != 0),
         TextureAxis::borrow(v, count, coordinate_precision & 2 != 0), &*color, &*linear,
         from_raw_parts_mut(opacity.cast::<MaybeUninit<f32>>(), count))
    };
    macro_rules! sample {
        ($components:literal) => {{
            let values = unsafe {
                from_raw_parts_mut(values.cast::<MaybeUninit<[f32; $components]>>(), count)
            };
            unsafe {
                if repeat {
                    sample_document::<$components, 1>(image, pitch, width, height, u, v, color, linear, values, opacity);
                } else {
                    sample_document::<$components, 0>(image, pitch, width, height, u, v, color, linear, values, opacity);
                }
            }
        }};
    }
    if scalar { sample!(1); } else { sample!(3); }
}
