//! Dimensions and sampling plans for the shared drawing grid.

pub(crate) const EDITING_SIDE: usize = 4096;
pub(crate) const GRID: f64 = EDITING_SIDE as f64;

pub(crate) fn valid_move_strip([left, top, width, height]: [usize; 4]) -> bool {
    (1..=2048).contains(&width)
        && (1..=2048).contains(&height)
        && width.min(height) <= 1024
        && left <= EDITING_SIDE - width
        && top <= EDITING_SIDE - height
}

/// Convert lower-left UV bounds to top-down rows and columns in a window.
pub(crate) fn selection_pixel_bounds(
    [width, height, raster_x, raster_y, left, bottom]: [usize; 6],
    [u0, v0, u1, v1]: [f64; 4],
) -> [usize; 4] {
    let edge = |uv: f64, raster: usize| (uv.clamp(0.0, 1.0) * raster as f64 - 0.5).ceil() as isize;
    let column = |u| (edge(u, raster_x) - left as isize).clamp(0, width as isize) as usize;
    let row = |v| (raster_y as isize - edge(v, raster_y) - bottom as isize).clamp(0, height as isize) as usize;
    [row(v1), row(v0), column(u0), column(u1)]
}

pub(crate) fn selection_padded_bounds(
    [width, height, ..]: [usize; 6], [y0, y1, x0, x1]: [usize; 4], feather: f64,
) -> [usize; 4] {
    let pad = if feather > 0.0 { (3.0 * feather * width as f64 / GRID).ceil() as usize + 1 } else { 0 };
    [y0.saturating_sub(pad), (y1 + pad).min(height), x0.saturating_sub(pad), (x1 + pad).min(width)]
}

pub(crate) fn default_frame(width: f64, height: f64) -> [f64; 4] {
    // Keep the old coordinate system for stored strokes. Two samples per unit
    // for high resolution documents (including non-square and odd sizes).
    let (width, height) = if width.max(height) > GRID { (width * 0.5, height * 0.5) } else { (width, height) };
    [
        ((GRID - width) / 2.0).floor(),
        ((GRID - height) / 2.0).floor(),
        width,
        height,
    ]
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn sample_resolution(frame: [f64; 4], target: [usize; 2]) -> usize {
    let [_, _, w, h] = frame;
    (GRID * (target[0] as f64 / w).max(target[1] as f64 / h))
        .ceil()
        .clamp(1.0, GRID) as usize
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn exact_window([x, y, w, h]: [f64; 4], resolution: usize) -> Option<[usize; 3]> {
    if [x, y, w, h].iter().any(|n| n.fract() != 0.0) {
        return None;
    }
    let side = w.max(h) as usize;
    if side > 2048.min(resolution) {
        return None;
    }
    let limit = EDITING_SIDE - side;
    Some([(x as usize).min(limit), (y as usize).min(limit), side])
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn texture_sample(
    [width, height]: [usize; 2],
    [_, _, w, h]: [f64; 4],
    limit: usize,
) -> ([usize; 2], usize) {
    let scale = (limit as f64 / width.max(height) as f64).min(1.0);
    let resolution = if scale == 1.0 {
        EDITING_SIDE
    } else {
        (GRID * scale * (width as f64 / w).max(height as f64 / h))
            .ceil()
            .clamp(1.0, GRID) as usize
    };
    (scale_for_bake([width, height], scale), resolution)
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn scale_for_bake(dimensions: [usize; 2], scale: f64) -> [usize; 2] {
    dimensions.map(|n| (n as f64 * scale).round_ties_even().max(1.0) as usize)
}
