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
