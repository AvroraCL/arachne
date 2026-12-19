//! Signed curvature from the composited layers below the current mask.
use super::{Edge, Op};
use crate::material_mix::WorkingPixel;

pub(super) fn radius(op: &Op, side: usize) -> usize {
    match *op {
        Op::MicroRelief { radius, .. } => (radius.clamp(1, 12) * side).div_ceil(1024),
        _ => 0,
    }
}

pub(super) fn field(
    op: &Op,
    pixels: &[WorkingPixel],
    start: usize,
    allowed: &[u8],
    side: usize,
) -> Option<Vec<f32>> {
    let Op::MicroRelief {
        edge,
        height,
        normal,
        ..
    } = *op
    else {
        return None;
    };
    let r = radius(op, side);
    let mut out = vec![0.; pixels.len()];
    for (i, center) in pixels.iter().enumerate() {
        let id = start + i;
        if allowed[id] == 0 {
            continue;
        }
        let x = id % side;
        // Evaluate symmetric pairs only, so a flat slope and an island boundary
        // cannot become a synthetic ridge. Positive tangent Y points up.
        let mut k = 0.;
        for (step, col, sign) in [(1, 5, 1.), (side, 6, -1.)] {
            let d = step * r;
            if (step == 1 && (x < r || x + r >= side)) || i < d || i + d >= pixels.len() {
                continue;
            }
            if (1..=r).any(|s| allowed[id - s * step] == 0 || allowed[id + s * step] == 0) {
                continue;
            }
            let (a, b) = (&pixels[i - d], &pixels[i + d]);
            k += height * (2. * center[8] - a[8] - b[8]) * 0.25
                + sign * normal * (b[col] - a[col]) * 0.5;
        }
        out[i] = match edge {
            Edge::Convex => k,
            Edge::Concave => -k,
            Edge::Both => k.abs(),
        }
        .clamp(0., 1.);
    }
    Some(out)
}

#[test]
fn signed_height_and_normal_are_band_safe() {
    let mut p = [[0.5; 14]; 9];
    let mask = |p: &[WorkingPixel], edge, a: &[u8]| {
        field(
            &Op::MicroRelief {
                edge,
                radius: 1,
                height: 2.,
                normal: 2.,
            },
            p,
            3,
            a,
            3,
        )
        .unwrap()[4]
    };
    let mut a = [1; 15];
    assert_eq!(mask(&p, Edge::Both, &a), 0.);
    p[4][8] = 1.;
    assert_eq!(mask(&p, Edge::Convex, &a), 1.);
    p[4][8] = 0.;
    assert_eq!(mask(&p, Edge::Concave, &a), 1.);
    p[4][8] = 0.5;
    p[5][5] = 1.;
    p[3][5] = 0.;
    assert_eq!(mask(&p, Edge::Convex, &a), 1.);
    a[6] = 0;
    assert_eq!(mask(&p, Edge::Both, &a), 0.);
}
