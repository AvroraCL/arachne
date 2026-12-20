//! Numeric constraints for paint and mask strokes accepted by the workbench.

use super::MIN_EXTENT;
use std::slice::from_raw_parts;

fn unit(value: f64) -> bool {
    (0.0..=1.0).contains(&value)
}

pub(super) fn world_hit([x, y, z, nx, ny, nz]: [f64; 6]) -> bool {
    [x, y, z].into_iter().all(|v| v.abs() <= 1000.0)
        && [nx, ny, nz].into_iter().all(|v| v.abs() <= 2.0)
        && nx.hypot(ny).hypot(nz) > 0.1
}

#[no_mangle]
pub extern "C" fn valid_world_hit(x: f64, y: f64, z: f64, nx: f64, ny: f64, nz: f64) -> bool {
    world_hit([x, y, z, nx, ny, nz])
}

#[no_mangle]
pub extern "C" fn valid_brush_tip(
    angle: f64,
    roundness: f64,
    scatter: f64,
    grain: f64,
    seed: f64,
) -> bool {
    (-180.0..=180.0).contains(&angle)
        && (0.1..=1.0).contains(&roundness)
        && unit(scatter)
        && unit(grain)
        && (0.0..=f64::from(u32::MAX)).contains(&seed)
        && seed.fract() == 0.0
}

#[no_mangle]
pub extern "C" fn valid_brush_settings(
    radius: f64,
    hardness: f64,
    opacity: f64,
    flow: f64,
    spacing: f64,
    uv: bool,
    image: bool,
    mirrored: bool,
    pressure: bool,
    path: bool,
    stamps: usize,
    breaks: usize,
) -> bool {
    let radius_range = if uv && image { 0.5 / 8192.0..=0.5 } else if uv { MIN_EXTENT..=0.125 } else { 0.01..=2.0 };
    radius_range.contains(&radius)
        && unit(hardness)
        && unit(opacity)
        && !(uv && mirrored)
        && (!pressure || (image && uv))
        && (!path
            || (image && uv && (0.01..=1.0).contains(&flow) && (0.05..=2.0).contains(&spacing)))
        && (1..=if path { 2048 } else { 1024 }).contains(&stamps)
        && breaks <= 64
}

pub(super) fn valid_stamp(stamp: &[f64], uv: bool) -> bool {
    if uv {
        return matches!(stamp.len(), 2 | 3) && stamp.iter().copied().all(unit);
    }
    match stamp {
        [x, y, z, nx, ny, nz] => world_hit([*x, *y, *z, *nx, *ny, *nz]),
        [x, y, z, nx, ny, nz, pressure] => {
            unit(*pressure) && world_hit([*x, *y, *z, *nx, *ny, *nz])
        }
        _ => false,
    }
}

/// # Safety
/// The buffer contains length f64s. Break indices come first, then stamp
/// records, each with one length word followed by the supplied coordinates.
#[no_mangle]
pub unsafe extern "C" fn valid_brush_samples(
    input: *const f64,
    length: usize,
    break_count: usize,
    stamp_count: usize,
    uv: bool,
) -> bool {
    let (breaks, mut samples) = unsafe { from_raw_parts(input, length) }.split_at(break_count);
    let mut last = 0.0;
    for &index in breaks {
        if !(index > last && index < stamp_count as f64 && index.fract() == 0.0) {
            return false;
        }
        last = index;
    }
    for _ in 0..stamp_count {
        let Some((&size, tail)) = samples.split_first() else {
            return false;
        };
        let Some((stamp, rest)) = tail.split_at_checked(size as usize) else {
            return false;
        };
        if !valid_stamp(stamp, uv) {
            return false;
        }
        samples = rest;
    }
    samples.is_empty()
}
