//! Rasterization and sampling of authored UV selections.

use crate::byte_mask;
use crate::document_dimensions::{selection_padded_bounds, selection_pixel_bounds};
use serde::Deserialize;
use std::ffi::c_void;
use std::ptr::{null, null_mut};
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 2];

/// Convert lower-left UV bounds to row-major bounds of a document window.
pub(crate) fn uv_pixel_bounds(
    [size, raster, left, bottom]: [usize; 4],
    rect: [f64; 4],
) -> [usize; 4] {
    selection_pixel_bounds([size, size, raster, raster, left, bottom], rect)
}

/// Return tight and feather-padded bounds, ordered as row start/end and column start/end.
#[no_mangle]
pub extern "C" fn arachne_uv_selection_bounds_v1(
    frame: &[usize; 6], rect: &[f64; 4], feather: f64, bounds: &mut [[usize; 4]; 2],
) {
    bounds[0] = selection_pixel_bounds(*frame, *rect);
    bounds[1] = selection_padded_bounds(*frame, bounds[0], feather);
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

    fn rasterize(&self, edges: &[Edge], crossings: &mut Vec<f64>, output: &mut [u8], stride: usize, value: u8) {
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
            let offset = (row as usize - self.top) * stride;
            let pixels = &mut output[offset..offset + width];
            // Each region pairs its own crossings, so holes are respected
            // within a region and overlapping regions are combined by union.
            for span in crossings.chunks_exact(2) {
                pixels[self.column_at(span[0])..self.column_at(span[1])].fill(value);
            }
        }
    }
}

/// Prepare a selection tile from a rectangle, even-odd regions, or a grayscale image.
///
/// # Safety
/// Bounds come from arachne_uv_selection_bounds_v1 for this frame and feather.
/// A non-null source points to logical row 0 of a width by height grayscale
/// image with unit column stride and the given signed row stride in bytes.
/// With no source and a positive region count, vertices has vertex_count
/// aligned finite points, and rings and regions have ring_count + 1 and
/// region_count + 1 increasing offsets respectively, starting at 0.
/// Output is a disjoint writable zero-initialized buffer with the padded tile's area.
#[no_mangle]
pub unsafe extern "C" fn arachne_prepare_uv_selection_v1(
    frame: &[usize; 6], bounds: &[[usize; 4]; 2], feather: f64,
    source: *const u8, source_stride: isize, value: u8, vertices: *const Point, vertex_count: usize,
    rings: *const usize, ring_count: usize, regions: *const usize, region_count: usize,
    output: *mut u8,
) {
    let [[y0, y1, x0, x1], [top, bottom, left, right]] = *bounds;
    let (stride, rows) = (right - left, bottom - top);
    if stride == 0 || rows == 0 {
        return;
    }
    let output = unsafe { from_raw_parts_mut(output, stride * rows) };
    let [width, _, raster, _, origin_x, origin_y] = *frame;
    let columns = x1 - x0;
    if columns != 0 && y0 != y1 {
        if !source.is_null() || region_count == 0 {
            for row in y0..y1 {
                let offset = (row - top) * stride + x0 - left;
                let inner = &mut output[offset..offset + columns];
                if source.is_null() {
                    inner.fill(value);
                } else {
                    let start = unsafe { source.offset(row as isize * source_stride + x0 as isize) };
                    inner.copy_from_slice(unsafe { from_raw_parts(start, columns) });
                }
            }
        } else {
            let (vertices, rings, regions) = unsafe {
                (from_raw_parts(vertices, vertex_count), from_raw_parts(rings, ring_count + 1),
                 from_raw_parts(regions, region_count + 1))
            };
            let start = (y0 - top) * stride + x0 - left;
            SelectionFrame { raster, origin_x, origin_y, left: x0, right: x1, top: y0, bottom: y1 }
                .fill_regions(vertices, rings, regions, &mut output[start..], stride, value);
        }
    }
    byte_mask::gaussian(output, [stride, rows], (feather * width as f64 / 4096.0) as f32);
}

impl SelectionFrame {
    pub(crate) fn fill_regions(
        &self, vertices: &[Point], rings: &[usize], regions: &[usize], output: &mut [u8], stride: usize, value: u8,
    ) {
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
            self.rasterize(&edges, &mut crossings, output, stride, value);
        }
    }
}

pub(crate) struct UvMask<'a> {
    pixels: &'a [u8],
    window: [usize; 4],
}

