//! Pointwise adjustments for the drawing workspace's authored RGB encoding.

use crate::adjustment_hue::{angular_distance, hue_weight};
use crate::composite::{apply_visible_bands, luminance, range, select_blend, set_luminance, NORMAL};
use crate::curve_geometry::{curve_spans, curve_tangents};
use crate::feather_mask::DrawingMask;
use crate::mask::{occupied_ids, DOCUMENT_TILE_PIXELS};
use crate::transfer::WorkingTransfer;
use std::ptr::null_mut;
use std::slice::{from_raw_parts, from_raw_parts_mut};

mod program;
use program::Program;

type Rgb = [f32; 3];
type Curve = [f32; 4096];

struct LayerOptions {
    transfer: WorkingTransfer,
    opacity: f32,
    blend: u8,
}

enum Batch<'a> {
    Rgb(&'a [Rgb], &'a mut [Rgb]),
    Layer {
        target: &'a mut [[f32; 4]],
        mask: Option<MaskCoverage<'a>>,
        options: &'a LayerOptions,
    },
}

const MASK_BAND_PIXELS: usize = DOCUMENT_TILE_PIXELS / 4;

enum MaskCoverage<'a> {
    Dense(&'a [f32]),
    Sampled(&'a [isize], &'a [f32]),
    Replayed(&'a [i32], &'a [f32], usize),
}

impl Batch<'_> {
    fn apply(self, operation: impl Fn(Rgb) -> Rgb) {
        let adjust = |rgb| operation(rgb).map(|c| c.clamp(0.0, 1.0));
        match self {
            Self::Rgb(input, output) => {
                for (out, &rgb) in output.iter_mut().zip(input) {
                    *out = adjust(rgb);
                }
            }
            Self::Layer { target, mask, options } => apply_layer(target, mask, options, adjust),
        }
    }
}

fn apply_layer(
    target: &mut [[f32; 4]], mask: Option<MaskCoverage<'_>>,
    options: &LayerOptions, adjust: impl Fn(Rgb) -> Rgb,
) {
    let transfer = &options.transfer;
    let blend = select_blend(options.blend);
    // Consecutive pixels often have identical straight RGB. Reuse the
    // transformed color in a flat run, even when alpha or mask weight varies.
    let mut last: Option<([u32; 3], Rgb)> = None;
    let mut edit = |pixel: &mut [f32; 4], opacity: f32| {
        let [r, g, b, a] = *pixel;
        if !(a > 0.0) {
            return;
        }
        let base = [r / a, g / a, b / a];
        let key = base.map(f32::to_bits);
        let mixed = match last {
            Some((previous, mixed)) if previous == key => mixed,
            _ => {
                let mut color = adjust(if transfer.active { transfer.encode(base) } else { base });
                if transfer.active {
                    color = transfer.decode(color);
                }
                let mixed = if options.blend == NORMAL { color } else { blend(base, color) };
                last = Some((key, mixed));
                mixed
            }
        };
        for (channel, color) in pixel[..3].iter_mut().zip(mixed) {
            *channel += (color * a - *channel) * opacity;
        }
    };
    if let Some(mask) = mask {
        let mut masked = |id: usize, value: f32| {
            if value > 0.0 {
                edit(&mut target[id], options.opacity * value);
            }
        };
        match mask {
            MaskCoverage::Dense(coverage) => {
                for (id, &value) in coverage.iter().enumerate() {
                    masked(id, value);
                }
            }
            MaskCoverage::Sampled(ids, coverage) => {
                for (&id, &value) in ids.iter().zip(coverage) {
                    masked(id as usize, value);
                }
            }
            MaskCoverage::Replayed(ids, coverage, first) => {
                for (&id, &value) in ids.iter().zip(coverage) {
                    masked(id as usize - first, value);
                }
            }
        }
    } else {
        for pixel in target {
            edit(pixel, options.opacity);
        }
    }
}

