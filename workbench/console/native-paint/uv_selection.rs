//! Even-odd rasterization of UV selection regions.

use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 2];

/// Convert lower-left UV bounds to row-major bounds of a document window.
pub(crate) fn uv_pixel_bounds(
    [size, raster, left, bottom]: [usize; 4],
    [u0, v0, u1, v1]: [f64; 4],
) -> [usize; 4] {
    let edge = |uv: f64| (uv.clamp(0.0, 1.0) * raster as f64 - 0.5).ceil() as isize;
    let column = |u| (edge(u) - left as isize).clamp(0, size as isize) as usize;
    let row = |v| (raster as isize - edge(v) - bottom as isize).clamp(0, size as isize) as usize;
    [row(v1), row(v0), column(u0), column(u1)]
}

struct Edge {
    start: Point,
    end: Point,
}

#[repr(C)]
pub struct SelectionFrame {
    pub(crate) raster: usize,
    pub(crate) origin_x: usize,
    pub(crate) origin_y: usize,
    pub(crate) left: usize,
    pub(crate) right: usize,
    pub(crate) top: usize,
    pub(crate) bottom: usize,
}

impl SelectionFrame {
    fn row_at(&self, v: f64) -> isize {
        self.raster as isize - (v * self.raster as f64 - 0.5).ceil() as isize - self.origin_y as isize
    }

    fn column_at(&self, u: f64) -> usize {
        let column = (u * self.raster as f64 - 0.5).ceil() as isize - self.origin_x as isize;
        column.clamp(self.left as isize, self.right as isize) as usize - self.left
    }

    fn rasterize(&self, edges: &[Edge], crossings: &mut Vec<f64>, output: &mut [u8]) {
        let (min_v, max_v) = edges.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), edge| {
            (low.min(edge.start[1]), high.max(edge.start[1]))
        });
        let start = self.row_at(max_v).max(self.top as isize);
        let stop = self.row_at(min_v).min(self.bottom as isize);
        let width = self.right - self.left;
        for row in start..stop {
            let v = 1.0 - ((row as usize + self.origin_y) as f64 + 0.5) / self.raster as f64;
            crossings.clear();
            for edge in edges {
                let [x, y] = edge.start;
                let [next_x, next_y] = edge.end;
                if (y > v) != (next_y > v) {
                    crossings.push(x + (v - y) * (next_x - x) / (next_y - y));
                }
            }
            crossings.sort_unstable_by(f64::total_cmp);
            let offset = (row as usize - self.top) * width;
            let pixels = &mut output[offset..offset + width];
            // Each region pairs its own crossings, so holes are respected
            // within a region and overlapping regions are combined by union.
            for span in crossings.chunks_exact(2) {
                pixels[self.column_at(span[0])..self.column_at(span[1])].fill(1);
            }
        }
    }
}

/// Rasterize polygon rings into an existing selection tile.
///
/// # Safety
/// Vertices has vertex_count aligned points with finite normalized coordinates.
/// Rings has ring_count + 1 ascending vertex offsets. Regions has region_count
/// + 1 ascending ring offsets. Each ring and region is nonempty. Output is
/// independently writable, zero-initialized, and sized to the frame's area.
#[no_mangle]
pub unsafe extern "C" fn arachne_raster_uv_regions_v1(
    frame: &SelectionFrame, vertices: *const Point, vertex_count: usize,
    rings: *const usize, ring_count: usize, regions: *const usize, region_count: usize,
    output: *mut u8,
) {
    let (vertices, rings, regions, output) = unsafe {
        (from_raw_parts(vertices, vertex_count), from_raw_parts(rings, ring_count + 1),
         from_raw_parts(regions, region_count + 1),
         from_raw_parts_mut(output, (frame.right - frame.left) * (frame.bottom - frame.top)))
    };
    frame.fill_regions(vertices, rings, regions, output);
}

impl SelectionFrame {
    pub(crate) fn fill_regions(&self, vertices: &[Point], rings: &[usize], regions: &[usize], output: &mut [u8]) {
        let mut edges = Vec::new();
        let mut crossings = Vec::new();
        for region in regions.windows(2) {
            edges.clear();
            for ring in rings[region[0]..=region[1]].windows(2) {
                let points = &vertices[ring[0]..ring[1]];
                for (&start, &end) in points.iter().zip(points.iter().cycle().skip(1)) {
                    edges.push(Edge { start, end });
                }
            }
            self.rasterize(&edges, &mut crossings, output);
        }
    }
}

pub(crate) struct UvMask<'a> {
    pixels: &'a [u8],
    window: [usize; 4],
}

impl<'a> UvMask<'a> {
    /// # Safety
    /// Pixels is null or has the row-major bytes for the given window.
    pub(crate) unsafe fn from_raw(pixels: *const u8, window: &[usize; 4]) -> Option<Self> {
        let [x0, x1, y0, y1] = *window;
        (!pixels.is_null()).then(|| Self {
            pixels: unsafe { from_raw_parts(pixels, (x1 - x0) * (y1 - y0)) },
            window: *window,
        })
    }

