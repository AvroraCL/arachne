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
    finish: bool,
) -> usize {
    let [[x, y, pressure], [end_x, end_y, end_pressure]] = *segment;
    let (dx, dy) = (end_x - x, end_y - y);
    let distance = dx.hypot(dy);
    let pressure_change = end_pressure - pressure;
    // Spacing throttles intermediate events only. A short final movement
    // should still land at the authored endpoint, even with a large brush.
    if uv && distance < spacing && (!finish || distance == 0.0)
        && (end_pressure.is_nan() || pressure_change.abs() < 0.03)
    {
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
    finish: bool,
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
        if pressure.is_nan() || (pressure - last_pressure).abs() < 0.03 {
            let redundant = if finish {
                // Do not double-stamp a click or a hit rounded to the same point.
                (0..3).all(|axis| fixed(location[axis], 100_000) == last[axis])
            } else {
                (dx * dx + dy * dy + dz * dz).sqrt() < radius * 0.12
            };
            if redundant {
                return false;
            }
        }
        for (value, out) in location.iter().zip(output.iter_mut()) {
            *out = fixed(*value, 100_000);
        }
        output[6] = stored_pressure;
    }
    true
}

// Measure deviation from the segment between the surviving neighbors in
// grid pixels. A change in pressure matters even on a perfectly straight line.
fn loss([a, b, c]: [[f64; 3]; 3]) -> f64 {
    let delta = |p: [f64; 3]| {
        [
            (p[0] - a[0]) * 4096.,
            (p[1] - a[1]) * 4096.,
            (p[2] - a[2]) * 32.,
        ]
    };
    let v = delta(c);
    let w = delta(b);
    let dot = |p: [f64; 3], q: [f64; 3]| p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    let length = dot(v, v);
    let t = (dot(v, w) / length.max(1e-12)).clamp(0., 1.);
    let error = [w[0] - t * v[0], w[1] - t * v[1], w[2] - t * v[2]];
    // Break ties in favor of keeping even spacing on low curvature runs.
    dot(error, error) + length * 1e-5
}

/// Remove low-error, non-adjacent samples. The next pass recomputes errors
/// using the new neighbors. Never join disconnected runs or drop their ends.
///
/// # Safety
/// Input and scratch contain count records. Retained has count slots. Breaks
/// and adjusted have break_count slots. Buffers are aligned and disjoint.
#[no_mangle]
pub unsafe extern "C" fn simplify_uv_brush_history(
    count: usize,
    points: *const [f64; 3],
    scratch: *mut [f64; 2],
    breaks: *const u32,
    break_count: usize,
    retained: *mut u32,
    adjusted: *mut u32,
) -> usize {
    let points = unsafe { from_raw_parts(points, count) };
    let ranks = unsafe { from_raw_parts_mut(scratch, count) };
    let breaks = unsafe { from_raw_parts(breaks, break_count) };
    let keep = unsafe { from_raw_parts_mut(retained, count) };
    let adjusted = unsafe { from_raw_parts_mut(adjusted, break_count) };
    keep.fill(1);
    let mut n = 0;
    for (i, triple) in points.windows(3).enumerate() {
        if breaks.binary_search(&((i + 1) as u32)).is_ok()
            || breaks.binary_search(&((i + 2) as u32)).is_ok()
        {
            continue;
        }
        ranks[n] = [loss([triple[0], triple[1], triple[2]]), (i + 1) as f64];
        n += 1;
    }
    ranks[..n].sort_unstable_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    let mut removed = 0;
    for &[_score, index] in &ranks[..n] {
        if removed >= count / 3 {
            break;
        }
        let i = index as usize;
        if keep[i - 1] != 0 && keep[i + 1] != 0 {
            keep[i] = 0;
            removed += 1;
        }
    }
    let (mut kept, mut next) = (0, 0);
    for i in 0..count {
        if breaks.get(next) == Some(&(i as u32)) {
            adjusted[next] = kept as u32;
            next += 1;
        }
        if keep[i] != 0 {
            keep[kept] = i as u32;
            kept += 1;
        }
    }
    kept
}