impl<'a> UvMask<'a> {
    pub(crate) fn new(pixels: &'a [u8], window: [usize; 4]) -> Self {
        let [x0, x1, y0, y1] = window;
        assert_eq!(pixels.len(), (x1 - x0) * (y1 - y0));
        Self { pixels, window }
    }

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

#[derive(Clone, Default, Deserialize, PartialEq)]
pub(crate) struct SelectionShape {
    polygon: Option<Vec<Point>>,
    pub(crate) coverage: Option<String>,
    #[serde(default)]
    regions: Vec<Vec<Vec<Point>>>,
    #[serde(default)]
    pub(crate) feather: f64,
}

pub(crate) struct Selection {
    pub(crate) bounds: [usize; 4],
    pixels: Option<Vec<u8>>,
    weighted: bool,
}

impl Selection {
    pub(crate) fn bytes(&self) -> Option<&[u8]> {
        self.pixels.as_deref()
    }

    pub(crate) fn mask(&self) -> Option<UvMask<'_>> {
        self.pixels
            .as_deref()
            .map(|bytes| UvMask::new(bytes, self.window()))
    }

    pub(crate) fn weighted(&self) -> bool {
        self.weighted
    }

    pub(crate) fn coverage(&self, x: usize, y: usize) -> f32 {
        let [top, bottom, left, right] = self.bounds;
        if !(left..right).contains(&x) || !(top..bottom).contains(&y) {
            return 0.0;
        }
        let pixel = self
            .pixels
            .as_ref()
            .map_or(255, |pixels| pixels[(y - top) * (right - left) + x - left]);
        if self.weighted {
            (f64::from(pixel) / 255.0) as f32
        } else if pixel != 0 {
            1.0
        } else {
            0.0
        }
    }

    pub(crate) fn window(&self) -> [usize; 4] {
        let [y0, y1, x0, x1] = self.bounds;
        [x0, x1, y0, y1]
    }

    pub(crate) fn pixels(&self) -> *const u8 {
        self.pixels
            .as_ref()
            .map_or(null(), |pixels| pixels.as_ptr())
    }
}

impl SelectionShape {
    /// A single exact box is equivalent to the scan converter's half-open spans.
    /// Do not replace a polygon, hole or even slightly slanted side by its bounds.
    pub(crate) fn as_rectangle(&self, envelope: [f64; 4]) -> Option<[f64; 4]> {
        if self.polygon.is_some() || self.feather != 0. || self.coverage.is_some() {
            return None;
        }
        if self.regions.is_empty() {
            return Some(envelope);
        }
        let [region] = self.regions.as_slice() else { return None };
        let [ring] = region.as_slice() else { return None };
        let &[a, b, c, d] = ring.as_slice() else { return None };
        if a[0] == c[0] || a[1] == c[1]
            || !((b == [a[0], c[1]] && d == [c[0], a[1]])
                || (b == [c[0], a[1]] && d == [a[0], c[1]]))
        {
            return None;
        }
        let (l, r) = (a[0].min(c[0]), a[0].max(c[0]));
        let (t, b) = (a[1].min(c[1]), a[1].max(c[1]));
        (l >= envelope[0] && t >= envelope[1] && r <= envelope[2] && b <= envelope[3])
            .then_some([l, t, r, b])
    }

    pub(crate) fn narrower_than(&self, span: f64) -> bool {
        let mut w = [1_f64, 1_f64, 0_f64, 0_f64];
        for &[x, y] in self.regions.iter().flatten().flatten() {
            w = [w[0].min(x), w[1].min(y), w[2].max(x), w[3].max(y)];
            if w[2] - w[0] >= span && w[3] - w[1] >= span {
                return false;
            }
        }
        !self.regions.is_empty()
    }

    // Scan polygon edges at the final pixel centers, even for sub-grid
    // selections. Coverage rasters and feather live on the authored grid.
    pub(crate) fn board_window(
        mut self, [width, height]: [usize; 2], [u, v]: Point, [du, dv]: Point,
        weighted: Option<(usize, &Selection)>,
    ) -> Result<Selection, Box<dyn std::error::Error>> {
        if let Some((side, mask)) = weighted {
            let sample = |start: f64, step: f64, index: usize| {
                (((start + (index as f64 + 0.5) * step) * side as f64) as usize).min(side - 1)
            };
            let columns: Vec<_> = (0..width).map(|i| sample(u, du, i)).collect();
            let mut bytes = Vec::with_capacity(width * height);
            for row in (0..height).rev() {
                let y = side - 1 - sample(v, dv, row);
                bytes.extend(columns.iter().map(|&x| (mask.coverage(x, y) * 255.0).round() as u8));
            }
            return Ok(Selection { bounds: [0, height, 0, width], pixels: Some(bytes), weighted: true });
        }
        // Fit a rectangular output window into the square rasterizer without
        // allocating the unused rows or changing the region/hole semantics.
        let side = width.max(height);
        let scale = side as f64;
        for point in self.polygon.iter_mut().flatten().chain(self.regions.iter_mut().flatten().flatten()) {
            point[0] = (point[0] - u) / (du * scale);
            point[1] = ((point[1] - v) / dv + (side - height) as f64) / scale;
        }
        self.selection([width, height, side, side, 0, 0], [0.0, 1.0 - height as f64 / scale,
            width as f64 / scale, 1.0], None)
    }

