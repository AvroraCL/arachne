//! Drawing-layer blending in straight RGB and premultiplied RGBA.

pub(crate) const NORMAL: u8 = 0;
const MULTIPLY: u8 = 1;
const SCREEN: u8 = 2;
const OVERLAY: u8 = 3;
const HARD_LIGHT: u8 = 4;
const SOFT_LIGHT: u8 = 5;
const DARKEN: u8 = 6;
const LIGHTEN: u8 = 7;
const COLOR_DODGE: u8 = 8;
const COLOR_BURN: u8 = 9;
const LINEAR_DODGE: u8 = 10;
const LINEAR_BURN: u8 = 11;
const DIFFERENCE: u8 = 12;
const EXCLUSION: u8 = 13;
const SUBTRACT: u8 = 14;
const DIVIDE: u8 = 15;
const COLOR: u8 = 16;
const LUMINOSITY: u8 = 17;
const HUE: u8 = 18;
const SATURATION: u8 = 19;

macro_rules! dispatch {
    ($mode:expr, $kernel:ident($($argument:expr),*)) => {
        match $mode {
            NORMAL => $kernel::<NORMAL>($($argument),*),
            MULTIPLY => $kernel::<MULTIPLY>($($argument),*),
            SCREEN => $kernel::<SCREEN>($($argument),*),
            OVERLAY => $kernel::<OVERLAY>($($argument),*),
            HARD_LIGHT => $kernel::<HARD_LIGHT>($($argument),*),
            SOFT_LIGHT => $kernel::<SOFT_LIGHT>($($argument),*),
            DARKEN => $kernel::<DARKEN>($($argument),*),
            LIGHTEN => $kernel::<LIGHTEN>($($argument),*),
            COLOR_DODGE => $kernel::<COLOR_DODGE>($($argument),*),
            COLOR_BURN => $kernel::<COLOR_BURN>($($argument),*),
            LINEAR_DODGE => $kernel::<LINEAR_DODGE>($($argument),*),
            LINEAR_BURN => $kernel::<LINEAR_BURN>($($argument),*),
            DIFFERENCE => $kernel::<DIFFERENCE>($($argument),*),
            EXCLUSION => $kernel::<EXCLUSION>($($argument),*),
            SUBTRACT => $kernel::<SUBTRACT>($($argument),*),
            DIVIDE => $kernel::<DIVIDE>($($argument),*),
            COLOR => $kernel::<COLOR>($($argument),*),
            LUMINOSITY => $kernel::<LUMINOSITY>($($argument),*),
            HUE => $kernel::<HUE>($($argument),*),
            SATURATION => $kernel::<SATURATION>($($argument),*),
            _ => unreachable!(),
        }
    }
}

fn blend_channel<const MODE: u8>(back: f32, source: f32) -> f32 {
    match MODE {
        NORMAL => source,
        MULTIPLY => back * source,
        SCREEN => back + source - back * source,
        OVERLAY if back <= 0.5 => 2.0 * back * source,
        HARD_LIGHT if source <= 0.5 => 2.0 * back * source,
        OVERLAY | HARD_LIGHT => 1.0 - 2.0 * (1.0 - back) * (1.0 - source),
        SOFT_LIGHT if source <= 0.5 => back - (1.0 - 2.0 * source) * back * (1.0 - back),
        SOFT_LIGHT => {
            let curve = if back <= 0.25 {
                ((16.0 * back - 12.0) * back + 4.0) * back
            } else {
                back.max(0.0).sqrt()
            };
            back + (2.0 * source - 1.0) * (curve - back)
        }
        DARKEN => back.min(source),
        LIGHTEN => back.max(source),
        COLOR_DODGE if back <= 0.0 => 0.0,
        COLOR_DODGE => (back / (1.0 - source).max(1e-8)).min(1.0),
        COLOR_BURN if back >= 1.0 => 1.0,
        COLOR_BURN => 1.0 - ((1.0 - back) / source.max(1e-8)).min(1.0),
        LINEAR_DODGE => (back + source).min(1.0),
        LINEAR_BURN => (back + source - 1.0).max(0.0),
        DIFFERENCE => (back - source).abs(),
        EXCLUSION => back + source - 2.0 * back * source,
        SUBTRACT => (back - source).max(0.0),
        DIVIDE => (back / source.max(1e-8)).min(1.0),
        _ => unreachable!(),
    }
}

pub(crate) fn range([r,g,b]: [f32; 3]) -> (f32, f32) {
    (r.min(g).min(b), r.max(g).max(b))
}

pub(crate) fn luminance([r,g,b]: [f32; 3]) -> f32 {
    r * 0.3 + g * 0.59 + b * 0.11
}

pub(crate) fn set_luminance(rgb: [f32; 3], target: f32) -> [f32; 3] {
    let shift = target - luminance(rgb);
    let mut shifted = rgb.map(|value| value + shift);
    let (low, high) = range(shifted);
    if low < 0.0 {
        shifted = shifted.map(|value| target + (value - target) * target / (target - low).max(1e-8));
    }
    if high > 1.0 {
        shifted = shifted.map(|value| target + (value - target) * (1.0 - target) / (high - target).max(1e-8));
    }
    shifted.map(|value| value.clamp(0.0, 1.0))
}

