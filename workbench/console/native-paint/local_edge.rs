//! The swept coverage brush, with the scanline conventions used by existing
//! Pillow masks. See THIRD_PARTY.md for the Pillow license and sources.
//! Copyright (c) 1996-2006 Fredrik Lundh
//! Copyright (c) 1997-2006 Secret Labs AB

use crate::{byte_mask, morphology, path_selection};
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 2];

fn line(pixels: &mut [u8], shape: [usize; 2], a: Point, b: Point, width: f64) {
    let [x, y] = a.map(|value| value as i32);
    let [end_x, end_y] = b.map(|value| value as i32);
    let dx = f64::from(end_x - x);
    let dy = f64::from(end_y - y);
    let distance = dx.hypot(dy);
    if distance == 0.0 {
        return; // The endpoint is filled by its disk.
    }
    let round_down = |value: f64| (value.abs() - 0.5).ceil().copysign(value) as i32;
    let half = (width - 1.0) * 0.5;
    let narrow = f64::from(round_down(half)) / distance;
    let wide = half.round() / distance;
    let [left, right, top, bottom] =
        [narrow * dy, wide * dy, narrow * dx, wide * dx].map(round_down);
    path_selection::fill_quad(
        [
            [x - left, y + bottom],
            [end_x - left, end_y + bottom],
            [end_x + right, end_y - top],
            [x + right, y - top],
        ],
        pixels,
        shape,
    );
}

fn ellipse_rows(a: i64, b: i64, mut span: impl FnMut(i64, i64)) {
    let error = |x: i64, y: i64| (a * a * y * y + b * b * x * x - a * a * b * b).abs();
    let (mut u, mut v) = (a, b % 2);
    let mut previous_row = -1;
    // Trace the outer quadrant on a doubled integer grid.
    loop {
        if v != previous_row {
            span(u, v);
            if v != 0 {
                span(u, -v);
            }
            previous_row = v;
        }
        if u == a % 2 && v == b {
            break;
        }
        let mut next = (u, v + 2);
        if u > 1 {
            for candidate in [(u - 2, v + 2), (u - 2, v)] {
                if error(candidate.0, candidate.1) < error(next.0, next.1) {
                    next = candidate;
                }
            }
        }
        (u, v) = next;
    }
}

fn ellipse(
    pixels: &mut [u8],
    [width, height]: [usize; 2],
    bounds: [f64; 4],
    mut clip_span: impl FnMut([i64; 2], i64) -> [Option<[i64; 2]>; 2],
) {
    let [left, top, right, bottom] = bounds.map(|value| value as i32);
    let (a, b) = (i64::from(right - left), i64::from(bottom - top));
    ellipse_rows(a, b, |extent, v| {
        let y = top + ((b + v) / 2) as i32;
        if !(0..height as i32).contains(&y) {
            return;
        }
        let row = &mut pixels[y as usize * width..(y as usize + 1) * width];
        // Split the scanline in the doubled grid before any clipping and rounding.
        let center = a % 2;
        let right_start = if center == 0 { 2 } else { center };
        for half in [[-extent, -center], [right_start, extent]] {
            if half[0] > half[1] {
                continue;
            }
            for [from, to] in clip_span(half, v).into_iter().flatten() {
                let start = (left + ((a + from) / 2) as i32).max(0) as usize;
                let end = (left + ((a + to) / 2) as i32 + 1).clamp(0, width as i32) as usize;
                if start < end {
                    row[start..end].fill(255);
                }
            }
        }
    });
}

fn clip([left, right]: [i64; 2], y: i64, [a, b]: [f64; 2]) -> Option<[i64; 2]> {
    const EPSILON: f64 = 1.0e-9;
    let by = b * y as f64;
    if a.abs() < EPSILON {
        return (by >= -EPSILON).then_some([left, right]);
    }
    let crossing = -by / a;
    let [from, to] = if a > 0.0 {
        [left.max(crossing.round() as i64), right]
    } else {
        [left, right.min(crossing.round() as i64)]
    };
    (from <= to).then_some([from, to])
}

fn pie(pixels: &mut [u8], shape: [usize; 2], bounds: [f64; 4], start: f64, end: f64) {
    let (start, end) = (start as f32, end as f32);
    let first = start.rem_euclid(360.0);
    let span = if end < first {
        (360.0 - (first - end) % 360.0) % 360.0
    } else {
        (end - first) % 360.0
    };
    let end = first + span;
    if end == first {
        return;
    }
    let (s1, c1) = (f64::from(first) * std::f64::consts::PI / 180.0).sin_cos();
    let (s2, c2) = (f64::from(end) * std::f64::consts::PI / 180.0).sin_cos();
    let [left, top, right, bottom] = bounds.map(|value| value as i32);
    let (a, b) = (f64::from(right - left), f64::from(bottom - top));
    let left_edge = [-b * s1, a * c1];
    let right_edge = [b * s2, -a * c2];
    let spike = [a * (c1 + c2) * 0.5, b * (s1 + s2) * 0.5];
    let intersect = |a: [i64; 2], b: [i64; 2]| {
        let [left, right] = [a[0].max(b[0]), a[1].min(b[1])];
        (left <= right).then_some([left, right])
    };

    ellipse(pixels, shape, bounds, |half, y| {
        let left = clip(half, y, left_edge);
        let right = clip(half, y, right_edge);
        if span >= 180.0 {
            return [left, right];
        }
        let sector = left
            .zip(right)
            .and_then(|(left, right)| intersect(left, right));
        let sector = if span < 90.0 {
            sector
                .zip(clip(half, y, spike))
                .and_then(|(a, b)| intersect(a, b))
        } else {
            sector
        };
        [sector, None]
    });
}

