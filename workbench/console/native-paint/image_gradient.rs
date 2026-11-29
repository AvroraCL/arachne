//! Gradient fills for image layers and their scalar masks.

use crate::sampling::{from_space, to_space};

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
        Self {
            start: [x, y],
            delta: [dx, dy],
            length_squared: dx * dx + dy * dy,
            radial,
        }
    }

    fn amount(&self, u: f64, v: f64) -> f32 {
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
    window: [usize; 4],
    weighted: bool,
}

struct Clip<'a> {
    bytes: Option<&'a [u8]>,
    window: [usize; 4],
    weighted: bool,
}

impl Clip<'_> {
    fn alpha_byte(&self, row: Option<&[u8]>, column: usize) -> u8 {
        row.map_or(255, |bytes| {
            let byte = bytes[column];
            if self.weighted {
                byte
            } else {
                255 * u8::from(byte != 0)
            }
        })
    }

    fn coverage(&self, col: usize, row: usize) -> u8 {
        let [left, right, bottom, top] = self.window;
        if !(left..right).contains(&col) || !(bottom..top).contains(&row) {
            return 0;
        }
        let width = right - left;
        let offset = (row - bottom) * width;
        self.alpha_byte(
            self.bytes.map(|bytes| &bytes[offset..offset + width]),
            col - left,
        )
    }

    fn interpolated(&self, size: usize, u: f64, v: f64) -> f32 {
        let x = u * size as f64 - 0.5;
        let y = (1.0 - v) * size as f64 - 0.5;
        let (left, bottom) = (x.floor(), y.floor());
        let (fx, fy) = (x - left, y - bottom);
        let [x0, x1, y0, y1] = self.window;
        let (width, height) = (x1 - x0, y1 - y0);
        let (left, bottom) = (left as isize - x0 as isize, bottom as isize - y0 as isize);
        let mut coverage = 0.0_f32;
        for (dy, wy) in [1.0 - fy, fy].into_iter().enumerate() {
            let row = (bottom + dy as isize) as usize;
            if row >= height {
                continue;
            }
            let offset = row * width;
            let bytes = self.bytes.map(|bytes| &bytes[offset..offset + width]);
            for (dx, wx) in [1.0 - fx, fx].into_iter().enumerate() {
                let col = (left + dx as isize) as usize;
                if col < width {
                    let value = f64::from(self.alpha_byte(bytes, col));
                    coverage = (f64::from(coverage) + value * wy * wx / 255.0) as f32;
                }
            }
        }
        coverage
    }
}

/// Project the authored clipping rectangle and its bilinear support on the
/// destination window. A null clip requests the full raster.
/// # Safety
/// Any non-null clip and transform reference initialized arrays.
#[no_mangle]
pub unsafe extern "C" fn arachne_image_gradient_bounds_v1(
    side: usize,
    authored: *const [usize; 4],
    transform: *const [f64; 6],
    bounds: &mut [usize; 4],
) {
    let Some(&[bottom, top, left, right]) = (unsafe { authored.as_ref() }) else {
        *bounds = [0, side, 0, side];
        return;
    };
    let Some(space) = (unsafe { transform.as_ref() }) else {
        *bounds = [bottom, top, left, right];
        return;
    };
    let scale = side as f64;
    let mut extent = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for u in [(left as f64 - 0.5) / scale, (right as f64 + 0.5) / scale] {
        for v in [
            1.0 - (top as f64 + 0.5) / scale,
            1.0 - (bottom as f64 - 0.5) / scale,
        ] {
            let (x, y) = from_space(u, v, *space);
            extent[0] = extent[0].min(x);
            extent[1] = extent[1].min(y);
            extent[2] = extent[2].max(x);
            extent[3] = extent[3].max(y);
        }
    }
    let lower = |edge: f64| (edge * scale).floor().clamp(0.0, scale) as usize;
    let upper = |edge: f64| (edge * scale).ceil().clamp(0.0, scale) as usize;
    *bounds = [
        lower(1.0 - extent[3]),
        upper(1.0 - extent[1]),
        lower(extent[0]),
        upper(extent[2]),
    ];
}

/// Rasterize a band of premultiplied gradient colors in compositor row order.
///
/// # Safety
/// Grid describes a positive raster and bounds are within its local side.
/// Optional fields may be null. A selection's storage matches its dimensions.
/// Output arrays have one slot per target pixel and are independent.
#[no_mangle]
pub unsafe extern "C" fn arachne_image_gradient_v2(
    grid: *const [usize; 4],
    bounds: *const [usize; 4],
    axes: *const [f64; 4],
    radial: bool,
    stops: *const [[f32; 4]; 2],
    transform: *const [f64; 6],
    selection: *const GradientSelection,
    ids: *mut MaybeUninit<isize>,
    output: *mut MaybeUninit<[f32; 4]>,
) -> usize {
    let (grid, [row0, row1, col0, col1], gradient, [first, last]) =
        unsafe { (*grid, *bounds, Gradient::new(*axes, radial), *stops) };
    let count = (row1 - row0) * (col1 - col0);
    let (transform, selection, ids, output) = unsafe {
        (
            transform.as_ref(),
            selection.as_ref().map(|source| {
                let [left, right, bottom, top] = source.window;
                Clip {
                    bytes: (!source.bytes.is_null())
                        .then(|| from_raw_parts(source.bytes, (right - left) * (top - bottom))),
                    window: source.window,
                    weighted: source.weighted,
                }
            }),
            from_raw_parts_mut(ids, count),
            from_raw_parts_mut(output, count),
        )
    };
    let premultiply = |[r, g, b, a]: [f32; 4]| [r * a, g * a, b * a, a];
    let first = premultiply(first);
    let last = premultiply(last);
    let delta = std::array::from_fn::<_, 4, _>(|i| last[i] - first[i]);
    let size = grid[0];
    let mut used = 0;
    for row in row0..row1 {
        for col in col0..col1 {
            let (u, v) = texel(grid, col, row);
            let (u, v) = match transform {
                Some(space) => to_space(u, v, *space),
                None => (u, v),
            };
            let weight = selection.as_ref().map_or(1.0, |clip| {
                if transform.is_some() {
                    clip.interpolated(size, u, v)
                } else {
                    (f64::from(clip.coverage(col, row)) / 255.0) as f32
                }
            });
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

pub(crate) fn mask_gradient_value(
    gradient: &Gradient,
    (u, v): (f64, f64),
    [base, first, last]: [f32; 3],
    weight: Option<f32>,
) -> f32 {
    let t = gradient.amount(u, v);
    let fill = (1.0 - t) * first + t * last;
    weight.map_or(fill, |weight| base + (fill - base) * weight)
}
