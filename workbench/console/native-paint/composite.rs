//! Drawing-layer blending in straight RGB and premultiplied RGBA.

use crate::edge::clean_edge_pixel;
use crate::feather_mask::DrawingMask;
use crate::layer_styles::{blend_style_mode, StyleBlend, StylePlan};
use crate::mask::{occupied_ids, DOCUMENT_TILE_PIXELS};
use crate::transfer::{gray, WorkingTransfer};

pub(crate) use crate::drawing_blend_mode::{drawing_blend_mode, NORMAL};
use crate::drawing_blend_mode::{
    COLOR, COLOR_BURN, COLOR_DODGE, DARKEN, DIFFERENCE, DIVIDE, EXCLUSION, HARD_LIGHT, HUE,
    LIGHTEN, LINEAR_BURN, LINEAR_DODGE, LUMINOSITY, MULTIPLY, OVERLAY, SATURATION, SCREEN,
    SOFT_LIGHT, SUBTRACT,
};

// The storage and the public blend operator codes remain linear. Only an
// explicitly tagged paint layer can request compositing in sRGB code values.
pub(crate) const SRGB_BLEND: u8 = 0x20;
const NORMAL_SRGB: u8 = NORMAL | SRGB_BLEND;
const _: () = assert!(SATURATION < SRGB_BLEND);

macro_rules! dispatch {
    ($mode:expr, $kernel:ident $args:tt) => {
        dispatch!(@modes $mode, $kernel $args; NORMAL, MULTIPLY, SCREEN, OVERLAY,
            HARD_LIGHT, SOFT_LIGHT, DARKEN, LIGHTEN, COLOR_DODGE, COLOR_BURN,
            LINEAR_DODGE, LINEAR_BURN, DIFFERENCE, EXCLUSION, SUBTRACT, DIVIDE,
            COLOR, LUMINOSITY, HUE, SATURATION)
    };
    (@modes $mode:expr, $kernel:ident $args:tt; $($op:ident),*) => {
        match $mode {
            $($op => $kernel::<$op> $args,)*
            $(m if m == ($op | SRGB_BLEND) => $kernel::<{ $op | SRGB_BLEND }> $args,)*
            _ => unreachable!(),
        }
    }
}

