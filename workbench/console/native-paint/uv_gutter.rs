//! Extend material bytes into empty UV gutters without mixing islands.

use std::ffi::c_void;
use std::ptr::copy_nonoverlapping;
use std::slice::from_raw_parts;
use crate::material_atlas::MaterialAtlas;
use crate::material_bake_output::Pixel;

#[repr(C)]
pub struct Atlas {
    pixels: *mut u8,
    channels: usize,
}

pub(crate) fn extend_bake_gutter<const STRIDE: usize>(
    geometry: &MaterialAtlas, maps: &mut [[u8; STRIDE]], source: Option<&mut [Pixel]>, radius: usize,
) {
    let side = geometry.side;
    let atlas = |pixels: &mut [u8], channels| {
        assert_eq!(pixels.len(), side * side * channels);
        Atlas {pixels: pixels.as_mut_ptr(), channels}
    };
    let mut buffers = vec![atlas(maps.as_flattened_mut(), STRIDE)];
    buffers.extend(source.map(|pixels| atlas(pixels.as_flattened_mut(), 14)));
    let (owner, wide_owner) = geometry.owner.view();
    // The atlas owns its masks and indices, and each destination is an
    // exclusive slice of the same dimensions.
    unsafe {
        arachne_extend_uv_gutter_v2(owner.cast(), wide_owner, geometry.allowed.as_ptr(),
            geometry.protected.as_ptr(), geometry.collision.as_ptr(), side, side, radius,
            buffers.as_ptr(), buffers.len())
    };
}
#[derive(Clone, Copy)]
struct Texel {
    index: usize,
    padded: usize,
}

fn mark_empty<T: PartialOrd + Default + Copy>(
    owner: &[T],
    protected: &[u8],
    conflict: &[u8],
    width: usize,
    available: &mut [u8],
) {
    let pitch = width + 2;
    for (y, faces) in owner.chunks_exact(width).enumerate() {
        let row = (y + 1) * pitch + 1;
        for (x, (cell, &face)) in available[row..row + width].iter_mut().zip(faces).enumerate() {
            let i = y * width + x;
            *cell = (face < T::default() && protected[i] == 0 && conflict[i] == 0) as u8;
        }
    }
}

/// Propagate completed texels to adjacent empty pixels.
/// # Safety
/// Owner and masks cover width * height entries. An allowed texel is owned
/// and thus cannot also be empty. All atlas buffers are disjoint and initialized
/// for width * height * channels bytes. Dimensions are positive.
#[no_mangle]
pub unsafe extern "C" fn arachne_extend_uv_gutter_v2(
    owner: *const c_void,
    wide_owner: bool,
    allowed: *const u8,
    protected: *const u8,
    conflict: *const u8,
    width: usize,
    height: usize,
    radius: usize,
    atlases: *const Atlas,
    atlas_count: usize,
) {
    if radius == 0 || atlas_count == 0 {
        return;
    }
    let count = width * height;
    let (allowed, protected, conflict, atlases) = unsafe {
        (
            from_raw_parts(allowed, count),
            from_raw_parts(protected, count),
            from_raw_parts(conflict, count),
            from_raw_parts(atlases, atlas_count),
        )
    };
    // The border is always blocked, so the wave cannot wrap between rows.
    let pitch = width + 2;
    let mut available = vec![0_u8; pitch * (height + 2)];
    if wide_owner {
        let owner = unsafe { from_raw_parts(owner.cast::<i64>(), count) };
        mark_empty(owner, protected, conflict, width, &mut available);
    } else {
        let owner = unsafe { from_raw_parts(owner.cast::<i32>(), count) };
        mark_empty(owner, protected, conflict, width, &mut available);
    }
    let mut frontier = Vec::new();
    for y in 0..height {
        let row = (y + 1) * pitch + 1;
        for (x, &eligible) in allowed[y * width..(y + 1) * width].iter().enumerate() {
            let padded = row + x;
            if eligible != 0 && (available[padded - 1] | available[padded + 1]
                | available[padded - pitch] | available[padded + pitch]) != 0
            {
                frontier.push(Texel { index: y * width + x, padded });
            }
        }
    }

    // Visit each ring direction-first, then in donor order. Equal-distance
    // collisions must retain the same source island as the previous algorithm.
    let directions = [(0, 1), (0, -1), (1, 0), (-1, 0), (1, 1), (1, -1), (-1, 1), (-1, -1)];
    let mut outer = Vec::new();
    for _ in 0..radius {
        if frontier.is_empty() {
            break;
        }
        for (dy, dx) in directions {
            let step = dy * width as isize + dx;
            let padded_step = dy * pitch as isize + dx;
            for &donor in &frontier {
                let padded = donor.padded.wrapping_add_signed(padded_step);
                if available[padded] == 0 {
                    continue;
                }
                available[padded] = 0;
                let index = donor.index.wrapping_add_signed(step);
                for atlas in atlases {
                    unsafe {
                        copy_nonoverlapping(
                            atlas.pixels.add(donor.index * atlas.channels),
                            atlas.pixels.add(index * atlas.channels),
                            atlas.channels,
                        );
                    }
                }
                outer.push(Texel { index, padded });
            }
        }
        std::mem::swap(&mut frontier, &mut outer);
        outer.clear();
    }
}
