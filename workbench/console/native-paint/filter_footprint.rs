//! Shared by the compositor and the browser's dirty-region planner.
use serde_json::Value;

pub(crate) fn gaussian_box(radius: f64) -> (usize, f64) {
    let variance = radius * radius / 3.0;
    let half = (((1.0 + 12.0 * variance).sqrt() - 1.0) / 2.0).floor();
    let inner_variance = half * (half + 1.0) / 3.0;
    let edge = (2.0 * half + 1.0) * (variance - inner_variance)
        / (2.0 * ((half + 1.0) * (half + 1.0) - variance));
    (half as usize, edge.clamp(0.0, 1.0))
}

/// A fractional box samples one extra pixel on either side, three times.
/// Stack these margins in layer order, including for sharpen's low-pass copy.
pub(crate) fn filter_margin(adjustment: &Value, density: usize) -> Option<usize> {
    match adjustment["type"].as_str() {
        Some("gaussianBlur" | "unsharpMask") => {
            let radius = adjustment["radius"].as_f64()?;
            if !(0.0..=256.0).contains(&radius) {
                return None;
            }
            if radius == 0.0 {
                return Some(0);
            }
            let reach = 3 * (gaussian_box(radius * density as f64).0 + 1);
            Some(reach.div_ceil(density))
        }
        Some("motionBlur") => {
            let r = adjustment["radius"].as_f64()?;
            ((0.0..=256.0).contains(&r) && r.fract() == 0.0).then_some(r as usize)
        }
        Some("linearArray") => {
            let copies = adjustment["count"].as_f64()?;
            if !(1.0..=64.0).contains(&copies) || copies.fract() != 0.0 {
                return None;
            }
            let mut reach = 0;
            for axis in ["offsetX", "offsetY"] {
                let delta = adjustment[axis].as_f64()?.abs();
                if delta > 4096.0 || delta.fract() != 0.0 {
                    return None;
                }
                reach = reach.max(delta as usize);
            }
            Some((reach * (copies as usize - 1)).min(4096))
        }
        _ => Some(0),
    }
}

/// Styles and mask blur consume the same margin on top of spatial
/// adjustments. Keep native and browser tile planning in editing pixels.
pub(crate) fn style_margin(outline: f64, shadow: Option<[f64; 3]>) -> usize {
    let shifted = shadow.map_or(0., |[x, y, blur]| x.abs().max(y.abs()) + 3. * blur + 2.);
    (outline + shifted).ceil() as usize
}

pub(crate) fn mask_margin(feather: f64, density: usize) -> usize {
    if feather <= 0. {
        return 0;
    }
    let reach = 3 * (gaussian_box(feather * density as f64).0 + 1);
    reach.div_ceil(density)
}

/// Sizes in editing-grid units. Keep the base budget at 2048 physical
/// pixels and reserve at most one max-radius halo on each side. A scratch
/// plane must never exceed a full editing grid, even in a magnified view.
pub(crate) fn preview_limit(margin: usize, density: usize) -> usize {
    (2048 / density + 2 * margin.min(3 * 256)).min(4096 / density)
}
