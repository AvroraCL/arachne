//! Pixel-space helpers for the drawing workspace.
#[no_mangle]
pub extern "C" fn straighten_angle(dx: f64, dy: f64) -> f64 {
    if dx.hypot(dy) < 2. {
        return 0.;
    }
    let degrees = dy.atan2(dx).to_degrees();
    (degrees / 90.).round() * 90. - degrees
}

// Place a fixed ratio around the opposite corner or the middle of an edge.
// Rectangles use top-left canvas pixels, not the internal 4K editing grid.
#[no_mangle]
pub extern "C" fn constrain_crop(
    rect: &mut [f64; 4],
    width: f64,
    height: f64,
    ratio: f64,
    edges: u32,
) {
    if !ratio.is_finite() || ratio <= 0. {
        return;
    }
    let [x, y, w, h] = *rect;
    let anchor = |bits| match bits {
        1 => 1.,
        2 => 0.,
        _ => 0.5,
    };
    let (ax, ay) = (anchor(edges & 3), anchor((edges >> 2) & 3));
    let (cx, cy) = (x + w * ax, y + h * ay);
    let room = |c: f64, a: f64, extent: f64| {
        if a == 0. {
            extent - c
        } else if a == 1. {
            c
        } else {
            2. * c.min(extent - c)
        }
    };
    let span = if edges & 3 == 0 && edges != 0 {
        h * ratio
    } else if edges & 12 == 0 && edges != 0 {
        w
    } else {
        w.min(h * ratio)
    };
    let span = span
        .min(room(cx, ax, width))
        .min(room(cy, ay, height) * ratio);
    let (w, h) = (span.round().max(1.), (span / ratio).round().max(1.));
    *rect = [
        (cx - w * ax).round().clamp(0., width - w),
        (cy - h * ay).round().clamp(0., height - h),
        w,
        h,
    ];
}

// Transparent pixels carry arbitrary RGB. Weight by coverage and never
// sample beyond a clipped image boundary.
pub(super) fn average(pixels: &[[u8; 4]]) -> [u8; 4] {
    let mut sums = [0u32; 3];
    let mut weight = 0;
    for p in pixels {
        let a = u32::from(p[3]);
        weight += a;
        for c in 0..3 {
            sums[c] += u32::from(p[c]) * a;
        }
    }
    if weight == 0 {
        return [0; 4];
    }
    let [r, g, b] = sums.map(|n| ((n + weight / 2) / weight) as u8);
    [r, g, b, 255]
}
