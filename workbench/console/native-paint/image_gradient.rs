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

    pub(crate) fn paint(&self, stops: [[f32; 4]; 2]) -> impl Fn(f64, f64, f32) -> [f32; 4] + Clone + '_ {
        let [first, last] = stops.map(|[r, g, b, a]| [r * a, g * a, b * a, a]);
        let delta = std::array::from_fn::<_, 4, _>(|i| last[i] - first[i]);
        move |u, v, weight| {
            let t = self.amount(u, v);
            std::array::from_fn(|i| (first[i] + delta[i] * t) * weight)
        }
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

#[derive(Clone, Copy)]
pub(crate) struct Clip<'a> {
    raster: usize,
    bytes: Option<&'a [u8]>,
    window: [usize; 4],
    weighted: bool,
}

impl<'a> Clip<'a> {
    pub(crate) fn selection(selection: &'a crate::uv_selection::Selection, raster: usize) -> Self {
        Self {
            raster,
            bytes: selection.bytes(),
            window: selection.window(),
            weighted: selection.weighted(),
        }
    }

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

    fn interpolated(&self, u: f64, v: f64) -> f32 {
        let size = self.raster;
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
    *bounds = gradient_bounds(side, unsafe { authored.as_ref().copied() }, unsafe { transform.as_ref().copied() });
}

pub(crate) fn gradient_bounds(side: usize, authored: Option<[usize; 4]>, transform: Option<[f64; 6]>) -> [usize; 4] {
    let Some([bottom, top, left, right]) = authored else { return [0, side, 0, side] };
    let Some(space) = transform else { return [bottom, top, left, right] };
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
            let (x, y) = from_space(u, v, space);
            extent[0] = extent[0].min(x);
            extent[1] = extent[1].min(y);
            extent[2] = extent[2].max(x);
            extent[3] = extent[3].max(y);
        }
    }
    let lower = |edge: f64| (edge * scale).floor().clamp(0.0, scale) as usize;
    let upper = |edge: f64| (edge * scale).ceil().clamp(0.0, scale) as usize;
    [
        lower(1.0 - extent[3]),
        upper(1.0 - extent[1]),
        lower(extent[0]),
        upper(extent[2]),
    ]
}

pub(crate) fn gradient_pixels<'a>(
    grid: [usize; 4], bounds: [usize; 4], gradient: &'a Gradient, stops: [[f32; 4]; 2],
    transform: Option<[f64; 6]>, clip: Option<Clip<'a>>,
) -> impl Iterator<Item = (usize, [f32; 4])> + Clone + 'a {
    let [row0, row1, col0, col1] = bounds;
    let paint = gradient.paint(stops);
    (row0..row1).flat_map(move |row| {
        let paint = paint.clone();
        (col0..col1).filter_map(move |col| {
            let (u, v) = texel(grid, col, row);
            let (u, v) = transform.map_or((u, v), |space| to_space(u, v, space));
            let weight = clip.map_or(1.0, |clip| {
                if transform.is_some() {
                    clip.interpolated(u, v)
                } else {
                    (f64::from(clip.coverage(col, row)) / 255.0) as f32
                }
            });
            (weight > 0.0).then(|| (row * grid[0] + col, paint(u, v, weight)))
        })
    })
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
    let (grid, bounds, gradient, stops) =
        unsafe { (*grid, *bounds, Gradient::new(*axes, radial), *stops) };
    let [row0, row1, col0, col1] = bounds;
    let count = (row1 - row0) * (col1 - col0);
    let (transform, selection, ids, output) = unsafe {
        (
            transform.as_ref().copied(),
            selection.as_ref().map(|source| {
                let [left, right, bottom, top] = source.window;
                Clip {
                    // The low-level ABI supplies window-local selection bytes.
                    raster: grid[0],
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
    let mut used = 0;
    for (id, pixel) in gradient_pixels(grid, bounds, &gradient, stops, transform, selection) {
        ids[used].write(id as isize);
        output[used].write(pixel);
        used += 1;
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