pub(crate) fn stencil(swept: &mut [u8], points: &[Point], shape: [usize; 2], radius: f64) {
    let width = (radius * 1.6).round_ties_even();
    for pair in points.windows(2) {
        line(swept, shape, pair[0], pair[1], width);
    }
    for joint in points.windows(3).filter(|_| width > 4.0) {
        let direction = |a: Point, b: Point| {
            (b[0] - a[0])
                .atan2(a[1] - b[1])
                .to_degrees()
                .rem_euclid(360.0)
        };
        let before = direction(joint[0], joint[1]);
        let after = direction(joint[1], joint[2]);
        if before == after {
            continue;
        }
        let turn = if after > before {
            after - before > 180.0
        } else {
            before - after < 180.0
        };
        let center = joint[1];
        let [x, y] = center;
        let (start, end) = if turn {
            (after + 90.0, before + 90.0)
        } else {
            (before - 90.0, after - 90.0)
        };
        pie(
            swept,
            shape,
            [
                x - width * 0.5 + 1.0,
                y - width * 0.5 + 1.0,
                x + width * 0.5 - 1.0,
                y + width * 0.5 - 1.0,
            ],
            start - 90.0,
            end - 90.0,
        );
        if width <= 8.0 {
            continue;
        }
        let join = |angle: f64| {
            let angle = (if turn { angle + 90.0 } else { angle - 90.0 }) - 90.0;
            let (sine, cosine) = angle.to_radians().sin_cos();
            let inset = width * 0.5 - 1.0;
            [
                center[0] + (inset * cosine).trunc(),
                center[1] + (inset * sine).trunc(),
            ]
        };
        // At acute turns the old round join includes a three-pixel bridge.
        line(swept, shape, join(before), center, 3.0);
        line(swept, shape, center, join(after), 3.0);
    }
    let tip = radius * 0.8;
    for &[x, y] in points {
        ellipse(
            swept,
            shape,
            [x - tip, y - tip, x + tip, y + tip],
            |span, _| [Some(span), None],
        );
    }
    byte_mask::gaussian(swept, shape, (radius * 0.12) as f32);
}

/// # Safety
/// Points contains count finite xy pairs in crop coordinates. Output is a
/// disjoint, zeroed width by height byte buffer. The caller uses the same
/// bounded brush radius and crop as the selection request.
#[no_mangle]
pub unsafe extern "C" fn arachne_edge_stencil_v1(
    points: *const Point,
    count: usize,
    width: usize,
    height: usize,
    radius: usize,
    output: *mut u8,
) {
    let points = unsafe { from_raw_parts(points, count) };
    let output = unsafe { from_raw_parts_mut(output, width * height) };
    stencil(output, points, [width, height], radius as f64);
}

pub(crate) fn window(points: &[Point], size: usize, radius: usize, amount: i32) -> [usize; 4] {
    let margin = radius as f64 + f64::from(amount.abs().max(4)) + 8.0;
    let [left, top] = [0, 1].map(|axis| {
        (points
            .iter()
            .map(|point| point[axis])
            .fold(f64::INFINITY, f64::min) * size as f64
            - margin)
            .floor()
            .max(0.0) as usize
    });
    let [right, bottom] = [0, 1].map(|axis| {
        (points
            .iter()
            .map(|point| point[axis])
            .fold(f64::NEG_INFINITY, f64::max) * size as f64
            + margin)
            .ceil()
            .min(size as f64) as usize
    });
    [left, top, right, bottom]
}

pub(crate) fn local_points(points: &[Point], size: usize, [left, top, ..]: [usize; 4]) -> Vec<Point> {
    points.iter().map(|&[x, y]| [x * size as f64 - left as f64, y * size as f64 - top as f64]).collect()
}

pub(crate) fn refine(pixels: &mut [u8], size: usize, points: &[Point], radius: usize, amount: i32) {
    let window = window(points, size, radius, amount);
    let [left, top, right, bottom] = window;
    let points = local_points(points, size, window);
    let shape = [right - left, bottom - top];
    let [width, height] = shape;
    let mut weights = vec![0; width * height];
    stencil(&mut weights, &points, shape, radius as f64);
    let mut target = vec![0; width * height];
    let row_at = |y| {
        let start = (top + y) * size + left;
        &pixels[start..start + width]
    };
    match amount {
        0 => {
            for (y, row) in target.chunks_exact_mut(width).enumerate() {
                row.copy_from_slice(row_at(y));
            }
            byte_mask::gaussian(&mut target, shape, 3.0);
        }
        1.. => morphology::morph::<true>(row_at, &mut target, shape, amount as usize),
        _ => morphology::morph::<false>(row_at, &mut target, shape, amount.unsigned_abs() as usize),
    }
    for (y, (weights, target)) in weights
        .chunks_exact(width)
        .zip(target.chunks_exact(width))
        .enumerate()
    {
        let start = (top + y) * size + left;
        for ((value, &target), &weight) in pixels[start..start + width]
            .iter_mut()
            .zip(target)
            .zip(weights)
        {
            let previous = f32::from(*value);
            let amount = f32::from(weight) / 255.0;
            *value = (previous + (f32::from(target) - previous) * amount).round_ties_even() as u8;
        }
    }
}