    pub(crate) fn selection(
        &self,
        frame: [usize; 6],
        rect: [f64; 4],
        source: Option<&[u8]>,
    ) -> Result<Selection, Box<dyn std::error::Error>> {
        if rect[0] > rect[2] || rect[1] > rect[3] || !(0.0..=256.0).contains(&self.feather) {
            return Err("选区边界或羽化半径无效".into());
        }
        // The low-level UV API expresses feather relative to its local width.
        // A drawing tile has the same texel density as the full raster.
        let [width, _, raster, ..] = frame;
        let feather = if width == raster || width == 0 {
            self.feather
        } else {
            self.feather * raster as f64 / width as f64
        };
        let mut bounds = [[0; 4]; 2];
        arachne_uv_selection_bounds_v1(&frame, &rect, feather, &mut bounds);
        let weighted = self.feather > 0.0 || source.is_some();
        let shaped = weighted || self.polygon.is_some() || !self.regions.is_empty();
        let pixels = if shaped {
            let mut points = Vec::new();
            let mut rings = vec![0];
            let mut groups = vec![0];
            if let Some(polygon) = &self.polygon {
                if polygon.len() < 3 || !self.regions.is_empty() {
                    return Err("选区轮廓无效".into());
                }
                points.extend_from_slice(polygon);
                rings.push(points.len());
                groups.push(1);
            } else {
                for region in &self.regions {
                    if region.is_empty() || region.iter().any(|ring| ring.len() < 3) {
                        return Err("选区轮廓无效".into());
                    }
                    for ring in region {
                        points.extend_from_slice(ring);
                        rings.push(points.len());
                    }
                    groups.push(rings.len() - 1);
                }
            }
            let [top, bottom, left, right] = bounds[1];
            let mut pixels = vec![0; (bottom - top) * (right - left)];
            // The coordinates, offsets and output tile are owned by this call.
            unsafe {
                arachne_prepare_uv_selection_v1(
                    &frame,
                    &bounds,
                    feather,
                    source.map_or(null(), |pixels| pixels.as_ptr()),
                    frame[0] as isize,
                    if weighted { 255 } else { 1 },
                    points.as_ptr(),
                    points.len(),
                    rings.as_ptr(),
                    rings.len() - 1,
                    groups.as_ptr(),
                    groups.len() - 1,
                    pixels.as_mut_ptr(),
                );
            }
            Some(pixels)
        } else {
            None
        };
        Ok(Selection {
            bounds: bounds[1],
            pixels,
            weighted,
        })
    }
}

/// Count and collect a UV emitter's ordered IDs and weights.
///
/// # Safety
/// Emit must report the same count in both passes and initialize every ID
/// and weight slot in the second pass.
pub(crate) unsafe fn collect_samples(
    emit: impl Fn(*mut MaybeUninit<i32>, *mut MaybeUninit<f32>, usize) -> usize,
) -> (Vec<i32>, Vec<f32>) {
    let count = emit(null_mut(), null_mut(), 0);
    let mut ids = Vec::with_capacity(count);
    let mut weights = Vec::with_capacity(count);
    if count != 0 {
        let written = emit(
            ids.spare_capacity_mut().as_mut_ptr(),
            weights.spare_capacity_mut().as_mut_ptr(),
            count,
        );
        assert_eq!(written, count);
        // The count and write pass see identical immutable pixels.
        unsafe {
            ids.set_len(written);
            weights.set_len(written);
        }
    }
    (ids, weights)
}

#[cfg(test)]
mod board_window_tests {
    use super::*;

    #[test]
    fn subpixel_stretched_contour_keeps_orientation() {
        let mut shape = SelectionShape::default();
        shape.polygon = Some(vec![[0.5, 0.25], [0.50001, 0.25], [0.50001, 0.5], [0.5, 0.5]]);
        let result = shape.board_window([3, 2], [0.5, 0.25], [0.00001, 0.25], None).unwrap();
        assert_eq!(result.bytes().unwrap(), &[0, 0, 0, 1, 0, 0]);
    }

    #[test]
    fn weighted_mask_follows_the_authored_samples_without_flipping_or_rethresholding() {
        let mask = Selection { bounds: [0, 2, 0, 2], pixels: Some(vec![2, 3, 17, 241]), weighted: true };
        let result = SelectionShape::default()
            .board_window([4, 2], [0.0, 0.0], [0.25, 0.5], Some((2, &mask)))
            .unwrap();
        assert!(result.weighted());
        assert_eq!(result.bytes().unwrap(), &[2, 2, 3, 3, 17, 17, 241, 241]);
    }
}
