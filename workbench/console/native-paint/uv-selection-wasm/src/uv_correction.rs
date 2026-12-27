//! Fit one area-preserving transform per island. No vertex is reprojected
//! independently, so a correction cannot open a seam or introduce a fold.
use super::{chart, diagnostics::stretch, dot, sub, Chart, Part, Uv};

fn count(part: &Part, c: &Chart, points: &[Uv]) -> usize {
    c.faces
        .iter()
        .filter(|&&f| {
            let pos = [0, 1, 2].map(|k| part.positions[part.indices[3 * f + k]]);
            let uv = [0, 1, 2].map(|k| points[3 * f + k]);
            stretch(pos, uv).is_some_and(|(s, _, _)| (s * 1000.).round() >= 1500.)
        })
        .count()
}

pub(super) fn correct(
    part: &Part,
    c: &mut Chart,
    points: &mut [Uv],
) -> Result<[usize; 2], &'static str> {
    let mut xx = 0.;
    let mut yy = 0.;
    let mut xy = 0.;
    let mut before = 0;
    // For a triangle with world-to-UV Jacobian J, the trace of
    // C = J*J^T / |det(J)| is r + 1/r, where r is its stretch ratio.
    // Sum the metric with world-area weights to avoid bias from tessellation.
    for &f in &c.faces {
        let pos = [0, 1, 2].map(|k| part.positions[part.indices[3 * f + k]]);
        let uv = [0, 1, 2].map(|k| points[3 * f + k]);
        let Some((ratio, _, paper)) = stretch(pos, uv) else {
            continue;
        };
        before += usize::from((ratio * 1000.).round() >= 1500.);
        let a = sub(pos[1], pos[0]);
        let b = sub(pos[2], pos[0]);
        let (aa, bb, ab) = (dot(a, a) / paper, dot(b, b) / paper, dot(a, b) / paper);
        let [u, v] = [1, 2].map(|i| [uv[i][0] - uv[0][0], uv[i][1] - uv[0][1]]);
        let metric = |i: usize, j: usize| {
            bb * u[i] * u[j] + aa * v[i] * v[j] - ab * (u[i] * v[j] + v[i] * u[j])
        };
        xx += metric(0, 0);
        yy += metric(1, 1);
        xy += metric(0, 1);
    }
    let det = xx * yy - xy * xy;
    if !det.is_finite() || det <= 0. || det < 1e-14 * (xx + yy).powi(2) {
        return Err("岛面积为零或过窄，无法校正比例，请先展开");
    }
    // The unique positive symmetric minimizer under det(M)=1 is
    // det(C)^(1/4) * C^(-1/2). It preserves area, orientation and handedness.
    let s = det.sqrt();
    let factor = 1. / (s * (xx + yy + 2. * s)).sqrt();
    let (a, b, d) = ((yy + s) * factor, -xy * factor, (xx + s) * factor);
    if (a - 1.).abs() + (d - 1.).abs() + b.abs() < 1e-6 {
        return Ok([before, before]);
    }
    for &face in &c.faces {
        for point in &mut points[3 * face..3 * face + 3] {
            let (x, y) = (point[0] - c.min[0], point[1] - c.min[1]);
            *point = [a * x + b * y, b * x + d * y];
        }
    }
    *c = chart(c.part, std::mem::take(&mut c.faces), points);
    Ok([before, count(part, c, points)])
}

// Comparing total texture and surface areas weights density by actual surface,
// not face count. Measure the final f32 coordinates used by the saved GLB.
pub(super) fn compare(part: &Part, c: &Chart, points: &[Uv], size: Uv) -> [u32; 10] {
    let mut world = [0.; 2];
    let mut atlas = [0.; 2];
    let mut peak = [0u32; 2];
    let mut narrow = [f64::INFINITY; 2];
    let mut hot = [0u32; 2];
    for &f in &c.faces {
        let rows = [0, 1, 2].map(|i| part.indices[3 * f + i]);
        let pos = rows.map(|i| part.positions[i]);
        let before = rows.map(|i| part.uv[i]);
        let after = [0, 1, 2].map(|i| points[3 * f + i].map(|x| x as f32 as f64));
        for (i, tri) in [before, after].into_iter().enumerate() {
            let px = tri.map(|[u, v]| [u * size[0], v * size[1]]);
            if let Some((ratio, surface, paper)) = stretch(pos, px) {
                world[i] += surface;
                atlas[i] += paper;
                let value = (ratio * 1000.).round() as u32;
                peak[i] = peak[i].max(value);
                hot[i] += u32::from(value >= 1500);
                narrow[i] = narrow[i].min(super::diagnostics::minimum((ratio, surface, paper)));
            } else {
                narrow[i] = 0.;
            }
        }
    }
    let density = |i: usize| {
        if world[i] > 0. {
            (atlas[i] / world[i]).sqrt().round() as u32
        } else {
            0
        }
    };
    [
        c.part as u32,
        part.islands[c.faces[0]] as u32,
        density(0),
        density(1),
        peak[0],
        peak[1],
        hot[0],
        hot[1],
        narrow[0].round() as u32,
        narrow[1].round() as u32,
    ]
}