fn hue_angle([r, g, b]: Rgb, high: f32, delta: f32) -> f32 {
    let distance = delta.max(1e-7);
    let hue = if high == r {
        (g - b) / distance
    } else if high == g {
        (b - r) / distance + 2.0
    } else {
        (r - g) / distance + 4.0
    };
    // The channel differences are bounded by the distance, so one turn
    // covers the full range of angles from red through magenta.
    let degrees = hue * 60.0;
    if degrees < 0.0 { degrees + 360.0 } else { degrees }
}

fn hue_saturation(rgb: Rgb, [hue, strength, light, center, width, falloff]: [f32; 6]) -> Rgb {
    let (low, high) = range(rgb);
    let delta = high - low;
    let chromatic = delta > 1e-7;
    let angle = hue_angle(rgb, high, delta);
    let turns = (angle + hue) / 360.0;
    // A normalized turn (including 1 after rounding) puts all three
    // channel offsets in [0, 20]. Each crosses the seam at most once.
    let hue = turns - turns.floor();
    let mut lightness = (high + low) * 0.5;
    let mut saturation = (delta / (1.0 - (2.0 * lightness - 1.0).abs()).max(1e-7)).clamp(0.0, 1.0);
    saturation += (if strength >= 0.0 { 1.0 - saturation } else { saturation }) * strength;
    if !chromatic {
        saturation = 0.0;
    }
    lightness += (if light >= 0.0 { 1.0 - lightness } else { lightness }) * light;
    let amplitude = saturation * lightness.min(1.0 - lightness);
    let adjusted = [0.0, 8.0, 4.0].map(|offset| {
        let p = offset + hue * 12.0;
        let p = if p >= 12.0 { p - 12.0 } else { p };
        lightness - amplitude * (p - 3.0).min(9.0 - p).clamp(-1.0, 1.0)
    });
    if center < 0.0 {
        return adjusted;
    }
    if !chromatic {
        return rgb;
    }
    let weight = hue_weight(angle, center, width, falloff);
    std::array::from_fn(|c| rgb[c] + (adjusted[c] - rgb[c]) * weight)
}

fn selective_color(rgb: Rgb, tones: &[(usize, Rgb)], relative: bool) -> Rgb {
    let (low, high) = range(rgb);
    let chroma = high - low;
    let angle = hue_angle(rgb, high, chroma);
    let process = rgb.map(|c| 1.0 - c);
    let mut shift = [0.0; 3];
    // Preserve the original accumulation order: six hue ranges, white,
    // black, then neutral.
    for &(index, tone) in tones {
        let weight = match index {
            6 => (2.0 * low - 1.0).max(0.0),
            7 => (1.0 - 2.0 * high).max(0.0),
            8 => (1.0 - ((high - 0.5).abs() + (low - 0.5).abs())).clamp(0.0, 1.0),
            h => chroma * (1.0 - angular_distance(angle, h as f32 * 60.0) / 60.0).clamp(0.0, 1.0),
        };
        if weight != 0.0 {
            for c in 0..3 {
                let delta = if relative { process[c] * tone[c] } else { tone[c] };
                shift[c] += weight * delta.clamp(-process[c], rgb[c]);
            }
        }
    }
    std::array::from_fn(|c| rgb[c] - shift[c])
}

fn curve(value: f32, lut: Option<&Curve>) -> f32 {
    let Some(lut) = lut else { return value; };
    let scaled = value.clamp(0.0, 1.0) * (lut.len() - 1) as f32;
    let left = scaled as usize;
    let fraction = f64::from(scaled) - left as f64;
    let delta = lut[(left + 1).min(lut.len() - 1)] - lut[left];
    (f64::from(lut[left]) + fraction * f64::from(delta)) as f32
}

fn gamma(value: f32, exponent: f32) -> f32 {
    match exponent {
        1.0 => value,
        0.5 => value.sqrt(),
        2.0 => value * value,
        _ => value.powf(exponent),
    }
}

