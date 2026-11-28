//! Split the packed material reply into the viewport's RGBA maps.

use core::slice::{from_raw_parts, from_raw_parts_mut};

fn pack<const STRIDE: usize>(
    pixels: &[u8],
    color: &mut [[u8; 4]],
    scalar: &mut [[u8; 4]],
    detail: Option<&mut [[u8; 4]]>,
    normal: Option<&mut [[u8; 4]]>,
    emission: Option<&mut [[u8; 4]]>,
    solo: Option<&[[u8; 4]]>,
) {
    let extended = STRIDE == 15;
    let records = pixels.chunks_exact(STRIDE);
    if let Some(solo) = solo {
        for (&[r, g, b, _], rgba) in solo.iter().zip(color) {
            *rgba = [r, g, b, 255];
        }
        for (record, scalar) in records.clone().zip(scalar) {
            *scalar = [if extended { record[14] } else { 255 }, record[4], record[3], 255];
        }
    } else {
        for ((record, color), scalar) in records.clone().zip(color).zip(scalar) {
            *color = [record[0], record[1], record[2], 255];
            *scalar = [if extended { record[14] } else { 255 }, record[4], record[3], 255];
        }
    }
    if let Some(detail) = detail {
        for (record, rgba) in records.clone().zip(detail) {
            let [height, alpha] = if extended { [record[9], record[13]] } else { [128, 255] };
            *rgba = [height, alpha, rgba[2], 255];
        }
    }
    if let Some(normal) = normal {
        for (record, rgba) in records.clone().zip(normal) {
            *rgba = if extended { [record[6], record[7], record[8], 255] } else { [128, 128, 255, 255] };
        }
    }
    if let Some(emission) = emission {
        for (record, rgba) in records.zip(emission) {
            *rgba = if extended { [record[10], record[11], record[12], 255] } else { [0, 0, 0, 255] };
        }
    }
}

/// # Safety
/// Pixels cover count records with stride 6 or 15. Each non-null RGBA
/// pointer covers count pixels. Writable maps never overlap each other
/// or the inputs. Detail is initialized so its reserved byte is retained.
#[no_mangle]
pub unsafe extern "C" fn pack_live_textures(
    pixels: *const u8,
    count: usize,
    stride: usize,
    color: *mut [u8; 4],
    scalar: *mut [u8; 4],
    detail: *mut [u8; 4],
    normal: *mut [u8; 4],
    emission: *mut [u8; 4],
    solo: *const [u8; 4],
) {
    let (pixels, color, scalar, detail, normal, emission, solo) = unsafe {
        (
            from_raw_parts(pixels, count * stride),
            from_raw_parts_mut(color, count),
            from_raw_parts_mut(scalar, count),
            (!detail.is_null()).then(|| from_raw_parts_mut(detail, count)),
            (!normal.is_null()).then(|| from_raw_parts_mut(normal, count)),
            (!emission.is_null()).then(|| from_raw_parts_mut(emission, count)),
            (!solo.is_null()).then(|| from_raw_parts(solo, count)),
        )
    };
    if stride == 15 {
        pack::<15>(pixels, color, scalar, detail, normal, emission, solo);
    } else {
        pack::<6>(pixels, color, scalar, detail, normal, emission, solo);
    }
}
