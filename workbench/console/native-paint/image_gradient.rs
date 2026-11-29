//! Gradient fills for image layers and their scalar masks.

use crate::sampling::to_space;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

pub(crate) struct Gradient {
    start: [f64; 2],
    delta: [f64; 2],
    length_squared: f64,
    radial: bool,
}

impl Gradient {
    pub(crate) fn new([x, y, end_x, end_y]: [f64; 4], radial: bool) -> Self {
        let (dx, dy) = (end_x - x, end_y - y);
        Self { start: [x, y], delta: [dx, dy], length_squared: dx * dx + dy * dy, radial }
    }

    pub(crate) fn amount(&self, u: f64, v: f64) -> f32 {
        let (x, y) = (u - self.start[0], v - self.start[1]);
        let t = if self.radial {
            ((x * x + y * y) / self.length_squared).sqrt()
        } else {
            (x * self.delta[0] + y * self.delta[1]) / self.length_squared
        };
        t.clamp(0.0, 1.0) as f32
    }
}

pub(crate) fn texel([_, raster, left, bottom]: [usize; 4], col: usize, row: usize) -> (f64, f64) {
    let raster = raster as f64;
    (
        ((col + left) as f64 + 0.5) / raster,
        1.0 - ((row + bottom) as f64 + 0.5) / raster,
    )
}

#[repr(C)]
pub struct GradientSelection {
    bytes: *const u8,
    width: usize,
    height: usize,
    left: usize,
    bottom: usize,
}

fn selection_weight(selection: &GradientSelection, bytes: &[u8], size: usize, u: f64, v: f64) -> f32 {
    let x = u * size as f64 - 0.5;
    let y = (1.0 - v) * size as f64 - 0.5;
    let (left, bottom) = (x.floor(), y.floor());
    let (fx, fy) = (x - left, y - bottom);
    let (left, bottom) = (left as isize, bottom as isize);
    let mut coverage = 0.0_f32;
    for (dy, wy) in [1.0 - fy, fy].into_iter().enumerate() {
        let row = (bottom + dy as isize - selection.bottom as isize) as usize;
        if row >= selection.height {
            continue;
        }
        for (dx, wx) in [1.0 - fx, fx].into_iter().enumerate() {
            let col = (left + dx as isize - selection.left as isize) as usize;
            if col < selection.width {
                let value = f64::from(bytes[row * selection.width + col]);
                coverage = (f64::from(coverage) + value * wy * wx / 255.0) as f32;
            }
        }
    }
    coverage
}

/// Rasterize a band of premultiplied gradient colors in compositor row order.
///
/// # Safety
/// Grid describes a positive raster and bounds are within its local side.
/// Optional fields may be null. A selection's storage matches its dimensions.
/// Optional weights and independent outputs have one slot per target pixel.
#[no_mangle]
pub unsafe extern "C" fn arachne_image_gradient_v1(
    grid: *const [usize; 4],
    bounds: *const [usize; 4],
    axes: *const [f64; 4],
    radial: bool,
    stops: *const [[f32; 4]; 2],
    transform: *const [f64; 6],
    selection: *const GradientSelection,
    weights: *const f32,
    ids: *mut MaybeUninit<isize>,
    output: *mut MaybeUninit<[f32; 4]>,
) -> usize {
    let (grid, [row0, row1, col0, col1], gradient, [first, last]) = unsafe {
        (*grid, *bounds, Gradient::new(*axes, radial), *stops)
    };
    let count = (row1 - row0) * (col1 - col0);
    let (transform, selection, weights, ids, output) = unsafe {
        (
            transform.as_ref(),
            selection.as_ref().map(|source| {
                (source, from_raw_parts(source.bytes, source.width * source.height))
            }),
            (!weights.is_null()).then(|| from_raw_parts(weights, count)),
            from_raw_parts_mut(ids, count),
            from_raw_parts_mut(output, count),
        )
    };
    let delta = std::array::from_fn::<_, 4, _>(|i| last[i] - first[i]);
    let width = col1 - col0;
    let size = grid[0];
    let mut used = 0;
    for row in row0..row1 {
        for col in col0..col1 {
            let (u, v) = texel(grid, col, row);
            let (u, v) = match transform {
                Some(space) => to_space(u, v, *space),
                None => (u, v),
            };
            let weight = if let Some((source, bytes)) = selection {
                selection_weight(source, bytes, size, u, v)
            } else {
                weights.map_or(1.0, |values| values[(row - row0) * width + col - col0])
            };
            if weight <= 0.0 {
                continue;
            }
            let t = gradient.amount(u, v);
            ids[used].write((row * size + col) as isize);
            output[used].write(std::array::from_fn(|i| (first[i] + delta[i] * t) * weight));
            used += 1;
        }
    }
    used
}

/// Fill mask coverage at the given IDs, optionally borrowing authored UVs and
/// fractional selection weights.
///
/// # Safety
/// Grid describes a positive raster. All non-null arrays have count entries.
/// Initialized output is disjoint from every other buffer. u and v are
/// either both present or both null.
#[no_mangle]
pub unsafe extern "C" fn arachne_mask_gradient_v1(
    grid: *const [usize; 4],
    axes: *const [f64; 4],
    radial: bool,
    base: f32,
    first: f32,
    last: f32,
    ids: *const isize,
    count: usize,
    u: *const f64,
    v: *const f64,
    weights: *const f32,
    output: *mut f32,
) {
    let (grid, gradient, ids, coords, weights, output) = unsafe {
        (
            *grid,
            Gradient::new(*axes, radial),
            from_raw_parts(ids, count),
            (!u.is_null()).then(|| (from_raw_parts(u, count), from_raw_parts(v, count))),
            (!weights.is_null()).then(|| from_raw_parts(weights, count)),
            from_raw_parts_mut(output, count),
        )
    };
    for (i, value) in output.iter_mut().enumerate() {
        if weights.is_some_and(|weights| weights[i] <= 0.0) {
            continue;
        }
        let (u, v) = coords.map_or_else(
            || texel(grid, ids[i] as usize % grid[0], ids[i] as usize / grid[0]),
            |(u, v)| (u[i], v[i]),
        );
        *value = mask_gradient_value(&gradient, (u, v), [base, first, last], weights.map(|w| w[i]));
    }
}

pub(crate) fn mask_gradient_value(gradient: &Gradient, (u, v): (f64, f64), [base, first, last]: [f32; 3], weight: Option<f32>) -> f32 {
    let t = gradient.amount(u, v);
    let fill = (1.0 - t) * first + t * last;
    weight.map_or(fill, |weight| base + (fill - base) * weight)
}
