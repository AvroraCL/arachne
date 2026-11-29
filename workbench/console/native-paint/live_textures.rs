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

fn channel_rgba<const STRIDE: usize>(
    source: &[u8], output: &mut [[u8; 4]], offset: usize, components: usize, fill: [u8; 4],
    palette: &[[u8; 4]; 4],
) {
    let records = source.chunks_exact(STRIDE);
    match components {
        0 => output.fill([0; 4]),
        4 => {
            for (pixel, rgba) in records.zip(output) {
                *rgba = palette[(pixel[5] & 3) as usize];
            }
        }
        _ if offset >= STRIDE => output.fill(fill),
        3 => {
            for (pixel, rgba) in records.zip(output) {
                *rgba = [pixel[offset], pixel[offset + 1], pixel[offset + 2], 255];
            }
        }
        _ => {
            for (pixel, rgba) in records.zip(output) {
                let value = pixel[offset];
                *rgba = [value, value, value, 255];
            }
        }
    }
}

fn outline<const STRIDE: usize>(
    source: &[u8], first: usize, width: usize, output: &mut [[u8; 4]], ink: [u8; 4],
) {
    let row_bytes = width * STRIDE;
    for (index, row) in output.chunks_exact_mut(width).enumerate() {
        let at = first * STRIDE + index * row_bytes;
        let above = at.checked_sub(row_bytes).map(|start| &source[start..at]);
        let below = source.get(at + row_bytes..at + 2 * row_bytes);
        let current = &source[at..at + row_bytes];
        for (column, rgba) in row.iter_mut().enumerate() {
            let channel = column * STRIDE + 5;
            if current[channel] & 4 != 0 && (
                column == 0 || column + 1 == width ||
                current[channel - STRIDE] & 4 == 0 || current[channel + STRIDE] & 4 == 0 ||
                above.is_none_or(|line| line[channel] & 4 == 0) ||
                below.is_none_or(|line| line[channel] & 4 == 0)
            ) {
                *rgba = ink;
            }
        }
    }
}

/// # Safety
/// Source holds `records` packed pixels with stride 6 or 15. Its interior
/// starts at `first` and covers `count` pixels. For outlines, the interior
/// consists of full rows and includes one source row of halo on each side
/// except at canvas edges. The output holds `count` pixels and is disjoint.
/// RGB offsets address three contiguous bytes or refer to a legacy fallback.
#[no_mangle]
pub unsafe extern "C" fn raster_live_channel(
    source: *const u8, records: usize, count: usize, stride: usize, first: usize,
    offset: usize, components: usize, fill: u32, width: usize, ink: u32,
    palette: &[[u8; 4]; 4], output: *mut [u8; 4],
) {
    let (source, output) = unsafe {
        (from_raw_parts(source, records * stride), from_raw_parts_mut(output, count))
    };
    let interior = &source[first * stride..(first + count) * stride];
    if stride == 15 {
        channel_rgba::<15>(interior, output, offset, components, fill.to_le_bytes(), palette);
        if width != 0 {
            outline::<15>(source, first, width, output, ink.to_le_bytes());
        }
    } else {
        channel_rgba::<6>(interior, output, offset, components, fill.to_le_bytes(), palette);
        if width != 0 {
            outline::<6>(source, first, width, output, ink.to_le_bytes());
        }
    }
}
