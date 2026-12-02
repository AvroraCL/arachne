//! Record UV brush input from a batch of coalesced pointer events.
use core::slice::{from_raw_parts, from_raw_parts_mut};

// Preserve Number.toFixed for normalized coordinates and pressure, including
// values just below a decimal midpoint. Rounding the scaled f64 can double-round.
fn fixed(value: f64, scale: u64) -> f64 {
    if value == 0.0 {
        return 0.0;
    }
    let bits = value.abs().to_bits();
    let exponent = (bits >> 52) as u32;
    if exponent < 1000 {
        return 0.0f64.copysign(value);
    }
    let shift = 1075 - exponent;
    let significand = (bits & ((1 << 52) - 1)) | (1 << 52);
    let scaled = u128::from(significand) * u128::from(scale);
    let rounded = (scaled + (1u128 << (shift - 1))) >> shift;
    (rounded as f64 / scale as f64).copysign(value)
}

fn record(
    points: &[[f64; 3]],
    smoothing: f64,
    finish: bool,
    state: &mut [f64; 6],
    samples: &mut [[f64; 4]],
) -> usize {
    let [mut smooth_x, mut smooth_y, mut last_x, mut last_y, mut last_pressure, lifted] = *state;
    let mut lifted = lifted != 0.0;
    let mut count = 0;
    let lag = 1.0 + smoothing * smoothing * 0.015;
    for &[x, y, pressure] in points {
        if x.is_nan() {
            lifted = true;
            smooth_x = f64::NAN;
            smooth_y = f64::NAN;
            continue;
        }
        let [x, y] = if smoothing == 0.0 {
            [x, y]
        } else {
            if !finish && smooth_x.is_finite() {
                let dx = x - smooth_x;
                let dy = y - smooth_y;
                let response = 1.0 - (-dx.hypot(dy) * 4096.0 / lag).exp();
                smooth_x += dx * response;
                smooth_y += dy * response;
            } else {
                smooth_x = x;
                smooth_y = y;
            }
            [smooth_x, smooth_y]
        };
        let x = fixed(x, 1_000_000);
        let y = fixed(y, 1_000_000);
        let pressure = if pressure.is_nan() {
            pressure
        } else {
            fixed(pressure, 10_000)
        };
        let effective_pressure = if pressure.is_nan() { 1.0 } else { pressure };
        if !lifted
            && (x - last_x).hypot(y - last_y) < 0.25 / 4096.0
            && (effective_pressure - last_pressure).abs() < 0.01
        {
            continue;
        }
        samples[count] = [x, y, pressure, f64::from(lifted)];
        count += 1;
        [last_x, last_y, last_pressure] = [x, y, effective_pressure];
        lifted = false;
    }
    *state = [
        smooth_x,
        smooth_y,
        last_x,
        last_y,
        last_pressure,
        f64::from(lifted),
    ];
    count
}

/// Process normalized UV/pressure triples. NaN x lifts the brush and NaN
/// pressure represents a mouse sample. Return accepted samples in input order.
///
/// # Safety
/// Points and samples each hold count initialized, nonoverlapping records.
/// State is disjoint from both and holds smoothing and previous sample data.
#[no_mangle]
pub unsafe extern "C" fn record_uv_brush_input(
    points: *const [f64; 3],
    count: usize,
    smoothing: f64,
    finish: bool,
    state: &mut [f64; 6],
    samples: *mut [f64; 4],
) -> usize {
    record(
        unsafe { from_raw_parts(points, count) },
        smoothing,
        finish,
        state,
        unsafe { from_raw_parts_mut(samples, count) },
    )
}