    pub(crate) fn at(&self, col: usize, row: usize) -> u8 {
        let [x0, x1, y0, y1] = self.window;
        if col >= x0 && col < x1 && row >= y0 && row < y1 {
            self.pixels[(row - y0) * (x1 - x0) + col - x0]
        } else {
            0
        }
    }
}

struct Coverage<'a> {
    frame: &'a [usize; 6],
    rectangle: &'a [f64; 4],
    mask: Option<UvMask<'a>>,
}

impl Coverage<'_> {
    fn at(&self, id: i64) -> u8 {
        let [width, _, raster_x, raster_y, ox, oy] = *self.frame;
        let (col, row) = (id.rem_euclid(width as i64), id.div_euclid(width as i64));
        if let Some(mask) = &self.mask {
            return mask.at(col as usize, row as usize);
        }
        let u = ((col + ox as i64) as f64 + 0.5) / raster_x as f64;
        let v = 1.0 - ((row + oy as i64) as f64 + 0.5) / raster_y as f64;
        let [left, low_v, right, high_v] = *self.rectangle;
        u8::from(u >= left && u < right && v >= low_v && v < high_v)
    }
}

/// Read mask coverage or rectangle membership at arbitrary UV texels.
///
/// # Safety
/// Frame contains width, height, raster width and height, and UV offsets.
/// IDs has count aligned signed integers of the indicated width. Output
/// contains count disjoint f32 values for a weighted mask, or count bytes.
/// A non-null mask has one byte per cell in mask_window.
#[no_mangle]
pub unsafe extern "C" fn arachne_lookup_uv_coverage_v1(
    frame: &[usize; 6], rectangle: &[f64; 4], mask: *const u8, mask_window: &[usize; 4],
    ids: *const c_void, count: usize, wide: bool, weighted: bool, output: *mut c_void,
) {
    let coverage = Coverage { frame, rectangle, mask: unsafe { UvMask::from_raw(mask, mask_window) } };
    macro_rules! lookup {
        ($id:ty, $out:ty, $value:expr) => {{
            let (ids, output) = unsafe {
                (from_raw_parts(ids.cast::<$id>(), count), from_raw_parts_mut(output.cast::<MaybeUninit<$out>>(), count))
            };
            for (&id, result) in ids.iter().zip(output) {
                result.write($value(coverage.at(i64::from(id))));
            }
        }};
    }
    match (wide, weighted) {
        (false, false) => lookup!(i32, u8, |value| u8::from(value != 0)),
        (true, false) => lookup!(i64, u8, |value| u8::from(value != 0)),
        (false, true) => lookup!(i32, f32, |value| (f64::from(value) / 255.0) as f32),
        (true, true) => lookup!(i64, f32, |value| (f64::from(value) / 255.0) as f32),
    }
}

/// Count or emit sorted atlas IDs and coverage for a UV selection fill.
///
/// # Safety
/// Window lies inside the atlas and the atlas size fits in i32. Allowed
/// is null or has width * height bytes. Mask is null or has the window's
/// area. In write mode the two disjoint output arrays have capacity
/// entries, as returned by a count call with the same inputs.
#[no_mangle]
pub unsafe extern "C" fn arachne_fill_uv_selection_v1(
    width: usize, height: usize, window: &[usize; 4], allowed: *const u8, mask: *const u8,
    weighted: bool, opacity: f32, ids: *mut MaybeUninit<i32>, values: *mut MaybeUninit<f32>,
    capacity: usize,
) -> usize {
    let [x0, x1, y0, y1] = *window;
    let count_only = ids.is_null();
    if count_only && allowed.is_null() && mask.is_null() {
        return (x1 - x0) * (y1 - y0);
    }
    let (allowed, mask) = unsafe {
        ((!allowed.is_null()).then(|| from_raw_parts(allowed, width * height)), UvMask::from_raw(mask, window))
    };
    let mut output = (!count_only).then(|| unsafe {
        (from_raw_parts_mut(ids, capacity), from_raw_parts_mut(values, capacity))
    });
    let mut count = 0;
    for row in y0..y1 {
        for col in x0..x1 {
            let id = row * width + col;
            if allowed.is_some_and(|flags| flags[id] == 0) {
                continue;
            }
            let weight = mask.as_ref().map_or(255, |mask| mask.at(col, row));
            if weight == 0 {
                continue;
            }
            if let Some((ids, values)) = output.as_mut() {
                ids[count].write(id as i32);
                let value = if weighted { (f64::from(opacity) * (f64::from(weight) / 255.0)) as f32 } else { opacity };
                values[count].write(value);
            }
            count += 1;
        }
    }
    count
}
