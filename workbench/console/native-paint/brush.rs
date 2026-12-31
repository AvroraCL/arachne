mod gpu_stroke;
use crate::brush_scatter::brush_offset;
use crate::uv_selection::UvMask;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

#[repr(C)]
pub struct Brush {
    width: usize,
    height: usize,
    raster: usize,
    left: usize,
    bottom: usize,
    clip_left: isize,
    clip_bottom: isize,
    clip_right: isize,
    clip_top: isize,
    footprint: f64,
    softness: f64,
    gain: f64,
    roundness: f64,
    cos: f64,
    sin: f64,
    grain: f64,
}

#[repr(C)]
pub struct ImageView {
    pub(crate) width: usize,
    pub(crate) height: usize,
}

#[repr(C)]
pub struct Stroke {
    pub(crate) radius: f64,
    pub(crate) spacing: f64,
    pub(crate) scatter: f64,
    pub(crate) seed: u32,
    pub(crate) pressure_mode: u8,
}

impl Stroke {
    fn size_pressure(&self) -> bool {
        self.pressure_mode != 0
    }

    fn dab(&self, [mut u, mut y, pressure]: [f64; 3], index: u32) -> Option<[f64; 4]> {
        if pressure == 0.0 {
            return None;
        }
        let radius = if self.size_pressure() { self.radius * pressure.max(0.05) } else { self.radius };
        if self.scatter != 0.0 {
            let [dx, dy] = brush_offset(self.seed, index + 1, self.scatter, radius);
            u += dx;
            y += dy;
        }
        let strength = if self.pressure_mode == 1 { 1.0 } else { pressure };
        Some([u, 1.0 - y, radius, strength])
    }

    fn for_each_dab(&self, points: &[[f64; 3]], breaks: &[usize], mut draw: impl FnMut([f64; 4])) {
        let mut index = 0;
        let mut visit = |point| {
            if let Some(dab) = self.dab(point, index) {
                draw(dab);
            }
            // A zero-pressure point still consumes its original scatter index.
            index += 1;
        };
        if self.spacing == 0.0 {
            for &point in points {
                visit(point);
            }
            return;
        }

        let distances = segment_lengths(points, breaks);
        let length = sum_lengths(&distances);
        let diameter = 2.0 * self.radius;
        let nominal_pixels = diameter * 4096.0;
        let budget = (128_000_000.0 / (nominal_pixels * nominal_pixels)).clamp(256.0, 16000.0);
        // Preserve the cadence of existing strokes. A new one-pixel 8K
        // brush needs sub-grid spacing or it skips every other pixel.
        let minimum = self.radius.min(1.0 / 4096.0).max(length / budget);
        let spacing = diameter * self.spacing;
        let step = |pressure: f64| {
            let size = if self.size_pressure() { pressure.max(0.05) } else { 1.0 };
            minimum.max(spacing * size)
        };
        for (start, end) in sections(points.len(), breaks) {
            let path = &points[start..end];
            visit(path[0]);
            let mut remaining = step(path[0][2]);
            for (pair, &distance) in path.windows(2).zip(&distances[start..end - 1]) {
                let [ax, ay, ap] = pair[0];
                let [bx, by, bp] = pair[1];
                while remaining <= distance {
                    let t = remaining / distance;
                    let pressure = ap + (bp - ap) * t;
                    visit([ax + (bx - ax) * t, ay + (by - ay) * t, pressure]);
                    remaining += step(pressure);
                }
                remaining -= distance;
            }
        }
    }
}

fn sections(count: usize, breaks: &[usize]) -> impl Iterator<Item = (usize, usize)> + '_ {
    std::iter::once(0).chain(breaks.iter().copied())
        .zip(breaks.iter().copied().chain(std::iter::once(count)))
}

