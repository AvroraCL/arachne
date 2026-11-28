//! Apply one stroke's opacity to a sparse premultiplied paint channel.

use crate::transfer::linear_luminance64;
use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn spatial_coordinate_key(value: f32) -> u32 {
    if value.is_nan() {
        return u32::MAX;
    }
    let bits = if value == 0.0 { 0 } else { value.to_bits() };
    if bits & (1 << 31) == 0 { bits ^ (1 << 31) } else { !bits }
}

/// Index the atlas by X and order equal coordinates by atlas ID. Each entry
/// packs the coordinate key in the high bits and its ID in the low bits.
///
/// # Safety
/// IDs contains count valid nonnegative indices into atlas_count aligned
/// triples. Records has count writable slots disjoint from both inputs.
#[no_mangle]
pub unsafe extern "C" fn arachne_index_spatial_stamps_v2(
    atlas: *const [f32; 3], atlas_count: usize, ids: *const i32, count: usize,
    records: *mut MaybeUninit<u64>,
) {
    let (atlas, ids, keys) = unsafe {
        (from_raw_parts(atlas, atlas_count), from_raw_parts(ids, count),
         from_raw_parts_mut(records, count))
    };
    for (&id, key) in ids.iter().zip(keys) {
        key.write((u64::from(spatial_coordinate_key(atlas[id as usize][0])) << 32) | id as u64);
    }
    // Every output slot has been initialized and can now be sorted in place.
    unsafe { from_raw_parts_mut(records.cast::<u64>(), count) }.sort_unstable();
}

/// Find the half-open index range for a stamp's two X limits.
///
/// # Safety
/// Sorted records are readable for count entries. Span has two writable
/// entries disjoint from the input.
#[no_mangle]
pub unsafe extern "C" fn arachne_spatial_stamp_span_v2(
    records: *const u64, count: usize, x: f32, radius: f32, span: &mut [usize; 2],
) {
    let records = unsafe { from_raw_parts(records, count) };
    *span = [x - radius, x + radius].map(|limit| {
        let first = u64::from(spatial_coordinate_key(limit)) << 32;
        records.partition_point(|&record| record < first)
    });
}

fn bound_spatial(
    atlas: &[[f32; 3]], ids: impl Iterator<Item = i32>, point: &[f32; 3], radius: f32,
    selected: &mut [MaybeUninit<i32>], offsets: &mut [MaybeUninit<[f32; 3]>],
) -> usize {
    let mut used = 0;
    for id in ids {
        let sample = atlas[id as usize];
        let y = sample[1] - point[1];
        let z = sample[2] - point[2];
        if y.abs() < radius && z.abs() < radius {
            selected[used].write(id);
            offsets[used].write([sample[0] - point[0], y, z]);
            used += 1;
        }
    }
    used
}

/// Gather receiver samples that pass the Y/Z bounds of a spatial stamp.
///
/// # Safety
/// IDs has count valid indices into the aligned atlas of triples. Point has
/// three coordinates. Both writable outputs have count slots and only the
/// returned prefix is initialized. No buffers alias.
#[no_mangle]
pub unsafe extern "C" fn arachne_bound_spatial_stamp_v1(
    atlas: *const [f32; 3], atlas_count: usize, ids: *const i32, count: usize,
    point: &[f32; 3], radius: f32, selected: *mut MaybeUninit<i32>, offsets: *mut MaybeUninit<[f32; 3]>,
) -> usize {
    let (atlas, ids, selected, offsets) = unsafe {
        (from_raw_parts(atlas, atlas_count), from_raw_parts(ids, count),
         from_raw_parts_mut(selected, count), from_raw_parts_mut(offsets, count))
    };
    bound_spatial(atlas, ids.iter().copied(), point, radius, selected, offsets)
}

/// Gather samples from a slice of the packed index.
///
/// # Safety
/// Records contains count entries with valid atlas IDs in their low bits.
/// The remaining buffer requirements match arachne_bound_spatial_stamp_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_bound_spatial_stamp_v2(
    atlas: *const [f32; 3], atlas_count: usize, records: *const u64, count: usize,
    point: &[f32; 3], radius: f32, selected: *mut MaybeUninit<i32>, offsets: *mut MaybeUninit<[f32; 3]>,
) -> usize {
    let (atlas, records, selected, offsets) = unsafe {
        (from_raw_parts(atlas, atlas_count), from_raw_parts(records, count),
         from_raw_parts_mut(selected, count), from_raw_parts_mut(offsets, count))
    };
    bound_spatial(atlas, records.iter().map(|&record| record as i32), point, radius, selected, offsets)
}