fn set_saturation(rgb: [f32; 3], desired: [f32; 3]) -> [f32; 3] {
    let (low, high) = range(rgb);
    let (goal_low, goal_high) = range(desired);
    let span = high - low;
    let scale = if span > 0.0 { (goal_high - goal_low) / span } else { 0.0 };
    rgb.map(|value| (value - low) * scale)
}

fn blend<const MODE: u8>(base: [f32; 3], source: [f32; 3]) -> [f32; 3] {
    match MODE {
        COLOR => set_luminance(source, luminance(base)),
        LUMINOSITY => set_luminance(base, luminance(source)),
        HUE => set_luminance(set_saturation(source, base), luminance(base)),
        SATURATION => set_luminance(set_saturation(base, source), luminance(base)),
        _ => std::array::from_fn(|c| blend_channel::<MODE>(base[c], source[c])),
    }
}

pub(crate) type BlendRgb = fn([f32; 3], [f32; 3]) -> [f32; 3];

pub(crate) fn select_blend(mode: u8) -> BlendRgb {
    fn function<const MODE: u8>() -> BlendRgb {
        blend::<MODE>
    }
    dispatch!(mode, function())
}

pub(crate) fn composite<const MODE: u8>(
    back: &mut [f32; 4],
    source: &[f32; 4],
    opacity: f32,
    clipped: bool,
) {
    let back_alpha = back[3];
    let source_alpha = source[3] * opacity;
    let remaining = 1.0 - source_alpha;
    if MODE == NORMAL && !clipped {
        for channel in 0..3 {
            back[channel] = back[channel] * remaining + source[channel] * opacity;
        }
    } else {
        let ink = std::array::from_fn(|c| if source[3] > 0.0 { source[c] / source[3] } else { 0.0 });
        let base = std::array::from_fn(|c| if back_alpha > 0.0 { back[c] / back_alpha } else { 0.0 });
        for (channel, mixed) in blend::<MODE>(base, ink).into_iter().enumerate() {
            if clipped {
                back[channel] += (mixed * back_alpha - back[channel]) * source_alpha;
            } else {
                let premult = source_alpha * ((1.0 - back_alpha) * ink[channel] + back_alpha * mixed);
                back[channel] = back[channel] * remaining + premult;
            }
        }
    }
    if !clipped {
        back[3] = source_alpha + back_alpha * remaining;
    }
}

fn tile<const MODE: u8>(
    target: &mut [[f32; 4]],
    ids: &[isize],
    source: &[[f32; 4]],
    opacity: f32,
    weights: Option<&[f32]>,
    clipped: bool,
) {
    if let Some(weights) = weights {
        for ((&id, pixel), &weight) in ids.iter().zip(source).zip(weights) {
            composite::<MODE>(&mut target[id as usize], pixel, weight, clipped);
        }
    } else {
        for (&id, pixel) in ids.iter().zip(source) {
            composite::<MODE>(&mut target[id as usize], pixel, opacity, clipped);
        }
    }
}

/// # Safety
/// The target is aligned and writable for target_len pixels and does not
/// overlap its inputs. IDs are distinct, valid target indices. Other arrays
/// have count elements. Mask may be null for a constant opacity. Mode is
/// a valid mode code. V1 implementations before the extended modes only
/// accept the first four codes.
#[no_mangle]
pub unsafe extern "C" fn arachne_composite_tile_v2(
    target: *mut [f32; 4],
    target_len: usize,
    ids: *const isize,
    source: *const [f32; 4],
    count: usize,
    opacity: f32,
    mask: *const f32,
    mode: u8,
    clipped: bool,
) {
    use std::slice::{from_raw_parts, from_raw_parts_mut};
    let (target, ids, source) = unsafe {
        (
            from_raw_parts_mut(target, target_len),
            from_raw_parts(ids, count),
            from_raw_parts(source, count),
        )
    };
    let weights = if mask.is_null() { None } else { Some(unsafe { from_raw_parts(mask, count) }) };
    dispatch!(mode, tile(target, ids, source, opacity, weights, clipped));
}

/// # Safety
/// Same buffers as V2. Only modes 0 through 3 are used by V1 callers.
#[no_mangle]
pub unsafe extern "C" fn arachne_composite_tile_v1(
    target: *mut [f32; 4], target_len: usize, ids: *const isize, source: *const [f32; 4],
    count: usize, opacity: f32, mask: *const f32, mode: u8, clipped: bool,
) {
    unsafe { arachne_composite_tile_v2(target, target_len, ids, source, count, opacity, mask, mode, clipped) };
}

fn blend_pixels<const MODE: u8>(base: &[[f32; 3]], source: &[[f32; 3]], output: &mut [[f32; 3]]) {
    for ((&base, &source), out) in base.iter().zip(source).zip(output) {
        *out = blend::<MODE>(base, source);
    }
}

/// # Safety
/// All three buffers contain count initialized RGB triples. The writable
/// output does not alias the inputs. Mode is a valid mode code.
#[no_mangle]
pub unsafe extern "C" fn arachne_blend_rgb_v1(
    base: *const [f32; 3], source: *const [f32; 3], count: usize, mode: u8, output: *mut [f32; 3],
) {
    use std::slice::{from_raw_parts, from_raw_parts_mut};
    let (base, source, output) = unsafe {
        (from_raw_parts(base, count), from_raw_parts(source, count), from_raw_parts_mut(output, count))
    };
    dispatch!(mode, blend_pixels(base, source, output));
}