fn segment_lengths(points: &[[f64; 3]], breaks: &[usize]) -> Vec<f64> {
    let mut distances = vec![0.0; points.len() - 1];
    for (start, end) in sections(points.len(), breaks) {
        for (distance, pair) in distances[start..end - 1].iter_mut().zip(points[start..end].windows(2)) {
            let x = pair[1][0] - pair[0][0];
            let y = pair[1][1] - pair[0][1];
            let (a, b) = (x.abs().max(y.abs()), x.abs().min(y.abs()));
            let aa = a * a;
            let bb = b * b;
            let squared = aa + bb;
            if squared < f64::MIN_POSITIVE {
                *distance = a.hypot(b);
                continue;
            }
            // Correct the rounded square root with the errors of both
            // products and their sum. Spacing includes a dab at exact ends.
            let error = ((aa - squared) + bb) + a.mul_add(a, -aa) + b.mul_add(b, -bb);
            let root = squared.sqrt();
            *distance = root + ((-root).mul_add(root, squared) + error) / (2.0 * root);
        }
    }
    distances
}

fn sum_lengths(distances: &[f64]) -> f64 {
    // Neumaier sum keeps the adaptive spacing stable on long strokes.
    let (mut sum, mut correction) = (0.0, 0.0);
    for &value in distances {
        let next = sum + value;
        correction += if sum >= value { (sum - next) + value } else { (value - next) + sum };
        sum = next;
    }
    sum + correction
}

pub(crate) struct Image<'a> {
    pub(crate) view: &'a ImageView,
    pub(crate) pixels: &'a [f32],
}

impl Image<'_> {
    fn tip(&self, x: f32, y: f32) -> f32 {
        let ImageView { width, height } = *self.view;
        let side = width.max(height) as f32;
        let u = (x * side + width as f32 - 1.0) * 0.5;
        let v = (y * side + height as f32 - 1.0) * 0.5;
        let left = u.floor() as isize;
        let top = v.floor() as isize;
        let fx = u as f64 - left as f64;
        let fy = v as f64 - top as f64;
        let mut coverage = 0.0_f32;
        for (column, wx) in [(left, 1.0 - fx), (left + 1, fx)] {
            for (row, wy) in [(top, 1.0 - fy), (top + 1, fy)] {
                if row >= 0 && row < height as isize && column >= 0 && column < width as isize {
                    let value = self.pixels[row as usize * width + column as usize] as f64;
                    // NumPy casts back to float32 separately after each tap.
                    coverage = (f64::from(coverage) + value * wx * wy) as f32;
                }
            }
        }
        coverage
    }

    fn grain(&self, column: usize, row: usize, raster: usize, depth: f32) -> f32 {
        if !self.pixels.is_empty() {
            let x = ((column as f64 + 0.5) * 4096.0 / raster as f64) as usize % self.view.width;
            let y = ((raster as f64 - row as f64 - 0.5) * 4096.0 / raster as f64) as usize % self.view.height;
            return 1.0 - depth * (1.0 - self.pixels[y * self.view.width + x]);
        }
        let scale = 1024.0 / raster as f64;
        let a = ((column as f64 + 0.5) * scale) as u32;
        let b = ((row as f64 + 0.5) * scale) as u32;
        let hash = a.wrapping_mul(2246822519) ^ b.wrapping_mul(3266489917);
        let hash = (hash ^ (hash >> 15)).wrapping_mul(668265263);
        1.0 - depth * ((hash ^ (hash >> 13)) & 255) as f32 / 255.0
    }
}

