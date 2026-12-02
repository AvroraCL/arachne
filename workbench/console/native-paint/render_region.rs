//! Map top-left render rectangles to output pixels.

pub(crate) fn output_size(
    [width, height]: [u32; 2],
    [left, top, right, bottom]: [u32; 4],
    crop: bool,
) -> [u32; 2] {
    if crop {
        [right - left, bottom - top]
    } else {
        [width, height]
    }
}

pub(crate) fn valid_normalized([left, top, right, bottom]: [f64; 4]) -> bool {
    [left, top, right, bottom]
        .into_iter()
        .all(|value| (0.0..=1.0).contains(&value))
        && right - left >= 0.002
        && bottom - top >= 0.002
}

pub(crate) fn normalized_pixels(
    [width, height]: [u32; 2],
    [left, top, right, bottom]: [f64; 4],
) -> [u32; 4] {
    let pair = |low: f64, high: f64, extent: u32| {
        let start = ((low * f64::from(extent)).round() as u32).min(extent - 4);
        let end = ((high * f64::from(extent)).round() as u32).max(start + 4);
        (start, end)
    };
    let (left, right) = pair(left, right, width);
    let (top, bottom) = pair(top, bottom, height);
    [left, top, right, bottom]
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn resolve_render_region(
    data: &mut [f64; 6],
    width: f64,
    height: f64,
    crop: bool,
) -> bool {
    let [left, top, right, bottom, ..] = *data;
    let rect = [left, top, right, bottom];
    if !valid_normalized(rect)
        || ![width, height]
            .into_iter()
            .all(|value| (4.0..=f64::from(u32::MAX)).contains(&value) && value.fract() == 0.0)
    {
        return false;
    }
    let frame = [width as u32, height as u32];
    let pixels = normalized_pixels(frame, rect);
    let [w, h] = output_size(frame, pixels, crop);
    let [left, top, right, bottom] = pixels;
    *data = [left, top, right, bottom, w, h].map(f64::from);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_four_pixels_near_the_bottom_right_and_rounds_half_pixels_up() {
        let frame = [128, 129];
        let rect = [0.995, 0.995, 1.0, 1.0];
        assert!(valid_normalized(rect));
        assert!(!valid_normalized([0.0, 0.0, 0.001, 1.0]));
        assert_eq!(normalized_pixels(frame, rect), [124, 125, 128, 129]);
        assert_eq!(
            normalized_pixels(frame, [2.5 / 128.0, 0.0, 0.5, 1.0]),
            [3, 0, 64, 129]
        );
    }

    #[test]
    fn odd_sized_frame_reports_cropped_and_full_dimensions() {
        let frame = [149, 73];
        let pixels = [11, 7, 149, 63];
        assert_eq!(output_size(frame, pixels, true), [138, 56]);
        assert_eq!(output_size(frame, pixels, false), frame);
    }
}
