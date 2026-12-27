//! Local drawing preview windows on the full editing grid.

use crate::document_dimensions::{valid_move_strip, GRID};

const SIDES: [f64; 6] = [256., 512., 768., 1024., 1536., 2048.];

fn side_for(needed: f64, limit: f64) -> Option<f64> {
    SIDES
        .into_iter()
        .find(|&side| side >= needed && side <= limit)
}

fn centered(ranges: [[f64; 2]; 2], limit: f64, stroke: bool, output: &mut [f64]) -> bool {
    if ranges.iter().any(|&[start, end]| end <= start) {
        return false;
    }
    let extent = (ranges[0][1] - ranges[0][0]).max(ranges[1][1] - ranges[1][0]);
    let needed = if stroke { extent.ceil() + 2. } else { extent };
    let Some(side) = side_for(needed, limit) else {
        return false;
    };
    for (axis, [start, end]) in ranges.into_iter().enumerate() {
        let center = (start + end - side) / 2.;
        let origin = if stroke {
            center.round()
        } else {
            center.floor()
        };
        output[axis] = origin.clamp(0., GRID - side) as usize as f64;
    }
    output[2] = side;
    true
}

/// # Safety
/// Buffer contains length initialized writable floats. After three output
/// slots and two visible ranges, each stroke is radius, custom-tip flag,
/// scatter, stamp count and that many xy pairs. Returns 0 for a full frame,
/// 3 for a square or 4 for a saved strip (reusing the first visible slot).
#[no_mangle]
pub unsafe extern "C" fn plan_live_stroke_window(
    buffer: *mut f64,
    length: usize,
    bleed: f64,
    displayed: usize,
    saved_strip: bool,
) -> usize {
    let data = unsafe { std::slice::from_raw_parts_mut(buffer, length) };
    let (output, payload) = data.split_at_mut(3);
    let (visible, mut strokes) = payload.split_at(4);
    let mut bounds = [[GRID, 0.]; 2];
    while let [radius, has_tip, scatter, count, rest @ ..] = strokes {
        let tip = if *has_tip != 0. {
            std::f64::consts::SQRT_2
        } else {
            1.
        };
        let reach = radius * (tip + scatter) * GRID + 4. + bleed;
        let (stamps, next) = rest.split_at(*count as usize * 2);
        // A filtered draft can reuse the displayed prefix only while a longer
        // path cannot change its dab spacing (see brush::for_each_dab). Count
        // disconnected sections conservatively, including the jump distance.
        let first = displayed.saturating_sub(1);
        if displayed != 0 {
            if !next.is_empty() || displayed >= *count as usize {
                return 0;
            }
            let diameter = 2. * radius * GRID;
            let budget = (128_000_000. / (diameter * diameter)).clamp(256., 16000.);
            let mut length = 0.;
            for pair in stamps.windows(4).step_by(2) {
                length += (pair[2] - pair[0]).hypot(pair[3] - pair[1]) * GRID;
                if length + 1. >= budget {
                    return 0;
                }
            }
        }
        for stamp in stamps.chunks_exact(2).skip(first) {
            for (range, position) in bounds.iter_mut().zip(stamp) {
                let center = position * GRID;
                range[0] = range[0].min(center - reach);
                range[1] = range[1].max(center + reach);
            }
        }
        strokes = next;
    }
    let ranges = std::array::from_fn(|axis| {
        [
            0.0f64.max(visible[2 * axis] - 24.).max(bounds[axis][0]),
            GRID.min(visible[2 * axis + 1] + 24.).min(bounds[axis][1]),
        ]
    });
    if saved_strip && ranges.iter().all(|[a, b]| a < b) {
        // A run of widely spaced dabs or one long straight stroke would
        // otherwise confirm an entire square full of untouched pixels.
        // Keep the same tip, scatter and filter padding, plus one guard pixel.
        let [[x, right], [y, bottom]] = ranges.map(|[a, b]| {
            [(a.floor() - 1.).max(0.), (b.ceil() + 1.).min(GRID)]
        });
        let rect = [x, y, right - x, bottom - y];
        if valid_move_strip(rect.map(|value| value as usize)) {
            data[..4].copy_from_slice(&rect);
            return 4;
        }
    }
    if centered(ranges, 2048., true, output) {
        3
    } else {
        0
    }
}

#[no_mangle]
pub extern "C" fn plan_live_bounded_window(
    data: &mut [f64; 15],
    has_bounds: bool,
    has_visible: bool,
    limit: f64,
) -> bool {
    let ranges = std::array::from_fn(|axis| {
        let first = data[3 + axis];
        let last = first + data[5 + axis];
        let (start, end) = if has_visible {
            (data[7 + 2 * axis].floor(), data[8 + 2 * axis].ceil())
        } else {
            (first.floor(), last.ceil())
        };
        let (lower, upper) = if has_bounds {
            (
                (data[11 + axis] * GRID).floor() - 2.,
                (data[13 + axis] * GRID).ceil() + 2.,
            )
        } else {
            (0., GRID)
        };
        [first.max(start).max(lower), last.min(end).min(upper)]
    });
    centered(ranges, limit, false, data)
}

#[no_mangle]
pub extern "C" fn plan_live_move_window(data: &mut [f64; 6]) -> bool {
    let [left, top, right, bottom, dx, dy] = *data;
    let x = 0.0f64.max(left.min(left + dx * GRID).floor());
    let y = 0.0f64.max(top.min(top + dy * GRID).floor());
    let right = GRID.min(right.max(right + dx * GRID).ceil());
    let bottom = GRID.min(bottom.max(bottom + dy * GRID).ceil());
    let Some(side) = side_for((right - x).max(bottom - y), 2048.) else {
        return false;
    };
    data[..3].copy_from_slice(&[x.min(GRID - side), y.min(GRID - side), side]);
    true
}