fn stamp<const FLOW: bool>(
    brush: &Brush, weights: &mut [f32], tip: &Image<'_>, texture: &Image<'_>, dab: [f64; 4],
) {
    let [u, v, radius, strength] = dab;
    let pad = radius * brush.footprint;
    let raster = brush.raster as f64;
    // A cropped preview often misses most of a long stroke. Reject
    // these dabs before converting all four bounds to pixel indices.
    let left = (u - pad) * raster;
    let right = (u + pad) * raster;
    if left >= brush.clip_right as f64 || right <= brush.clip_left as f64 { return; }
    let bottom = (v - pad) * raster;
    let top = (v + pad) * raster;
    if bottom >= brush.clip_top as f64 || top <= brush.clip_bottom as f64 { return; }
    let col0 = (left.floor() as isize).max(brush.left as isize).max(brush.clip_left);
    let col1 = (right.ceil() as isize).min((brush.left + brush.width) as isize).min(brush.clip_right);
    let row0 = (bottom.floor() as isize).max(brush.bottom as isize).max(brush.clip_bottom);
    let row1 = (top.ceil() as isize).min((brush.bottom + brush.height) as isize).min(brush.clip_top);
    if col0 >= col1 || row0 >= row1 {
        return;
    }
    let angle_cos = brush.cos as f32;
    let angle_sin = brush.sin as f32;
    let x_origin = u as f32;
    let y_origin = v as f32;
    let roundness = brush.roundness as f32;
    let radius_f32 = radius as f32;
    let tip_height = (radius * brush.roundness) as f32;
    let raster_f32 = raster as f32;
    let gain = (brush.gain * strength) as f32;
    let softness = brush.softness as f32;
    let grain = brush.grain as f32;
    for row in row0 as usize..row1 as usize {
        let y = (row as f32 + 0.5) / raster_f32 - y_origin;
        let start = (row - brush.bottom) * brush.width;
        let row_weights = &mut weights[start..start + brush.width];
        for column in col0 as usize..col1 as usize {
            let x = (column as f32 + 0.5) / raster_f32 - x_origin;
            let mut coverage = if !tip.pixels.is_empty() {
                tip.tip((angle_cos * x - angle_sin * y) / radius_f32,
                        -(angle_sin * x + angle_cos * y) / tip_height)
            } else {
                let distance = if brush.roundness < 1.0 {
                    (angle_cos * x - angle_sin * y).hypot((angle_sin * x + angle_cos * y) / roundness)
                } else {
                    x.hypot(y)
                } / radius_f32;
                ((1.0 - distance) / softness).clamp(0.0, 1.0)
            };
            if grain != 0.0 {
                coverage *= texture.grain(column, row, brush.raster, grain);
            }
            let weight = &mut row_weights[column - brush.left];
            if FLOW {
                *weight += (1.0 - *weight) * coverage * gain;
            } else {
                *weight = (*weight).max(coverage * gain);
            }
        }
    }
}

/// # Safety
/// The caller retains the contiguous arrays for this call. Points holds
/// count nonempty triples (x, y, pressure). Breaks holds sorted unique
/// offsets strictly between zero and count. Tip and texture fit their
/// views. Weights holds width * height writable float32s, disjoint from inputs.
#[no_mangle]
pub unsafe extern "C" fn arachne_rasterize_uv_brush_v1(
    brush: &Brush,
    stroke: &Stroke,
    points: *const [f64; 3],
    count: usize,
    breaks: *const usize,
    break_count: usize,
    tip_view: &ImageView,
    tip: *const f32,
    texture_view: &ImageView,
    texture: *const f32,
    weights: *mut f32,
) {
    let (points, breaks, tip, texture, weights) = unsafe {
        (
            from_raw_parts(points, count),
            from_raw_parts(breaks, break_count),
            Image { view: tip_view, pixels: from_raw_parts(tip, tip_view.width * tip_view.height) },
            Image { view: texture_view, pixels: from_raw_parts(texture, texture_view.width * texture_view.height) },
            from_raw_parts_mut(weights, brush.width * brush.height),
        )
    };
    rasterize(brush, stroke, points, breaks, &tip, &texture, weights);
}

