//! Preserve glyph proportions on a locally orthogonal, non-uniform UV map.
//! Return a relative scale only: the caller fits the raster inside its original box.
use crate::mesh_vectors::{difference, dot, Point, Triangle};
use crate::registration_surface::Surface;

// Derivatives in model space per unit of U and V. Text samples one point,
// panel measurements use the same basis across the whole clipped surface.
pub(crate) fn basis(
    uv: [[f64; 2]; 3],
    xyz: Triangle,
    sample: Option<[f64; 2]>,
) -> Option<[Point; 2]> {
    let [[x, y], b, c] = uv;
    let (du, dv) = (b[0] - x, b[1] - y);
    let (eu, ev) = (c[0] - x, c[1] - y);
    let det = du * ev - dv * eu;
    if det.abs() < 1e-14 {
        return None;
    }
    if let Some([u, v]) = sample {
        let p = ((u - x) * ev - (v - y) * eu) / det;
        let q = ((v - y) * du - (u - x) * dv) / det;
        if p < -1e-8 || q < -1e-8 || p + q > 1.00000001 {
            return None;
        }
    }
    let a = difference(xyz[1], xyz[0]);
    let b = difference(xyz[2], xyz[0]);
    let tu = std::array::from_fn(|i| (a[i] * ev - b[i] * dv) / det);
    let tv = std::array::from_fn(|i| (b[i] * du - a[i] * eu) / det);
    Some([tu, tv])
}

fn stretch(uv: [[f64; 2]; 3], xyz: Triangle, sample: [f64; 2]) -> Option<f64> {
    axis_ratio(basis(uv, xyz, Some(sample))?)
}

pub(crate) fn axis_ratio([tu, tv]: [Point; 2]) -> Option<f64> {
    let (lu, lv) = (dot(tu, tu).sqrt(), dot(tv, tv).sqrt());
    // Two scale factors cannot undo severe shear.
    if lu == 0. || lv == 0. || dot(tu, tv).abs() > 0.15 * lu * lv {
        return None;
    }
    Some(lu / lv)
}

pub(crate) fn aspect(ratios: impl Iterator<Item = f64>) -> Option<f64> {
    let mut range = (f64::INFINITY, 0_f64);
    for r in ratios {
        if !(0.05..=20.).contains(&r) {
            return None;
        }
        range = (range.0.min(r), range.1.max(r));
    }
    // No surface, or overlapping islands with incompatible scales.
    if !range.0.is_finite() || range.1 > range.0 * 1.03 {
        return None;
    }
    Some((range.0 + range.1) * 0.5)
}

fn axes(ratio: Option<f64>) -> [f64; 2] {
    let r = ratio.unwrap_or(1.);
    if (r - 1.).abs() < 0.001 {
        return [1.; 2];
    }
    [(1. / r).min(1.), r.min(1.)]
}

pub(crate) fn at(mesh: &Surface, slot: i32, [u, top]: [f64; 2]) -> [f64; 2] {
    axes(surface_aspect(mesh, slot, [u, top]))
}

pub(crate) fn surface_aspect(mesh: &Surface, slot: i32, [u, top]: [f64; 2]) -> Option<f64> {
    aspect(mesh.uv.iter().enumerate().filter_map(|(i, uv)| {
        if mesh.valid[i] == 0 || mesh.materials[i] != slot {
            return None;
        }
        stretch(*uv, mesh.positions[i], [u, 1. - top])
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn glyphs_on_stretched_and_mirrored_charts() {
        let xyz = [[0., 0., 0.], [0., 0., 3.], [1., 0., 0.]];
        for x in [0.25, -0.25] {
            let uv = [[0.5, 0.], [0.5 + x, 0.], [0.5, 0.5]];
            let r = stretch(uv, xyz, [0.5 + x / 4., 0.125]).unwrap();
            assert_eq!(axes(aspect([r, r].into_iter())), [1. / 6., 1.]);
            assert_eq!(axes(aspect([1. / r].into_iter())), [1., 1. / 6.]);
            assert!(stretch(uv, xyz, [0.5 + x, 0.25]).is_none());
        }
    }
    #[test]
    fn unsupported_mapping_keeps_flat_layout() {
        assert_eq!(aspect([].into_iter()), None);
        assert_eq!(aspect([1., 2.].into_iter()), None);
        assert_eq!(axes(aspect([].into_iter())), [1.; 2]);
        assert_eq!(axes(aspect([1., 2.].into_iter())), [1.; 2]);
        assert!(stretch([[0.; 2]; 3], [[1.; 3]; 3], [0.; 2]).is_none());
        assert!(stretch(
            [[0., 0.], [1., 0.], [0., 1.]],
            [[0.; 3], [1., 0., 0.], [1., 1., 0.]],
            [0.1, 0.1]
        )
        .is_none());
    }
}