fn color_balance(rgb: Rgb, shifts: &[Rgb; 3], preserve: bool) -> Rgb {
    let light = luminance(rgb);
    let shadows = (1.0 - 2.0 * light).clamp(0.0, 1.0);
    let highlights = (2.0 * light - 1.0).clamp(0.0, 1.0);
    let midtones = 1.0 - shadows - highlights;
    let color = std::array::from_fn(|c| {
        // Accumulate the three tone banks with the same f32 rounding as
        // the matrix product in the previous compositor.
        let shift = highlights.mul_add(shifts[2][c], midtones.mul_add(shifts[1][c], shadows * shifts[0][c]));
        rgb[c] + shift
    });
    if preserve { set_luminance(color, light) } else { color }
}

fn run(batch: Batch<'_>, program: &Program) {
    match *program {
        Program::Brightness { gain, offset } => batch.apply(|rgb| rgb.map(|c| (c - 0.5) * gain + 0.5 + offset)),
        Program::Hue(hue) => batch.apply(|rgb| hue_saturation(rgb, hue)),
        Program::Selective { ref tones, relative } => batch.apply(|rgb| selective_color(rgb, tones, relative)),
        Program::Gradient { colors, midpoint, reverse } => {
            let widths = [midpoint, 1.0 - midpoint];
            let slope: [[f64; 3]; 2] = std::array::from_fn(|i| {
                std::array::from_fn(|c| (colors[i + 1][c] - colors[i][c]) / widths[i])
            });
            batch.apply(|rgb| {
                let tone = luminance(rgb);
                let tone = f64::from(if reverse { 1.0 - tone } else { tone }).clamp(0.0, 1.0);
                let row = usize::from(tone >= midpoint);
                let delta = tone - if row == 0 { 0.0 } else { midpoint };
                std::array::from_fn(|c| (colors[row][c] + delta * slope[row][c]) as f32)
            });
        }
        Program::Invert => batch.apply(|rgb| rgb.map(|c| 1.0 - c)),
        Program::Posterize(levels) => batch.apply(|rgb| rgb.map(|c| (c * levels).round_ties_even() / levels)),
        Program::Curves(ref luts) => {
            let [master, red, green, blue] = luts.each_ref().map(|lut| lut.as_deref());
            batch.apply(|rgb| {
                let [r, g, b] = rgb.map(|value| curve(value, master));
                [curve(r, red), curve(g, green), curve(b, blue)]
            });
        }
        Program::Levels { values: [low, span, out_low, out_span, exponent], channel } => {
            let adjust = |c: f32| out_low + gamma(((c - low) / span).clamp(0.0, 1.0), exponent) * out_span;
            if let Some(channel) = channel {
                batch.apply(|mut rgb| { rgb[channel] = adjust(rgb[channel]); rgb });
            } else {
                batch.apply(|rgb| rgb.map(adjust));
            }
        }
        Program::Exposure([gain, offset, exponent]) => {
            batch.apply(|rgb| rgb.map(|c| gamma((c * gain + offset).max(0.0), exponent)));
        }
        Program::BlackWhite([r, g, b]) => batch.apply(|[x, y, z]| [x * r + y * g + z * b; 3]),
        Program::Balance { shifts, preserve } => batch.apply(|rgb| color_balance(rgb, &shifts, preserve)),
    }
}

pub struct PreparedAdjustment(Program);