fn rasterize(
    brush: &Brush, stroke: &Stroke, points: &[[f64; 3]], breaks: &[usize],
    tip: &Image<'_>, texture: &Image<'_>, weights: &mut [f32],
) {
    if points.is_empty() { return; }
    if stroke.spacing != 0.0 {
        stroke.for_each_dab(points, breaks, |mut dab| {
            if stroke.radius < 1.0 / 4096.0 && stroke.radius * brush.raster as f64 <= 0.5 {
                let grid = brush.raster as f64;
                // The second axis is already inverted in the rasterizer.
                dab[0] = ((dab[0] * grid).floor().min(grid - 1.) + 0.5) / grid;
                dab[1] = ((dab[1] * grid).ceil().max(1.) - 0.5) / grid;
            }
            stamp::<true>(brush, weights, tip, texture, dab);
        });
    } else {
        stroke.for_each_dab(points, breaks, |dab| stamp::<false>(brush, weights, tip, texture, dab));
    }
}

pub(crate) struct DabOptions {
    pub(crate) hardness: f64,
    pub(crate) gain: f64,
    pub(crate) angle: f64,
    pub(crate) roundness: f64,
    pub(crate) grain: f64,
}

pub(crate) fn rasterize_uv_brush(
    [side, raster, ox, oy]: [usize; 4],
    [top, bottom, left, right]: [usize; 4],
    points: &[[f64; 3]],
    stroke: &Stroke,
    breaks: &[usize],
    options: &DabOptions,
    tip: &Image<'_>,
    texture: &Image<'_>,
) -> Option<([usize; 6], Vec<f32>)> {
    let (mut low, mut high) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
    for point in points {
        for axis in 0..2 {
            low[axis] = low[axis].min(point[axis]);
            high[axis] = high[axis].max(point[axis]);
        }
    }
    let footprint = if tip.pixels.is_empty() { 1.0 } else { std::f64::consts::SQRT_2 };
    let extent = stroke.radius * (footprint + stroke.scatter);
    let pixels = raster as f64;
    let bound = |coordinate: f64, offset: usize| (coordinate as isize - offset as isize).max(0) as usize;
    let left = left.max(bound(((low[0] - extent) * pixels).floor(), ox));
    let right = right.min(bound(((high[0] + extent) * pixels).ceil(), ox));
    let top = top.max(bound(((1.0 - high[1] - extent) * pixels).floor(), oy));
    let bottom = bottom.min(bound(((1.0 - low[1] + extent) * pixels).ceil(), oy));
    if left >= right || top >= bottom {
        return None;
    }
    let (width, height) = (right - left, bottom - top);
    let radians = options.angle.to_radians();
    let brush = Brush {
        width, height, raster, left: left + ox, bottom: top + oy,
        clip_left: (left + ox) as isize, clip_bottom: (top + oy) as isize,
        clip_right: (right + ox) as isize, clip_top: (bottom + oy) as isize,
        footprint, softness: (1.0 - options.hardness).max(0.001),
        gain: options.gain, roundness: options.roundness,
        cos: radians.cos(), sin: radians.sin(), grain: options.grain,
    };
    let weights = if tip.pixels.is_empty() && brush.grain == 0. {
        gpu_stroke::weights(&brush, stroke, points, breaks)
    } else { None }.unwrap_or_else(|| {
        let mut weights = vec![0.; width * height];
        rasterize(&brush, stroke, points, breaks, tip, texture, &mut weights);
        weights
    });
    Some(([side, side, left, top, width, height], weights))
}

pub(crate) fn rasterize_material_uv_brush(
    side: usize, bounds: [usize; 4], points: &[[f64; 3]],
    radius: f64, hardness: f64, opacity: f64,
) -> Option<([usize; 6], Vec<f32>)> {
    let stroke = Stroke { radius, spacing: 0.0, scatter: 0.0, seed: 0, pressure_mode: 0 };
    let options = DabOptions { hardness, gain: opacity, angle: 0.0, roundness: 1.0, grain: 0.0 };
    let empty = Image { view: &ImageView { width: 0, height: 0 }, pixels: &[] };
    rasterize_uv_brush([side, side, 0, 0], bounds, points, &stroke, &[], &options, &empty, &empty)
}

