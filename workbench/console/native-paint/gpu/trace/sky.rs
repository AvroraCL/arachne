//! Invert the workbench studio gradient once on the host. The latitude
//! distribution of a lat-long texture is proportional to row luminance.
use std::f64::consts::PI;
use std::sync::LazyLock;

const ROWS: usize = 64;
const SHIFT: f64 = 0.5 * PI / ROWS as f64;

// The workbench samples the procedural image at row edges and then filters
// at texel centers. Include that half-row phase in both sampling and lighting.
// Integral of 0.45 + 0.55 * ((1 - cos(theta - SHIFT)) / 2)^2.
fn mass(theta: f64) -> f64 {
    let a = theta - SHIFT;
    0.65625 * theta - 0.275 * (a.sin() + SHIFT.sin())
        + 0.034375 * ((2. * a).sin() + (2. * SHIFT).sin())
}

fn inverse(u: f64) -> [f32; 4] {
    let target = u * mass(PI);
    let (mut lo, mut hi) = (0., PI);
    for _ in 0..32 {
        let mid = (lo + hi) * 0.5;
        if mass(mid) < target {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let (s, c) = ((lo + hi) * 0.5).sin_cos();
    [s as f32, -c as f32, 0., 0.]
}

static QUANTILES: LazyLock<[[f32; 4]; ROWS + 1]> =
    LazyLock::new(|| std::array::from_fn(|i| inverse(i as f64 / ROWS as f64)));

pub(super) fn append(studio: &mut Vec<[f32; 4]>) {
    // Header at index 7, then ROWS+1 directions, then the light records.
    debug_assert_eq!(studio.len(), 7);
    studio.push([
        ROWS as f32,
        (1. / (2. * PI * mass(PI))) as f32,
        SHIFT.sin() as f32,
        SHIFT.cos() as f32,
    ]);
    studio.extend_from_slice(&QUANTILES[..]);
}

#[test]
fn studio_sky_cdf_covers_both_poles_and_normalizes() {
    let mut studio = vec![[0.; 4]; 7];
    append(&mut studio);
    assert_eq!(studio.len(), 9 + studio[7][0] as usize);
    assert!((2. * PI * mass(PI) * studio[7][1] as f64 - 1.).abs() < 1e-6);
    for (i, row) in studio[8..].iter().enumerate() {
        let theta = (row[0] as f64).atan2(-row[1] as f64);
        assert!((mass(theta) / mass(PI) - i as f64 / ROWS as f64).abs() < 1e-6);
    }
}
