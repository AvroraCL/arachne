//! Numeric storage rules for supported browser mesh attributes.

#[inline]
pub(crate) fn integer_max(bits: i32) -> f64 {
    let magnitude_bits = bits.unsigned_abs() - u32::from(bits < 0);
    ((1u64 << magnitude_bits) - 1) as f64
}

#[inline]
pub(crate) fn integer_component(value: f64, bits: i32, normalized: bool) -> u32 {
    if bits == 1 {
        return value.clamp(0.0, 255.0).round_ties_even() as u32;
    }
    let raw = if normalized {
        let scaled = value * integer_max(bits);
        let low = scaled.floor();
        // Three.js uses Math.round, including for negative half steps.
        if scaled - low >= 0.5 {
            low + 1.0
        } else {
            low
        }
    } else {
        value.trunc()
    };
    if !raw.is_finite() {
        return 0;
    }
    let mask = (1u64 << bits.unsigned_abs()) - 1;
    if raw >= i32::MIN as f64 && raw <= u32::MAX as f64 {
        return raw as i64 as u32 & mask as u32;
    }
    // Preserve the typed array's modular conversion for out-of-range values.
    (raw % (mask + 1) as f64) as i64 as u32 & mask as u32
}

use core::slice::from_raw_parts;

/// Copy only a span whose size is comparable to the number of edited rows.
/// # Safety
/// Indices, when present, contains count initialized entries.
#[no_mangle]
pub unsafe extern "C" fn viewport_vertex_span(
    indices: *const u32,
    count: usize,
    output: &mut [u32; 2],
) -> bool {
    if !indices.is_null() {
        let indices = unsafe { from_raw_parts(indices, count) };
        let Some((&first, rest)) = indices.split_first() else {
            return false;
        };
        let mut low = first;
        let mut high = first;
        for &index in rest {
            low = low.min(index);
            high = high.max(index);
        }
        let size = u64::from(high) - u64::from(low) + 1;
        if size > count as u64 * 2 || size > u32::MAX as u64 {
            return false;
        }
        *output = [low, size as u32];
    } else {
        *output = [0, count as u32];
    }
    true
}

#[repr(C)]
pub struct MeshSpan {
    pub start: u32,
    pub rows: u32,
    pub stride: u32,
    pub offset: u32,
    pub bits: i32,
    pub normalized: u32,
}