/// Count or emit row-major UV brush samples, intersecting the accumulated
/// tile with the writable atlas and the selection before materializing IDs.
///
/// # Safety
/// The brush tile lies inside the atlas and the atlas area fits in i32.
/// Weights has the tile area, allowed is null or has the atlas area, and
/// mask is null or has the mask window area. Both output buffers are null
/// in count mode, or disjoint and sized by a count call with the same inputs.
#[no_mangle]
pub unsafe extern "C" fn arachne_emit_uv_brush_v1(
    frame: &[usize; 6], weights: *const f32, allowed: *const u8, mask: *const u8,
    window: &[usize; 4], weighted: bool, opacity: f32,
    ids: *mut MaybeUninit<i32>, alphas: *mut MaybeUninit<f32>, capacity: usize,
) -> usize {
    let [atlas_width, atlas_height, left, bottom, width, height] = *frame;
    let (weights, allowed, mask) = unsafe {
        (
            from_raw_parts(weights, width * height),
            (!allowed.is_null()).then(|| from_raw_parts(allowed, atlas_width * atlas_height)),
            UvMask::from_raw(mask, window),
        )
    };
    let mut output = (!ids.is_null()).then(|| unsafe {
        (from_raw_parts_mut(ids, capacity), from_raw_parts_mut(alphas, capacity))
    });
    let Some(mask) = mask else {
        return emit_brush_rows(*frame, weights, allowed, opacity, output);
    };
    let mut count = 0;
    for (row, pixels) in (bottom..bottom + height).zip(weights.chunks_exact(width)) {
        let start = row * atlas_width + left;
        for (offset, &weight) in pixels.iter().enumerate() {
            let id = start + offset;
            if !(weight > 0.0) || allowed.is_some_and(|flags| flags[id] == 0) {
                continue;
            }
            let coverage = mask.at(left + offset, row);
            if coverage == 0 {
                continue;
            }
            if let Some((ids, alphas)) = output.as_mut() {
                let coverage = if weighted { (f64::from(coverage) / 255.0) as f32 } else { 1.0 };
                ids[count].write(id as i32);
                alphas[count].write(weight * coverage * opacity);
            }
            count += 1;
        }
    }
    count
}

