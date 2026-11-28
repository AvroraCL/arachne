//! Apply one stroke's opacity to a sparse premultiplied paint channel.

use crate::transfer::linear_luminance64;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn apply<const CHANNELS: usize>(
    alpha: &mut [f32],
    channel: &mut [f32],
    ids: &[isize],
    coverage: &[f32],
    value: &[f32],
    erase: bool,
    lock_alpha: bool,
) {
    for (&id, &weight) in ids.iter().zip(coverage) {
        let index = id as usize;
        let remaining = 1.0 - weight;
        let destination = &mut channel[index * CHANNELS..(index + 1) * CHANNELS];
        if lock_alpha {
            let amount = alpha[index] * weight;
            for (stored, &ink) in destination.iter_mut().zip(value) {
                *stored = *stored * remaining + amount * ink;
            }
        } else if erase {
            for stored in destination {
                *stored *= remaining;
            }
            alpha[index] *= remaining;
        } else {
            for (stored, &ink) in destination.iter_mut().zip(value) {
                *stored = *stored * remaining + weight * ink;
            }
            alpha[index] = alpha[index] * remaining + weight;
        }
    }
}

/// # Safety
/// The independent writable buffers contain target_len alpha values and
/// target_len * channels premultiplied values. IDs are distinct, in bounds,
/// and have a corresponding weight. Value has either one or three channels.
#[no_mangle]
pub unsafe extern "C" fn arachne_apply_paint_channel_v1(
    alpha: *mut f32,
    channel: *mut f32,
    target_len: usize,
    channels: usize,
    ids: *const isize,
    coverage: *const f32,
    count: usize,
    value: *const f32,
    erase: bool,
    lock_alpha: bool,
) {
    let (alpha, channel, ids, coverage, value) = unsafe {
        (
            from_raw_parts_mut(alpha, target_len),
            from_raw_parts_mut(channel, target_len * channels),
            from_raw_parts(ids, count),
            from_raw_parts(coverage, count),
            from_raw_parts(value, channels),
        )
    };
    match channels {
        1 => apply::<1>(alpha, channel, ids, coverage, value, erase, lock_alpha),
        3 => apply::<3>(alpha, channel, ids, coverage, value, erase, lock_alpha),
        _ => unreachable!(),
    }
}

fn prepare<const C: usize>(
    alpha: &[f32], premult: &[[f32; C]], weight: &mut [f64], output: &mut [MaybeUninit<[f32; C]>],
    mut anchor: impl FnMut(usize, f64, [f32; C]),
) {
    for (row, (((&alpha, &ink), weight), out)) in alpha.iter().zip(premult).zip(weight).zip(output).enumerate() {
        let straight = if alpha > 0.0 { ink.map(|ink| ink / alpha) } else { [0.0; C] };
        *weight *= f64::from(alpha);
        out.write(straight);
        anchor(row, *weight, straight);
    }
}

/// Compute straight stroke values, modulate weights and publish anchor samples.
/// The incoming weight already includes the source mask and layer/channel opacity.
///
/// # Safety
/// Alpha and weights have count elements. Premult and straight have count
/// records with components in {1,3}. When any anchor tile is present,
/// indices has count entries, each tile has tile_size zeroed entries, and
/// components is 3. All mutable buffers are disjoint from the inputs.
#[no_mangle]
pub unsafe extern "C" fn arachne_prepare_material_strokes_v1(
    alpha: *const f32, premult: *const f32, weight: *mut f64, count: usize, components: usize,
    straight: *mut f32, indices: *const isize, tile_size: usize, coverage: *mut f32, luminance: *mut f32,
) -> bool {
    let input = unsafe { from_raw_parts(alpha, count) };
    if coverage.is_null() && luminance.is_null() {
        let weight = unsafe { from_raw_parts_mut(weight, count) };
        if components == 1 {
            let premult = unsafe { from_raw_parts(premult.cast::<[f32; 1]>(), count) };
            let output = unsafe { from_raw_parts_mut(straight.cast::<MaybeUninit<[f32; 1]>>(), count) };
            prepare(input, premult, weight, output, |_, _, _| {});
        } else {
            let premult = unsafe { from_raw_parts(premult.cast::<[f32; 3]>(), count) };
            let output = unsafe { from_raw_parts_mut(straight.cast::<MaybeUninit<[f32; 3]>>(), count) };
            prepare(input, premult, weight, output, |_, _, _| {});
        }
    } else {
        let indices = unsafe { from_raw_parts(indices, count) };
        if indices.iter().any(|&id| id as usize >= tile_size) {
            return false;
        }
        let mut coverage = (!coverage.is_null()).then(|| unsafe { from_raw_parts_mut(coverage, tile_size) });
        let mut luminance = (!luminance.is_null()).then(|| unsafe { from_raw_parts_mut(luminance, tile_size) });
        let (premult, weight, output) = unsafe {
            (from_raw_parts(premult.cast::<[f32; 3]>(), count), from_raw_parts_mut(weight, count),
             from_raw_parts_mut(straight.cast::<MaybeUninit<[f32; 3]>>(), count))
        };
        prepare(input, premult, weight, output, |row, weight, color| {
            let id = indices[row] as usize;
            if let Some(coverage) = coverage.as_deref_mut() {
                coverage[id] = weight as f32;
            }
            if let Some(luminance) = luminance.as_deref_mut() {
                luminance[id] = (weight * linear_luminance64(color.map(f64::from))) as f32;
            }
        });
    }
    true
}