impl PreparedAdjustment {
    pub(crate) fn authored(input: &serde_json::Value) -> Result<(Self, bool), &'static str> {
        Program::authored(input).map(|(program, neutral)| (Self(program), neutral))
            .ok_or("绘制调色层参数无效")
    }

    pub(crate) fn apply(
        &self, target: &mut [[f32; 4]], space: &str, opacity: f32, blend: u8,
        mask: Option<&DrawingMask>, parallel_masks: bool,
    ) {
        let space = if matches!(self.0, Program::Exposure(_)) { "linear" } else { space };
        let options = LayerOptions { transfer: WorkingTransfer::new(space), opacity, blend };
        let Some(mask) = mask else {
            apply_visible_bands(target, None, |_, pixels| {
                run(Batch::Layer { target: pixels, mask: None, options: &options }, &self.0);
            });
            return;
        };
        let parallel = parallel_masks && target.len() >= 2 * MASK_BAND_PIXELS
            && std::thread::available_parallelism().is_ok_and(|n| n.get() > 1);
        if let Some((ids, coverage)) = unsafe { mask.sparse_coverage(target.len()) } {
            self.apply_replayed(target, ids, coverage, &options, parallel);
        } else {
            self.apply_sampled(target, mask, &options, parallel);
        }
    }

    // Replayed IDs are sorted and unique. Partition their borrowed
    // coverage by the same boundaries as the destination pixels.
    fn apply_replayed(
        &self, target: &mut [[f32; 4]], ids: &[i32], coverage: &[f32], options: &LayerOptions,
        parallel: bool,
    ) {
        if !parallel || ids.len() < 2 * MASK_BAND_PIXELS {
            run(Batch::Layer {
                target, mask: Some(MaskCoverage::Replayed(ids, coverage, 0)), options,
            }, &self.0);
            return;
        }
        let first = ids[0] as usize;
        let last = ids[ids.len() - 1] as usize;
        crate::pixel_bands::for_each_band(&mut target[first..=last], MASK_BAND_PIXELS, |offset, pixels| {
            let start = first + offset;
            let lo = ids.partition_point(|&id| (id as usize) < start);
            let hi = ids.partition_point(|&id| (id as usize) < start + pixels.len());
            let mask = MaskCoverage::Replayed(&ids[lo..hi], &coverage[lo..hi], start);
            run(Batch::Layer { target: pixels, mask: Some(mask), options }, &self.0);
        });
    }

    fn apply_sampled(
        &self, target: &mut [[f32; 4]], mask: &DrawingMask, options: &LayerOptions, parallel: bool,
    ) {
        // Read each mask tile in authored order on this thread. Only the
        // materialized weights and disjoint colors go to worker threads.
        const BATCH: usize = 4 * DOCUMENT_TILE_PIXELS;
        let count = target.len();
        let mut scratch = Vec::new();
        let mut ids = Vec::with_capacity(count.min(DOCUMENT_TILE_PIXELS));
        let mut dense = Vec::new();
        for batch in (0..count).step_by(BATCH) {
            let end = count.min(batch + BATCH);
            dense.clear();
            for start in (batch..end).step_by(DOCUMENT_TILE_PIXELS) {
                let stop = (start + DOCUMENT_TILE_PIXELS).min(end);
                occupied_ids(&target[start..stop], start, &mut ids);
                if ids.is_empty() {
                    continue;
                }
                if !parallel || ids.len() < 2 * MASK_BAND_PIXELS {
                    let weights = unsafe { mask.weights(&ids, &mut scratch) };
                    run(Batch::Layer {
                        target, mask: Some(MaskCoverage::Sampled(&ids, weights)), options,
                    }, &self.0);
                    continue;
                }
                // Leave gaps for sparse or empty tiles at zero. This caps
                // dense coverage at 2 MiB even for the full editing grid.
                if dense.is_empty() {
                    dense.reserve_exact(count.min(BATCH));
                }
                dense.resize(stop - batch, 0.0);
                if ids.len() == stop - start {
                    unsafe { mask.read(|i| ids[i], &mut dense[start - batch..]) };
                } else {
                    let weights = unsafe { mask.weights(&ids, &mut scratch) };
                    for (&id, &weight) in ids.iter().zip(weights) {
                        dense[id as usize - batch] = weight;
                    }
                }
            }
            crate::pixel_bands::for_each_band(&mut target[batch..batch + dense.len()], MASK_BAND_PIXELS, |offset, pixels| {
                let weights = &dense[offset..offset + pixels.len()];
                run(Batch::Layer {
                    target: pixels, mask: Some(MaskCoverage::Dense(weights)), options,
                }, &self.0);
            });
        }
    }
}

