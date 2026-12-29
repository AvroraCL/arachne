//! Shared numeric control calculations. The browser owns the input and its events.

/// # Safety
/// The caller supplies a readable UTF-8 buffer of `length` bytes.
#[no_mangle]
pub unsafe extern "C" fn workspace_expression(ptr: *const u8, length: usize, current: f64) -> f64 {
    let bytes = unsafe { std::slice::from_raw_parts(ptr, length) };
    std::str::from_utf8(bytes)
        .ok()
        .and_then(crate::numeric_expression::Program::compile)
        // A field has no animation context. Referencing frame/time fails closed.
        .and_then(|program| program.eval(current, f64::NAN, f64::NAN))
        .unwrap_or(f64::NAN)
}

fn clamp(value: f64, low: f64, high: f64) -> f64 {
    if value.is_nan() || low.is_nan() || high.is_nan() {
        return f64::NAN;
    }
    value.min(high).max(low)
}

#[no_mangle]
pub extern "C" fn workspace_range_percent(value: f64, low: f64, high: f64) -> f64 {
    if !value.is_finite() || !low.is_finite() || !high.is_finite() || high <= low {
        return 0.0;
    }
    clamp((value - low) / (high - low) * 100.0, 0.0, 100.0)
}

#[no_mangle]
pub extern "C" fn workspace_scrub_value(value: f64, delta: f64, span: f64, fine: bool) -> f64 {
    value + delta * span / 240.0 * if fine { 0.1 } else { 1.0 }
}

#[no_mangle]
pub unsafe extern "C" fn workspace_scrub_step(
    output: *mut [f64; 2],
    raw: f64,
    initial: f64,
    start: f64,
    last: f64,
    current: f64,
    low: f64,
    high: f64,
    step: f64,
    base: f64,
    span: f64,
    moved: bool,
    fine: bool,
    numeric: bool,
) -> u32 {
    if !moved && (current - start).abs() < 3.0 {
        return 0;
    }
    let raw = clamp(workspace_scrub_value(raw, current - last, span, fine), low, high);
    let next = if numeric && step > 0.0 {
        let lowest = ((low - base) / step - 1e-8).ceil();
        let highest = ((high - base) / step + 1e-8).floor();
        let units = (raw - base) / step;
        let floor = units.floor();
        // Match the browser's half-step rounding toward positive infinity.
        let rounded = if units - floor >= 0.5 { floor + 1.0 } else { floor };
        base + clamp(rounded, lowest, highest) * step
    } else {
        raw
    };
    // The caller supplies two f64 slots from the shared coordinate buffer.
    *output = [raw, next];
    let tolerance = f64::EPSILON * initial.abs().max(span / 240.0) * 4.0;
    if numeric && (next - initial).abs() <= tolerance {
        2
    } else {
        1
    }
}

/// Snap relative to the HTML step base, keeping half steps toward +infinity.
/// Finite endpoints stay reachable even when they fall between coarse stops.
#[no_mangle]
pub extern "C" fn workspace_snap_value(
    value: f64,
    low: f64,
    high: f64,
    base: f64,
    step: f64,
    coarse: f64,
    fine: bool,
) -> f64 {
    if value <= low || value >= high || !coarse.is_finite() || coarse <= 0.0 {
        return value;
    }
    let mut interval = if fine { coarse / 10.0 } else { coarse };
    let mut offset = 0.0;
    if step > 0.0 {
        interval = (interval / step).round().max(1.0) * step;
        if (base / step - (base / step).round()).abs() > 1e-7 {
            offset = base;
        }
    }
    clamp(offset + ((value - offset) / interval + 0.5).floor() * interval, low, high)
}

/// # Safety
/// The caller supplies a readable UTF-8 buffer of length bytes.
#[no_mangle]
pub unsafe extern "C" fn mesh_distance_expression(ptr: *const u8, length: usize) -> f64 {
    let bytes = unsafe { std::slice::from_raw_parts(ptr, length) };
    std::str::from_utf8(bytes)
        .ok()
        .and_then(|s| crate::numeric_expression::Program::parse(s, true))
        .and_then(|p| p.eval(f64::NAN, f64::NAN, f64::NAN))
        .unwrap_or(f64::NAN)
}

// The sensitivity and the on-screen guide must agree even when the
// projected normal points at the viewer or the loop edge is subpixel.
fn drag_axis(kind: u32, ax: f64, ay: f64, scale: f64) -> (f64, f64, f64) {
    let length = ax.hypot(ay);
    match kind {
        1 if length > 1.0 => (ax / length, ay / length, 100.0 / length),
        1 => (1.0, 0.0, 0.25),
        2 if length * scale > 50.0 => (ax / length, ay / length, scale),
        2 => (0.0, -1.0, scale),
        _ => (1.0, 0.0, 1.0),
    }
}

/// # Safety
/// The caller supplies two writable f64 values for the unit direction.
#[no_mangle]
pub unsafe extern "C" fn mesh_guide_direction(
    out: *mut f64, kind: u32, x: f64, y: f64, ax: f64, ay: f64, scale: f64,
) -> bool {
    let (u, v) = match kind {
        0 | 4 => {
            let radius = x.hypot(y);
            if radius < 1.0 { return false; }
            if kind == 4 { (-y / radius, x / radius) } else { (x / radius, y / radius) }
        }
        _ => {
            let (dx, dy, _) = drag_axis(kind, ax, ay, scale);
            (dx, dy)
        }
    };
    if !u.is_finite() || !v.is_finite() { return false; }
    unsafe { out.cast::<[f64; 2]>().write([u, v]); }
    true
}

/// Project the gesture in screen space. Axis is the projected edge (loop)
/// or unit normal (extrusion), scale is local millimeters per CSS pixel.
#[no_mangle]
pub extern "C" fn mesh_drag_delta(
    kind: u32, x: f64, y: f64, dx: f64, dy: f64, ax: f64, ay: f64, scale: f64,
) -> f64 {
    let delta = if matches!(kind, 1 | 2) {
        let (u, v, gain) = drag_axis(kind, ax, ay, scale);
        (dx * u + dy * v) * gain
    } else {
        ((x + dx).hypot(y + dy) - x.hypot(y)) * scale
    };
    if delta.is_finite() { delta } else { 0.0 }
}