/// Clip a stamp by projection depth and normalized Euclidean radius.
///
/// # Safety
/// The inputs contain count aligned entries each, the disjoint outputs
/// have count writable slots each, and only the returned prefix is initialized.
#[no_mangle]
pub unsafe extern "C" fn arachne_clip_spatial_stamp_v1(
    ids: *const i32, offsets: *const [f32; 3], depths: *const f32, count: usize,
    radius: f32, depth_limit: f32, selected: *mut MaybeUninit<i32>, distance: *mut MaybeUninit<f32>,
) -> usize {
    let (ids, offsets, depths, selected, distance) = unsafe {
        (from_raw_parts(ids, count), from_raw_parts(offsets, count), from_raw_parts(depths, count),
         from_raw_parts_mut(selected, count), from_raw_parts_mut(distance, count))
    };
    let mut used = 0;
    for ((&id, &[x, y, z]), &depth) in ids.iter().zip(offsets).zip(depths) {
        if !(depth.abs() < depth_limit) {
            continue;
        }
        let normalized = (x * x + y * y + z * z).sqrt() / radius;
        if normalized < 1.0 {
            selected[used].write(id);
            distance[used].write(normalized);
            used += 1;
        }
    }
    used
}

/// Apply object membership, facing, hardness and pressure to a clipped stamp.
///
/// # Safety
/// IDs, faces, distances and facing have count aligned elements. The face and
/// object arrays use the signed integer widths indicated by their flags.
/// The disjoint outputs each have count writable slots.
#[no_mangle]
pub unsafe extern "C" fn arachne_spatial_stamp_falloff_v1(
    ids: *const i32, faces: *const c_void, faces_wide: bool, count: usize,
    objects: *const c_void, objects_wide: bool, face_count: usize, hit_object: i64,
    distances: *const f32, facing: *const f32, softness: f32, pressure_opacity: f32,
    selected: *mut MaybeUninit<i32>, opacity: *mut MaybeUninit<f32>,
) -> usize {
    let (ids, distances, facing, selected, opacity) = unsafe {
        (from_raw_parts(ids, count), from_raw_parts(distances, count), from_raw_parts(facing, count),
         from_raw_parts_mut(selected, count), from_raw_parts_mut(opacity, count))
    };
    macro_rules! fill {
        ($face:ty, $object:ty) => {{
            let (faces, objects) = unsafe {
                (from_raw_parts(faces.cast::<$face>(), count), from_raw_parts(objects.cast::<$object>(), face_count))
            };
            let mut used = 0;
            for (((&id, &face), &distance), &facing) in ids.iter().zip(faces).zip(distances).zip(facing) {
                if facing > 0.25 && objects.get(face as usize).is_some_and(|&object| i64::from(object) == hit_object) {
                    selected[used].write(id);
                    opacity[used].write(((1.0 - distance) / softness).clamp(0.0, 1.0) * pressure_opacity);
                    used += 1;
                }
            }
            used
        }};
    }
    match (faces_wide, objects_wide) {
        (false, false) => fill!(i32, i32),
        (false, true) => fill!(i32, i64),
        (true, false) => fill!(i64, i32),
        (true, true) => fill!(i64, i64),
    }
}

/// Accumulate the strongest coverage per texel in first-touch order.
///
/// # Safety
/// Slots has atlas_count entries, initially zero. Positive entries are
/// one-based offsets into Order and Maxima. Both output arrays have
/// atlas_count slots and their first used entries are initialized.
/// Atlas count fits in u32. IDs and coverage are independent arrays with
/// count entries. Every ID is in range and no buffers overlap.
#[no_mangle]
pub unsafe extern "C" fn arachne_record_spatial_coverage_v1(
    slots: *mut u32, atlas_count: usize, order: *mut MaybeUninit<i32>,
    maxima: *mut MaybeUninit<f32>, mut used: usize,
    ids: *const i32, coverage: *const f32, count: usize,
) -> usize {
    let (slots, order, maxima, ids, coverage) = unsafe {
        (from_raw_parts_mut(slots, atlas_count), from_raw_parts_mut(order, atlas_count),
         from_raw_parts_mut(maxima, atlas_count),
         from_raw_parts(ids, count), from_raw_parts(coverage, count))
    };
    for (&id, &weight) in ids.iter().zip(coverage) {
        let slot = &mut slots[id as usize];
        if *slot == 0 {
            order[used].write(id);
            maxima[used].write(if weight > 0.0 { weight } else { 0.0 });
            used += 1;
            *slot = used as u32;
        } else {
            // Only offsets written above can be stored in slots.
            let best = unsafe { maxima[*slot as usize - 1].assume_init_mut() };
            if weight > *best {
                *best = weight;
            }
        }
    }
    used
}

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