/// # Safety
/// Input is readable JSON for a point adjustment and neutral is writable.
#[no_mangle]
pub unsafe extern "C" fn arachne_prepare_adjustment_v1(
    input: *const u8, length: usize, neutral: &mut bool,
) -> *mut PreparedAdjustment {
    let Some((program, identity)) = Program::compile(unsafe { from_raw_parts(input, length) }) else {
        return null_mut();
    };
    *neutral = identity;
    Box::into_raw(Box::new(PreparedAdjustment(program)))
}

/// # Safety
/// Program is live and RGB inputs and outputs have count disjoint entries.
#[no_mangle]
pub unsafe extern "C" fn arachne_apply_adjustment_rgb_v1(
    program: &PreparedAdjustment, input: *const Rgb, output: *mut Rgb, count: usize,
) {
    let (input, output) = unsafe { (from_raw_parts(input, count), from_raw_parts_mut(output, count)) };
    run(Batch::Rgb(input, output), &program.0);
}

/// # Safety
/// Target has count writable RGBA pixels, space has space_length readable
/// bytes and blend is a valid mode. Mask data is valid for target IDs and
/// disjoint from target.
#[no_mangle]
pub unsafe extern "C" fn arachne_apply_adjustment_layer_v3(
    program: &PreparedAdjustment, target: *mut [f32; 4], count: usize,
    space: *const u8, space_length: usize, opacity: f32, blend: u8, mask: Option<&DrawingMask>,
) -> bool {
    let Ok(space) = std::str::from_utf8(unsafe { from_raw_parts(space, space_length) }) else { return false };
    let target = unsafe { from_raw_parts_mut(target, count) };
    program.apply(target, space, opacity, blend, mask, true);
    true
}

/// # Safety
/// Program was returned by arachne_prepare_adjustment_v1 and is still live.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_adjustment_v1(program: *mut PreparedAdjustment) {
    drop(unsafe { Box::from_raw(program) });
}

/// Build the monotone cubic table for an authored master or channel curve.
/// # Safety
/// Points contain count pairs with strictly increasing x from 0 to 255.
/// Count is at least two. The independent output is a writable 4096-value
/// table.
#[no_mangle]
pub unsafe extern "C" fn arachne_curve_lut_v1(
    points: *const [f64; 2], count: usize, output: *mut Curve,
) {
    let points = unsafe { from_raw_parts(points, count) };
    make_curve(points, unsafe { &mut *output });
}

