//! Sample browser brush gestures and preserve the authored stroke format.
use core::slice::{from_raw_parts, from_raw_parts_mut};

// Preserve Number.toFixed for coordinates and pressure, including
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
    if exponent >= 1075 {
        return value;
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

const MAX_MATERIAL_STAMPS: usize = 1024;

/// Interpolate screen positions and pressure before the host raycasts the mesh.
/// The first sample belongs to the previous event and is not emitted again.
///
/// # Safety
/// Samples holds MAX_MATERIAL_STAMPS writable triples, disjoint from segment.
#[no_mangle]
pub unsafe extern "C" fn sample_material_brush_segment(
    segment: &[[f64; 3]; 2],
    spacing: f64,
    uv: bool,
    samples: *mut [f64; 3],
) -> usize {
    let [[x, y, pressure], [end_x, end_y, end_pressure]] = *segment;
    let (dx, dy) = (end_x - x, end_y - y);
    let distance = dx.hypot(dy);
    let pressure_change = end_pressure - pressure;
    if uv && distance < spacing && (end_pressure.is_nan() || pressure_change.abs() < 0.03) {
        return 0;
    }
    let steps = ((distance / spacing).ceil() as usize).clamp(1, MAX_MATERIAL_STAMPS);
    for (index, sample) in unsafe { from_raw_parts_mut(samples, steps) }
        .iter_mut()
        .enumerate()
    {
        let t = (index + 1) as f64 / steps as f64;
        *sample = [x + dx * t, y + dy * t, pressure + pressure_change * t];
    }
    steps
}

/// Quantize a ray hit or an authored UV stamp. World positions close to the
/// last hit are redundant only if the stylus pressure is unchanged.
#[no_mangle]
pub extern "C" fn record_material_brush_stamp(
    location: &[f64; 6],
    last: &[f64; 4],
    pressure: f64,
    radius: f64,
    uv: bool,
    output: &mut [f64; 7],
) -> bool {
    let stored_pressure = if pressure.is_nan() {
        pressure
    } else {
        fixed(pressure, 10_000)
    };
    if uv {
        output[0] = fixed(location[0], 1_000_000);
        output[1] = fixed(location[1], 1_000_000);
        output[2] = stored_pressure;
    } else {
        let [x, y, z, last_pressure] = *last;
        let (dx, dy, dz) = (location[0] - x, location[1] - y, location[2] - z);
        if (pressure.is_nan() || (pressure - last_pressure).abs() < 0.03)
            && (dx * dx + dy * dy + dz * dz).sqrt() < radius * 0.12
        {
            return false;
        }
        for (value, out) in location.iter().zip(output.iter_mut()) {
            *out = fixed(*value, 100_000);
        }
        output[6] = stored_pressure;
    }
    true
}

/// Thin a long stroke while retaining the first and last sample of every
/// disconnected run. The host uses the returned source indices to keep stamps.
///
/// # Safety
/// Breaks is a sorted list of break_count interior stamp indices. Retained
/// holds count writable indices. Adjusted holds break_count writable indices.
/// All buffers are aligned and disjoint.
#[no_mangle]
pub unsafe extern "C" fn thin_uv_brush_history(
    count: u32,
    breaks: *const u32,
    break_count: usize,
    retained: *mut u32,
    adjusted: *mut u32,
) -> usize {
    let breaks = unsafe { from_raw_parts(breaks, break_count) };
    let retained = unsafe { from_raw_parts_mut(retained, count as usize) };
    let adjusted = unsafe { from_raw_parts_mut(adjusted, break_count) };
    let (mut kept, mut next_break) = (0, 0);
    for index in 0..count {
        let starts_run = breaks.get(next_break) == Some(&index);
        if starts_run {
            adjusted[next_break] = kept as u32;
            next_break += 1;
        }
        if index % 2 == 0
            || starts_run
            || breaks.get(next_break) == Some(&(index + 1))
            || index + 1 == count
        {
            retained[kept] = index;
            kept += 1;
        }
    }
    kept
}
