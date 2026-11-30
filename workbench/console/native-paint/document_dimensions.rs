//! Dimensions and sampling plans for the shared drawing grid.

pub(crate) const EDITING_SIDE: usize = 4096;
pub(crate) const GRID: f64 = EDITING_SIDE as f64;

pub(crate) fn default_frame(width: f64, height: f64) -> [f64; 4] {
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