// Outside a weighted or clipped selection, whole runs can be emitted at
// once. Keep the row stride of the atlas independent of the tile width.
fn emit_brush_rows(
    [atlas_width, _, left, bottom, width, _]: [usize; 6],
    weights: &[f32],
    allowed: Option<&[u8]>,
    opacity: f32,
    output: Option<(&mut [MaybeUninit<i32>], &mut [MaybeUninit<f32>])>,
) -> usize {
    let rows = weights.chunks_exact(width).enumerate().map(|(y, row)| {
        let start = (bottom + y) * atlas_width + left;
        (start, row)
    });
    let Some((ids, alphas)) = output else {
        let Some(allowed) = allowed else {
            return weights.iter().filter(|&&value| value > 0.).count();
        };
        return rows
            .map(|(start, row)| {
                row.iter()
                    .zip(&allowed[start..start + width])
                    .filter(|&(&value, &permit)| value > 0. && permit != 0)
                    .count()
            })
            .sum();
    };
    let mut count = 0;
    for (start, pixels) in rows {
        let (groups, tail) = pixels.as_chunks::<8>();
        for (i, group) in groups.iter().enumerate() {
            let first = start + i * 8;
            let mut flags = 0u8;
            for (bit, &weight) in group.iter().enumerate() {
                flags |= u8::from(weight > 0.) << bit;
            }
            if let Some(allowed) = allowed {
                let mut permit = 0u8;
                for (bit, &ok) in allowed[first..first + 8].iter().enumerate() {
                    permit |= u8::from(ok != 0) << bit;
                }
                flags &= permit;
            }
            if flags == u8::MAX {
                let out = &mut ids[count..count + 8];
                let alpha = &mut alphas[count..count + 8];
                for j in 0..8 {
                    out[j].write((first + j) as i32);
                    alpha[j].write(group[j] * opacity);
                }
                count += 8;
            } else {
                while flags != 0 {
                    let j = flags.trailing_zeros() as usize;
                    ids[count].write((first + j) as i32);
                    alphas[count].write(group[j] * opacity);
                    count += 1;
                    flags &= flags - 1;
                }
            }
        }
        for (i, &weight) in tail.iter().enumerate() {
            let id = start + groups.len() * 8 + i;
            if weight > 0. && allowed.is_none_or(|flags| flags[id] != 0) {
                ids[count].write(id as i32);
                alphas[count].write(weight * opacity);
                count += 1;
            }
        }
    }
    count
}
#[test]
fn plain_brush_emission_matches_a_full_selection_with_clipped_atlas_rows() {
    use std::ptr::null;
    let atlas = [43, 21];
    let allowed: Vec<_> = (0..atlas[0] * atlas[1])
        .map(|i| if i % 13 == 0 { 0_u8 } else { 7 })
        .collect();
    let selection = vec![255; allowed.len()];
    for width in [1, 7, 8, 9, 16, 33] {
        let frame = [atlas[0], atlas[1], 4, 5, width, 9];
        let weights: Vec<_> = (0..width * 9)
            .map(|i| {
                if i < width {
                    0.25
                } else {
                    [0., 0.33, f32::NAN, 0.5, -0., 1., f32::from_bits(1), -0.1][i % 8]
                }
            })
            .collect();
        for permits in [null(), allowed.as_ptr()] {
            let emit = |mask| unsafe {
                crate::uv_selection::collect_samples(|ids, alphas, capacity| {
                    arachne_emit_uv_brush_v1(
                        &frame,
                        weights.as_ptr(),
                        permits,
                        mask,
                        &[0, atlas[0], 0, atlas[1]],
                        true,
                        0.71,
                        ids,
                        alphas,
                        capacity,
                    )
                })
            };
            assert_eq!(emit(null()), emit(selection.as_ptr()));
        }
    }
}

#[test]
fn clipped_dabs_preserve_pressure_scatter_and_flow_at_tile_edges() {
    let points = [
        [0.0, 0.5, 0.2],
        [0.25, 0.5, 1.0],
        [0.48, 0.5, 0.0],
        [1.0, 0.5, 0.7],
        [0.5, 0.0, 0.6],
        [0.5, 0.75, 1.0],
        [0.5, 1.0, 0.4],
    ];
    let options = DabOptions {
        hardness: 0.7,
        gain: 0.83,
        angle: 17.,
        roundness: 0.67,
        grain: 0.,
    };
    let empty = Image {
        view: &ImageView {
            width: 0,
            height: 0,
        },
        pixels: &[],
    };
    for spacing in [0., 0.18] {
        for scatter in [0., 0.6] {
            let stroke = Stroke {
                radius: 3. / 256.,
                spacing,
                scatter,
                seed: 4321,
                pressure_mode: 2,
            };
            let render = |side, origin| {
                let (bounds, weights) = rasterize_uv_brush(
                    [side, 256, origin, origin],
                    [0, side, 0, side],
                    &points,
                    &stroke,
                    &[4],
                    &options,
                    &empty,
                    &empty,
                )
                .unwrap();
                let [_, _, x, y, width, height] = bounds;
                let mut image = vec![0.; side * side];
                for row in 0..height {
                    let dst = (row + y) * side + x;
                    image[dst..dst + width]
                        .copy_from_slice(&weights[row * width..(row + 1) * width]);
                }
                image
            };
            let full = render(256, 0);
            let crop = render(128, 64);
            assert!(crop.iter().any(|&v| v > 0.));
            for (row, expected) in full.chunks_exact(256).skip(64).zip(crop.chunks_exact(128)) {
                assert_eq!(&row[64..192], expected);
            }
        }
    }
}