fn make_curve(points: &[[f64; 2]], output: &mut Curve) {
    let count = points.len();
    let spans = curve_spans(points);
    let tangents = curve_tangents(points, &spans);
    let mut i = 0;
    let last = output.len() - 1;
    let step = 255.0 / last as f64;
    for (index, value) in output.iter_mut().enumerate() {
        let x = if index == last { 255.0 } else { index as f64 * step };
        while i + 1 < count - 1 && points[i + 1][0] <= x {
            i += 1;
        }
        let h = spans[i];
        let t = (x - points[i][0]) / h;
        let t2 = t * t;
        let t3 = t2 * t;
        let y = (2.0 * t3 - 3.0 * t2 + 1.0) * points[i][1]
            + (t3 - 2.0 * t2 + t) * h * tangents[i]
            + (-2.0 * t3 + 3.0 * t2) * points[i + 1][1]
            + (t3 - t2) * h * tangents[i + 1];
        *value = (y / 255.0).clamp(0.0, 1.0) as f32;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::feather_mask::{AuthoredMask, AuthoredMaskSource, DEFAULT_MASK_SPACE};
    use crate::mask_replay::MaskPixels;

    #[test]
    fn hue_cycles_preserve_sector_edges_and_negative_turns() {
        for rgb in [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.], [1., 0., 1.], [1., 0., 1e-8]] {
            let (low, high) = range(rgb);
            let [r, g, b] = rgb;
            let distance = high - low;
            let sector = if high == r { (g - b) / distance }
                else if high == g { (b - r) / distance + 2. }
                else { (r - g) / distance + 4. };
            let angle = (sector * 60.).rem_euclid(360.);
            assert_eq!(hue_angle(rgb, high, distance).to_bits(), angle.to_bits());
            for shift in [-720., -360., -180., -60., -0.00001, 0., 120., 180., 360., 720.] {
                let hue = ((angle + shift) / 360.).rem_euclid(1.);
                let expected = [0., 8., 4.].map(|offset| {
                    let p = (offset + hue * 12.).rem_euclid(12.);
                    0.5 - 0.5 * (p - 3.).min(9. - p).clamp(-1., 1.)
                });
                let actual = hue_saturation(rgb, [shift, 0., 0., -1., 30., 20.]);
                assert_eq!(actual.map(f32::to_bits), expected.map(f32::to_bits));
            }
        }
    }

    #[test]
    fn unmasked_bands_match_single_pass_including_transparent_margins() {
        let count = 2 * DOCUMENT_TILE_PIXELS + 41;
        let mut actual = vec![[0.25, -0., 0.75, 0.]; count];
        for (i, p) in actual[7..count - 12].iter_mut().enumerate() {
            let alpha = [0., 0.5, 1.][i % 3];
            let tone = ((i / 37) % 17) as f32 / 16.;
            *p = [tone * alpha, 0.3 * alpha, 0.6 * alpha, alpha];
        }
        let adjustment = PreparedAdjustment(Program::Invert);
        let mut expected = actual.clone();
        let blend = crate::drawing_blend_mode::OVERLAY;
        let options = LayerOptions {
            transfer: WorkingTransfer::new("display-p3"),
            opacity: 0.73,
            blend,
        };
        run(Batch::Layer { target: &mut expected, mask: None, options: &options }, &adjustment.0);
        adjustment.apply(&mut actual, "display-p3", 0.73, blend, None, true);
        for (a, b) in actual.iter().zip(expected) {
            assert_eq!(a.map(f32::to_bits), b.map(f32::to_bits));
        }
    }

    #[test]
    fn sampled_bands_match_one_pass_across_sparse_gaps_and_partial_tiles() {
        let side = 785;
        let grid = [side, side, 0, 0];
        let sources = [AuthoredMaskSource {
            pixels: MaskPixels::rectangles(side, &[([9, 71, 5, 750], 0.54, 0.92)]),
            grid, space: DEFAULT_MASK_SPACE, step: 0,
        }];
        let authored = AuthoredMask {
            grid, current: DEFAULT_MASK_SPACE, gradient: None,
            base: 0.25, density: 0.7, feather: 0., transformed: false, warps: Vec::new(),
        };
        let adjustment = PreparedAdjustment(Program::Invert);
        let mut actual: Vec<_> = (0..side * side).map(|i| {
            let alpha = match i / DOCUMENT_TILE_PIXELS {
                1 => 0.,
                2 if i % 29 != 0 => 0.,
                3 if i % 3 == 0 => 0.,
                _ => 0.75,
            };
            [(i % 17) as f32 * 0.04, 0.25, 0.35, alpha]
        }).collect();
        let mut expected = actual.clone();
        let blend = crate::drawing_blend_mode::OVERLAY;
        let options = LayerOptions {
            transfer: WorkingTransfer::new("display-p3"), opacity: 0.73, blend,
        };
        authored.read(&sources, |mask| {
            let mut serial = actual.clone();
            adjustment.apply(&mut serial, "display-p3", options.opacity, blend, mask, false);
            adjustment.apply(&mut actual, "display-p3", options.opacity, blend, mask, true);
            assert!(actual == serial);
            let mut ids = Vec::new();
            occupied_ids(&expected, 0, &mut ids);
            let mut scratch = Vec::new();
            let weights = unsafe { mask.unwrap().weights(&ids, &mut scratch) };
            run(Batch::Layer {
                target: &mut expected, mask: Some(MaskCoverage::Sampled(&ids, weights)), options: &options,
            }, &adjustment.0);
        });
        for (a, b) in actual.iter().zip(expected) {
            assert_eq!(a.map(f32::to_bits), b.map(f32::to_bits));
        }
    }

    #[test]
    fn replayed_bands_keep_offsets_for_disjoint_mask_rectangles() {
        let side = 512;
        let grid = [side, side, 0, 0];
        let sources = [AuthoredMaskSource {
            pixels: MaskPixels::rectangles(side, &[
                ([15, 435, 11, 144], 0.85, 0.57),
                ([106, 366, 330, 489], 0.31, 0.67),
            ]),
            grid, space: DEFAULT_MASK_SPACE, step: 0,
        }];
        let authored = AuthoredMask {
            grid, current: DEFAULT_MASK_SPACE, gradient: None,
            base: 0., density: 1., feather: 0., transformed: false, warps: Vec::new(),
        };
        let adjustment = PreparedAdjustment(Program::Invert);
        let mut actual = vec![[0.12, 0.34, 0.56, 0.75]; side * side];
        let mut expected = actual.clone();
        authored.read(&sources, |mask| {
            adjustment.apply(&mut actual, "srgb", 0.73, NORMAL, mask, true);
            let (ids, values) = unsafe { mask.unwrap().sparse_coverage(expected.len()) }.unwrap();
            assert!(ids.len() > DOCUMENT_TILE_PIXELS / 2);
            let options = LayerOptions {
                transfer: WorkingTransfer::new("srgb"), opacity: 0.73, blend: NORMAL,
            };
            run(Batch::Layer {
                target: &mut expected, mask: Some(MaskCoverage::Replayed(ids, values, 0)), options: &options,
            }, &adjustment.0);
        });
        assert!(actual == expected);
    }

    #[test]
    fn sparse_adjustment_matches_sampled_coverage() {
        let side = 48;
        let grid = [side, side, 0, 0];
        let count = side * side;
        let sources = [AuthoredMaskSource {
            pixels: MaskPixels::rectangles(side, &[
                ([4, 31, 3, 18], 0.54, 0.92),
                ([12, 24, 6, 21], 0.82, 0.15),
                ([18, 27, 21, 23], 1.0, 0.0),
            ]),
            grid,
            space: DEFAULT_MASK_SPACE,
            step: 0,
        }];
        let adjustment = PreparedAdjustment::authored(&serde_json::json!({"type":"invert"})).unwrap().0;
        let input: Vec<_> = (0..count).map(|i| {
            let alpha = [0.0, 0.5, 1.0][i % 3];
            let tone = (i % 17) as f32 / 16.0;
            [alpha * tone, alpha * 0.3, alpha * 0.6, alpha]
        }).collect();
        let indices: Vec<_> = (0..count as isize).collect();
        for (base, density, feather, sparse) in [
            (0.0, 1.0, 0.0, true),
            (0.0, 0.7, 0.0, false),
            (0.25, 1.0, 0.0, false),
            (0.0, 1.0, 18.0, false),
        ] {
            let authored = AuthoredMask {
                grid, current: DEFAULT_MASK_SPACE, gradient: None, base, density, feather,
                transformed: false, warps: Vec::new(),
            };
            authored.read(&sources, |mask| {
                let mask = mask.unwrap();
                assert_eq!(unsafe { mask.sparse_coverage(count) }.is_some(), sparse);
                assert!(unsafe { mask.sparse_coverage(count - 1) }.is_none());
                let mut coverage = Vec::new();
                let weights = unsafe { mask.weights(&indices, &mut coverage) };
                for (space, blend) in [("srgb", NORMAL), ("display-p3", crate::drawing_blend_mode::OVERLAY)] {
                    let mut actual = input.clone();
                    let mut expected = input.clone();
                    let opacity = 0.63;
                    adjustment.apply(&mut actual, space, opacity, blend, Some(mask), true);
                    let options = LayerOptions { transfer: WorkingTransfer::new(space), opacity, blend };
                    run(Batch::Layer {
                        target: &mut expected, mask: Some(MaskCoverage::Sampled(&indices, weights)), options: &options,
                    }, &adjustment.0);
                    assert_eq!(actual, expected);
                }
            });
        }
    }
}