macro_rules! channel_blend {
    ($function:ident, $ty:ty) => {
        fn $function<const MODE: u8>(back: $ty, source: $ty) -> $ty {
            match MODE & !SRGB_BLEND {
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
    };
}
channel_blend!(blend_channel, f32);
channel_blend!(blend_channel_f64, f64);

pub(crate) type ChannelBlend32 = fn(f32, f32) -> f32;
pub(crate) type ChannelBlend64 = fn(f64, f64) -> f64;

pub(crate) fn select_channel_blend(mode: u8) -> (ChannelBlend32, ChannelBlend64) {
    fn pair<const MODE: u8>() -> (ChannelBlend32, ChannelBlend64) {
        (blend_channel::<MODE>, blend_channel_f64::<MODE>)
    }
    dispatch!(mode, pair())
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
    match MODE & !SRGB_BLEND {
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
    if MODE & SRGB_BLEND != 0 && back_alpha > 0. && source_alpha > 0.
        && (MODE != NORMAL_SRGB || source_alpha < 1.) {
        // Blend the overlap in straight, encoded colors, then factor in
        // uncovered source pixels. A clipping base keeps its own alpha.
        let alpha = if clipped { back_alpha } else { source_alpha + back_alpha * remaining };
        let weight = if clipped { source_alpha } else { source_alpha / alpha };
        let base = straight(back).map(crate::transfer::encode_srgb);
        let ink = straight(source).map(crate::transfer::encode_srgb);
        let mixed = blend::<MODE>(base, ink);
        for channel in 0..3 {
            let color = if clipped || MODE == NORMAL_SRGB {
                mixed[channel]
            } else {
                ink[channel] + back_alpha * (mixed[channel] - ink[channel])
            };
            let value = base[channel] + (color - base[channel]) * weight;
            back[channel] = crate::transfer::decode_srgb64(f64::from(value)) as f32 * alpha;
        }
    } else if matches!(MODE, NORMAL | NORMAL_SRGB) && !clipped {
        for channel in 0..3 {
            back[channel] = back[channel] * remaining + source[channel] * opacity;
        }
    } else {
        let ink = straight(source);
        let base = straight(back);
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

pub(crate) fn straight(pixel: &[f32; 4]) -> [f32; 3] {
    let [r,g,b,a] = *pixel;
    if a > 0.0 { [r / a, g / a, b / a] } else { [0.0; 3] }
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

#[repr(C)]
#[derive(serde::Deserialize)]
pub struct ToneOptions {
    source: [u8; 4],
    backdrop: [u8; 4],
}

#[derive(Clone)]
struct ToneRange {
    stops: [f32; 4],
    neutral: bool,
    previous: Option<([u32; 3], f32)>,
}

impl ToneRange {
    fn new(stops: [u8; 4]) -> Self {
        Self {
            stops: stops.map(f32::from),
            neutral: stops == [0, 0, 255, 255],
            previous: None,
        }
    }

    fn coverage(&mut self, pixel: &[f32; 4], transfer: &WorkingTransfer) -> f32 {
        if self.neutral {
            return 1.0;
        }
        let rgb = straight(pixel);
        let key = rgb.map(f32::to_bits);
        if let Some((previous, coverage)) = self.previous {
            if previous == key {
                return coverage;
            }
        }
        let light = gray(transfer.encode(rgb)) * 255.0;
        let [low, full_low, full_high, high] = self.stops;
        let dark = if full_low > low {
            ((light - low) / (full_low - low)).clamp(0.0, 1.0)
        } else {
            u8::from(light >= low) as f32
        };
        let bright = if high > full_high {
            ((high - light) / (high - full_high)).clamp(0.0, 1.0)
        } else {
            u8::from(light <= high) as f32
        };
        let coverage = dark.min(bright);
        self.previous = Some((key, coverage));
        coverage
    }
}

#[derive(Clone)]
pub(crate) struct ToneGates {
    transfer: WorkingTransfer,
    source: ToneRange,
    backdrop: ToneRange,
}

impl ToneGates {
    pub(crate) fn new(options: &ToneOptions, transfer: WorkingTransfer) -> Self {
        Self {
            transfer,
            source: ToneRange::new(options.source),
            backdrop: ToneRange::new(options.backdrop),
        }
    }

    pub(crate) fn opacity(&mut self, back: &[f32; 4], ink: &[f32; 4], weight: f32) -> f32 {
        let source = self.source.coverage(ink, &self.transfer);
        let backdrop = self.backdrop.coverage(back, &self.transfer);
        let a = back[3];
        // Transparent backdrop contributes no restriction to the tone gate.
        weight * source * (1.0 - a + a * backdrop)
    }
}

pub(crate) fn draw_style(
    plan: &StylePlan, target: &mut [[f32; 4]], source: &[[f32; 4]],
    options: &StyleBlend, gates: Option<ToneGates>,
) -> f32 {
    dispatch!(options.mode, blend_style_mode(plan, target, source, options, gates))
}

#[repr(C)]
pub struct TileBlend {
    opacity: f32,
    mode: u8,
    clipped: bool,
    pub(crate) sample: isize,
    tone: *const ToneOptions,
    edge: *const [f32; 4],
    space: *const u8,
    space_length: usize,
}

impl TileBlend {
    pub(crate) fn drawing(opacity: f32, mode: u8, clipped: bool, edge: Option<&[f32; 4]>) -> Self {
        Self { opacity, mode, clipped, sample: -1, tone: std::ptr::null(), edge: edge.map_or(std::ptr::null(), |edge| edge),
            space: std::ptr::null(), space_length: 0 }
    }

    pub(crate) fn flat_fill_opacity(&self) -> Option<f32> {
        (self.mode == NORMAL && !self.clipped && self.sample < 0 && self.edge.is_null())
            .then_some(self.opacity)
    }

    /// The tone and its UTF-8 color space are borrowed for the draw call.
    pub(crate) unsafe fn tone_gates(&self) -> Result<Option<ToneGates>, std::str::Utf8Error> {
        let Some(tone) = (unsafe { self.tone.as_ref() }) else { return Ok(None) };
        let space = std::str::from_utf8(unsafe { std::slice::from_raw_parts(self.space, self.space_length) })?;
        Ok(Some(ToneGates::new(tone, WorkingTransfer::new(space))))
    }
}

/// Draw source pixels directly or write a masked source into the transparent
/// style buffer. Mask weights only need the occupied target indices.
pub(crate) fn draw_source(
    target: &mut [[f32; 4]], pixels: impl Iterator<Item = (usize, [f32; 4])> + Clone,
    options: &TileBlend, mask: Option<&DrawingMask>, store: bool, gates: Option<&mut ToneGates>,
) -> f32 {
    dispatch!(options.mode, draw_source_mode(target, pixels, options, mask, store, gates))
}

fn draw_source_mode<const MODE: u8>(
    target: &mut [[f32; 4]], pixels: impl Iterator<Item = (usize, [f32; 4])> + Clone,
    options: &TileBlend, mask: Option<&DrawingMask>, store: bool, gates: Option<&mut ToneGates>,
) -> f32 {
    if mask.is_none() && !options.clipped && gates.is_none() && options.edge.is_null() {
        let mut picked = -1.0;
        if store {
            for (id, ink) in pixels {
                target[id] = ink;
            }
        } else {
            for (id, ink) in pixels {
                composite::<MODE>(&mut target[id], &ink, options.opacity, false);
                if id as isize == options.sample {
                    picked = ink[3] * options.opacity;
                }
            }
        }
        return picked;
    }
    draw_weighted(target, pixels, options, mask, store, gates, |back, ink, opacity| {
        composite::<MODE>(back, ink, opacity, options.clipped)
    })
}

// Coverage is independent of the gray value: a fully opaque black stroke can
// write zero to any component, including alpha. Work in document code values,
// since a copy to/from alpha must not pass through the RGB transfer function.
pub(crate) fn draw_channel(
    target: &mut [[f32; 4]], pixels: impl Iterator<Item = (usize, [f32; 4])> + Clone,
    options: &TileBlend, mask: Option<&DrawingMask>, gates: Option<&mut ToneGates>,
    channel: usize, transfer: WorkingTransfer,
) -> f32 {
    let blend = match options.mode & !SRGB_BLEND {
        HUE | COLOR | SATURATION | LUMINOSITY => blend_channel::<NORMAL> as ChannelBlend32,
        mode => select_channel_blend(mode).0,
    };
    draw_weighted(target, pixels, options, mask, false, gates, |back, ink, opacity| {
        let coverage = opacity * ink[3];
        if coverage <= 0.0 { return; }
        let [r, g, b] = transfer.encode(straight(ink));
        let value = r + (g - r) * 0.59 + (b - r) * 0.11;
        let rgb = straight(back);
        // A power-of-two carrier retains unassociated RGB even at byte alpha 0
        // through the premultiplied raster. Both 8- and 16-bit output round to 0.
        const TRANSPARENT: f32 = 1.0 / (1u32 << 30) as f32;
        let previous = if channel == 3 {
            if back[3] <= TRANSPARENT { 0.0 } else { back[3] }
        } else { transfer.encode(rgb)[channel] };
        let result = previous + coverage * (blend(previous, value) - previous);
        if channel == 3 {
            let a = result.clamp(TRANSPARENT, 1.0);
            *back = [rgb[0] * a, rgb[1] * a, rgb[2] * a, a];
        } else {
            back[3] = back[3].max(TRANSPARENT);
            back[channel] = transfer.decode([result; 3])[channel] * back[3];
        }
    })
}

fn draw_weighted(
    target: &mut [[f32; 4]], pixels: impl Iterator<Item = (usize, [f32; 4])> + Clone,
    options: &TileBlend, mask: Option<&DrawingMask>, store: bool, mut gates: Option<&mut ToneGates>,
    blend: impl Fn(&mut [f32; 4], &[f32; 4], f32),
) -> f32 {
    let enabled = |back: &[f32; 4]| !options.clipped || back[3] > 0.0;
    let mut scratch = Vec::new();
    let mut weights = mask.map(|mask| {
        let ids: Vec<_> = pixels.clone().filter(|(id, _)| enabled(&target[*id])).map(|(id, _)| id as isize).collect();
        // A mask borrows initialized data and is evaluated in target coordinates.
        unsafe { mask.weights(&ids, &mut scratch) }.iter()
    });
    let edge = unsafe { options.edge.as_ref() };
    let mut picked = -1.0;
    for (id, mut ink) in pixels {
        let back = &mut target[id];
        if !enabled(back) {
            continue;
        }
        let coverage = weights.as_mut().map_or(1.0, |values| *values.next().unwrap());
        if let Some(&[r, g, b, amount]) = edge {
            clean_edge_pixel(&mut ink, coverage, [r, g, b], amount);
        }
        if store {
            *back = ink.map(|value| value * coverage);
        } else {
            let weight = options.opacity * coverage;
            let opacity = gates.as_mut().map_or(weight, |gates| gates.opacity(back, &ink, weight));
            if id as isize == options.sample {
                picked = ink[3] * opacity;
            }
            blend(back, &ink, opacity);
        }
    }
    picked
}

fn raster_tile<const MODE: u8>(
    target: &mut [[f32; 4]], ids: &[isize], source: &[[f32; 4]], weights: Option<&[f32]>,
    mut mask: Option<std::slice::Iter<'_, f32>>, options: &TileBlend,
    mut gates: Option<ToneGates>, edge: Option<&[f32; 4]>,
) -> f32 {
    if !options.clipped && options.sample < 0 && gates.is_none() && edge.is_none() && mask.is_none() {
        tile::<MODE>(target, ids, source, options.opacity, weights, false);
        return -1.0;
    }
    let mut sample = -1.0;
    for (index, (&id, &source)) in ids.iter().zip(source).enumerate() {
        let back = &mut target[id as usize];
        if options.clipped && !(back[3] > 0.0) {
            continue;
        }
        let coverage = mask.as_mut().map_or(1.0, |weights| *weights.next().unwrap());
        let mut ink = source;
        if let Some(&[r, g, b, amount]) = edge {
            clean_edge_pixel(&mut ink, coverage, [r, g, b], amount);
        }
        let weight = weights.map_or(options.opacity * coverage, |weights| weights[index]);
        let opacity = gates.as_mut().map_or(weight, |gates| gates.opacity(back, &ink, weight));
        if id == options.sample {
            sample = ink[3] * opacity;
        }
        composite::<MODE>(back, &ink, opacity, options.clipped);
    }
    sample
}

/// Draw a sparse raster tile and optionally return hit-test alpha. Clipped
/// pixels sample their mask only where the clipping base has coverage.
/// # Safety
/// Source and indices hold count entries. IDs are distinct valid target
/// indices. Target is writable and disjoint from all inputs. Optional
/// weights has count entries and replaces the scalar opacity and mask.
/// The mask, tone, color space and edge settings borrow initialized data throughout
/// the call. IDs are valid for the mask raster. Mode is valid.
#[no_mangle]
pub unsafe extern "C" fn arachne_blend_drawing_tile_v3(
    target: *mut [f32; 4], target_len: usize, ids: *const isize, source: *const [f32; 4],
    count: usize, weights: *const f32, options: &TileBlend, picked: &mut f32,
    mask: Option<&DrawingMask>,
) -> bool {
    use std::slice::{from_raw_parts, from_raw_parts_mut};
    let Ok(gates) = (unsafe { options.tone_gates() }) else { return false };
    let (target, ids, source, weights, edge) = unsafe {
        (from_raw_parts_mut(target, target_len), from_raw_parts(ids, count), from_raw_parts(source, count),
         (!weights.is_null()).then(|| from_raw_parts(weights, count)), options.edge.as_ref())
    };
    let selected: Vec<_>;
    let mut scratch = Vec::new();
    let weights_at = if let Some(mask) = mask {
        let request: &[isize] = if options.clipped {
            selected = ids.iter().copied().filter(|&id| target[id as usize][3] > 0.0).collect();
            &selected
        } else {
            ids
        };
        if request.is_empty() {
            *picked = -1.0;
            return true;
        }
        Some(unsafe { mask.weights(request, &mut scratch) }.iter())
    } else {
        None
    };
    *picked = dispatch!(options.mode, raster_tile(target, ids, source, weights, weights_at, options, gates, edge));
    true
}

// Unmasked point operations only visit positive alpha. A layer group
// reads alpha from its source, while an adjustment reads its own target.
pub(crate) fn apply_visible_bands(
    target: &mut [[f32; 4]],
    source: Option<&[[f32; 4]]>,
    operation: impl Fn(usize, &mut [[f32; 4]]) + Sync,
) {
    if target.len() < 2 * DOCUMENT_TILE_PIXELS {
        operation(0, target);
        return;
    }
    let alpha = source.unwrap_or(target);
    let Some(first) = alpha.iter().position(|p| p[3] > 0.) else { return };
    let last = alpha.iter().rposition(|p| p[3] > 0.).unwrap();
    crate::pixel_bands::for_each_band(
        &mut target[first..=last], DOCUMENT_TILE_PIXELS,
        |offset, band| operation(first + offset, band),
    );
}

fn flattened_tile<const MODE: u8>(
    target: &mut [[f32; 4]], source: &[[f32; 4]], opacity: f32,
    gates: Option<ToneGates>, sample: usize,
) -> f32 {
    let mut coverage = -1.0;
    if let Some(mut gates) = gates {
        for (id, (back, ink)) in target.iter_mut().zip(source).enumerate() {
            if ink[3] > 0.0 {
                let amount = gates.opacity(back, ink, opacity);
                if id == sample {
                    coverage = ink[3] * amount;
                }
                composite::<MODE>(back, ink, amount, false);
            }
        }
    } else {
        for (back, ink) in target.iter_mut().zip(source) {
            if ink[3] > 0.0 {
                composite::<MODE>(back, ink, opacity, false);
            }
        }
        if let Some(ink) = source.get(sample).filter(|ink| ink[3] > 0.0) {
            coverage = ink[3] * opacity;
        }
    }
    coverage
}

fn flattened_masked_tile<const MODE: u8>(
    target: &mut [[f32; 4]], source: &[[f32; 4]], opacity: f32,
    ids: &[isize], weights: &[f32], offset: usize,
) {
    for (&id, &weight) in ids.iter().zip(weights) {
        let id = id as usize - offset;
        composite::<MODE>(&mut target[id], &source[id], opacity * weight, false);
    }
}

/// Composite a flattened layer group with optional mask coverage or tone gates.
/// # Safety
/// Target and source are disjoint buffers of length pixels, with target
/// writable. Offset locates these pixels in the full canvas. Mode is valid.
/// Without a mask, a non-null options pointer describes a tone gate and
/// space is readable for space_length bytes.
#[no_mangle]
pub unsafe extern "C" fn arachne_composite_document_buffer_v4(
    target: *mut [f32; 4], source: *const [f32; 4], length: usize, offset: usize,
    opacity: f32, mode: u8, options: *const ToneOptions, sample: isize,
    space: *const u8, space_length: usize, picked: &mut f32, mask: Option<&DrawingMask>,
) -> bool {
    use std::slice::{from_raw_parts, from_raw_parts_mut};
    let (target, source, options) = unsafe {
        (from_raw_parts_mut(target, length), from_raw_parts(source, length), options.as_ref())
    };
    let gates = if let Some(tone) = options.filter(|_| mask.is_none()) {
        let Ok(space) = std::str::from_utf8(unsafe { from_raw_parts(space, space_length) }) else { return false };
        Some(ToneGates::new(tone, WorkingTransfer::new(space)))
    } else {
        None
    };
    *picked = unsafe { composite_document_buffer(target, source, offset, opacity, mode, gates, sample as usize, mask) };
    true
}

/// # Safety
/// Mask data is valid for the source pixels at offset in the full canvas.
pub(crate) unsafe fn composite_document_buffer(
    target: &mut [[f32; 4]], source: &[[f32; 4]], offset: usize, opacity: f32, mode: u8,
    gates: Option<ToneGates>, sample: usize, mask: Option<&DrawingMask>,
) -> f32 {
    let Some(mask) = mask else {
        // Sampling needs one coverage result. Keep that path serial, and
        // give independent full-layer bands their own tone caches.
        if sample >= target.len() && (mode != NORMAL || gates.is_some())
            && target.len() >= 2 * DOCUMENT_TILE_PIXELS
        {
            apply_visible_bands(target, Some(source), |first, band| {
                let ink = &source[first..first + band.len()];
                let local = gates.clone();
                dispatch!(mode, flattened_tile(band, ink, opacity, local, usize::MAX));
            });
            return -1.0;
        }
        return dispatch!(mode, flattened_tile(target, source, opacity, gates, sample));
    };
    let mut scratch = Vec::new();
    let mut ids = Vec::with_capacity(target.len().min(DOCUMENT_TILE_PIXELS));
    for (tile, (dest, ink)) in target.chunks_mut(DOCUMENT_TILE_PIXELS).zip(source.chunks(DOCUMENT_TILE_PIXELS)).enumerate() {
        let start = offset + tile * DOCUMENT_TILE_PIXELS;
        occupied_ids(ink, start, &mut ids);
        if !ids.is_empty() {
            let weights = unsafe { mask.weights(&ids, &mut scratch) };
            dispatch!(mode, flattened_masked_tile(dest, ink, opacity, &ids, weights, start));
        }
    }
    -1.0
}

/// Apply the group mask to the existing premultiplied plane before effects.
/// # Safety
/// The canvas contains count writable pixels. The mask is valid for those
/// IDs and its data is disjoint from the canvas.
#[no_mangle]
pub unsafe extern "C" fn arachne_mask_document_buffer_v2(
    canvas: *mut [f32; 4], count: usize, mask: &DrawingMask,
) {
    let mut scratch = Vec::new();
    let canvas = unsafe { std::slice::from_raw_parts_mut(canvas, count) };
    let mut ids = Vec::with_capacity(count.min(DOCUMENT_TILE_PIXELS));
    for (tile, pixels) in canvas.chunks_mut(DOCUMENT_TILE_PIXELS).enumerate() {
        let start = tile * DOCUMENT_TILE_PIXELS;
        occupied_ids(pixels, start, &mut ids);
        if !ids.is_empty() {
            let weights = unsafe { mask.weights(&ids, &mut scratch) };
            for (&id, &weight) in ids.iter().zip(weights) {
                for channel in &mut pixels[id as usize - start] {
                    *channel *= weight;
                }
            }
        }
    }
}

/// Prepare a transparent buffer's input pixels before drawing layer styles.
/// # Safety
/// Source and indices hold count entries. IDs are distinct valid target
/// indices. Target is writable and disjoint from all inputs. Edge, if set,
/// points to four f32 values containing the matte in working space and amount.
#[no_mangle]
pub unsafe extern "C" fn arachne_prepare_styled_drawing_tile_v2(
    target: *mut [f32; 4], length: usize, ids: *const isize, source: *const [f32; 4],
    count: usize, edge: *const [f32; 4], mask: Option<&DrawingMask>,
) {
    use std::slice::{from_raw_parts, from_raw_parts_mut};
    let (target, ids, source, edge) = unsafe {
        (from_raw_parts_mut(target, length), from_raw_parts(ids, count), from_raw_parts(source, count), edge.as_ref())
    };
    if let Some(mask) = mask {
        let mut scratch = Vec::new();
        let weights = unsafe { mask.weights(ids, &mut scratch) };
        for ((&id, &value), &coverage) in ids.iter().zip(source).zip(weights) {
            let mut ink = value;
            if let Some(&[r, g, b, amount]) = edge {
                clean_edge_pixel(&mut ink, coverage, [r, g, b], amount);
            }
            target[id as usize] = ink.map(|channel| channel * coverage);
        }
    } else {
        for (&id, &ink) in ids.iter().zip(source) {
            target[id as usize] = ink;
        }
    }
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

#[cfg(test)]
mod channel_tests {
    use super::*;
    use crate::color_pixels::ColorEncoding;

    #[test]
    fn gated_groups_keep_tone_cache_and_coverage_across_bands() {
        let count = 2 * DOCUMENT_TILE_PIXELS + 67;
        let mut source = vec![[0.; 4]; count];
        for (i, pixel) in source[11..count - 7].iter_mut().enumerate() {
            let tone = ((i / 29) % 17) as f32 / 32.;
            *pixel = [0.2, tone, 0.125, 0.5];
        }
        let gates = ToneGates::new(
            &ToneOptions { source: [38, 63, 196, 237], backdrop: [0, 41, 156, 234] },
            WorkingTransfer::new("srgb"),
        );
        const MODE: u8 = SCREEN | SRGB_BLEND;
        for sample in [usize::MAX, DOCUMENT_TILE_PIXELS + 23] {
            let mut actual = vec![[0.12, 0.17, 0.33, 0.75]; count];
            let mut expected = actual.clone();
            let coverage = flattened_tile::<MODE>(
                &mut expected, &source, 0.64, Some(gates.clone()), sample,
            );
            // No mask is used. Both arrays cover the complete canvas.
            let picked = unsafe {
                composite_document_buffer(
                    &mut actual, &source, 0, 0.64, MODE, Some(gates.clone()), sample, None,
                )
            };
            assert_eq!(picked.to_bits(), coverage.to_bits());
            for (a, b) in actual.iter().zip(expected) {
                assert_eq!(a.map(f32::to_bits), b.map(f32::to_bits));
            }
        }
    }

    fn color(space: WorkingTransfer, rgba: [u8; 4]) -> [f32; 4] {
        let [r, g, b, a] = rgba.map(|v| v as f32 / 255.0);
        let [r, g, b] = space.decode([r, g, b]);
        [r * a, g * a, b * a, a]
    }

    #[test]
    fn authored_srgb_over_keeps_linear_storage_and_original_alpha() {
        let space = WorkingTransfer::new("srgb");
        let red = [1., 0., 0., 1.];
        let blue = [0., 0., 1., 1.];
        let mut legacy = red;
        composite::<NORMAL>(&mut legacy, &blue, 0.5, false);
        assert_eq!(legacy, [0.5, 0., 0.5, 1.]);
        for (coverage, clipped, expected_alpha, expected_blue) in [
            (1., false, 1., 0.5), (0.5, false, 0.75, 2. / 3.),
            (0.5, true, 0.5, 0.5), (0., false, 0.5, 1.),
        ] {
            let mut back = [coverage, 0., 0., coverage];
            composite::<NORMAL_SRGB>(&mut back, &blue, 0.5, clipped);
            let [r, g, b] = space.encode(straight(&back));
            assert_eq!(back[3], expected_alpha);
            assert!((b - expected_blue).abs() < 1e-6);
            assert!((r + b - 1.).abs() < 1e-6);
            assert_eq!(g, 0.);
        }
    }

    #[test]
    fn encoded_drawing_modes_agree_with_independent_psd_samples() {
        // RGB8 reference swatches composited with psd-tools, 128/255 opacity.
        // Keep the list explicit: the public blend-code order is not the PSD order.
        let reference = [
            (NORMAL, [150,131,108]), (MULTIPLY,[46,118,80]), (SCREEN,[150,190,143]),
            (OVERLAY,[69,164,103]), (HARD_LIGHT,[150,148,103]), (SOFT_LIGHT,[77,168,108]),
            (DARKEN,[46,131,108]), (LIGHTEN,[150,177,115]), (COLOR_BURN,[46,100,57]),
            (COLOR_DODGE,[150,216,154]), (LINEAR_DODGE,[150,216,166]), (LINEAR_BURN,[46,92,57]),
            (DIFFERENCE,[127,133,63]), (EXCLUSION,[127,160,120]), (SUBTRACT,[22,133,63]),
            (DIVIDE,[46,216,185]), (COLOR,[147,127,105]), (HUE,[133,133,109]),
            (SATURATION,[33,183,112]), (LUMINOSITY,[49,180,118]),
        ];
        let transfer = WorkingTransfer::new("srgb");
        let ink = color(transfer, [255,86,103,255]);
        for (mode, expected) in reference {
            let mut back = color(transfer, [46,177,115,255]);
            dispatch!(mode | SRGB_BLEND, composite(&mut back, &ink, 128./255., false));
            let actual = transfer.encode(straight(&back)).map(|v| (v*255.).round() as u8);
            assert!(actual.iter().zip(expected).all(|(&a,b)| a.abs_diff(b) <= 1),
                "mode {mode}: {actual:?} vs {expected:?}");
            assert_eq!(back[3], 1.);
        }
    }

    #[test]
    fn channel_writes_round_trip_all_bytes_even_under_zero_alpha() {
        for space in ["srgb", "linear-srgb", "rec709"] {
            let transfer = WorkingTransfer::new(space);
            let encoding = ColorEncoding::working(space);
            let mut expected: Vec<_> = (0..=255).map(|n| [n, 255-n, n/2, 133]).collect();
            let mut target: Vec<_> = expected.iter().map(|&p| color(transfer, p)).collect();
            let mut output = vec![[0; 4]; 256];
            let options = TileBlend::drawing(1.0, NORMAL, false, None);
            for channel in [3, 2, 1, 0, 3] {
                let ink = expected.iter_mut().enumerate().map(|(i, pixel)| {
                    let v = if channel == 3 && pixel[3] == 133 { 0 } else { 255-i as u8 };
                    pixel[channel] = v;
                    (i, color(transfer, [v, v, v, 255]))
                }).collect::<Vec<_>>();
                draw_channel(&mut target, ink.into_iter(), &options, None, None, channel, transfer);
                encoding.write(&target, &mut output, |to, pixel| *to = pixel);
                for (from, to) in expected.iter().zip(&output) {
                    assert_eq!(from, to, "{space} channel {channel}");
                }
            }
        }
    }
}
