//! Automatic packs reserve space around neighbouring charts. Free transforms
//! have no such guarantee, so reject ambiguous writes before staging any PNG.
use super::super::{visit_face, Point, Result, EMPTY};

pub(super) struct Guard(Vec<u64>);

fn span(face: &[Point], axis: usize) -> [f64; 2] {
    let [a, b, c] = [0, 1, 2].map(|i| face[i][axis]);
    [a.min(b).min(c), a.max(b).max(c)]
}

// In a tangent map only translation and a positive uniform scale preserve
// the encoded directions. Allow for round-off in glTF's f32 UVs.
fn preserves_basis(from: &[Point], to: &[Point]) -> bool {
    let coefficients = |face: &[Point]| {
        [
            face[1][0] - face[0][0],
            face[1][1] - face[0][1],
            face[2][0] - face[0][0],
            face[2][1] - face[0][1],
        ]
    };
    let a = coefficients(from);
    let b = coefficients(to);
    let length = a.iter().map(|x| x * x).sum::<f64>();
    let scale = a.iter().zip(b).map(|(x, y)| x * y).sum::<f64>() / length;
    // Far UDIM rows have coarser f32 spacing than the first row.
    let magnitude = from
        .iter()
        .chain(to)
        .flatten()
        .map(|x| x.abs())
        .fold(1., f64::max);
    scale.is_finite()
        && scale > 0.
        && a.iter().zip(b).all(|(x, y)| {
            (x * scale - y).abs() <= 2. * f32::EPSILON as f64 * magnitude * (1. + scale)
        })
}

impl Guard {
    pub(super) fn new(
        src: &[Point],
        dst: &[Point],
        side: usize,
        tangents: bool,
        tile: usize,
        destination: usize,
        blank: bool,
    ) -> Result<Self> {
        let faces = || src.chunks_exact(3).zip(dst.chunks_exact(3));
        let offset = |n: usize| [((n - 1001) % 10) as f64, -(((n - 1001) / 10) as f64)];
        let origin = offset(destination);
        let source = offset(tile);
        let mut region = origin.map(|n| [n + 1., n]);
        for (from, to) in faces().filter(|(a, b)| a != b) {
            if from
                .iter()
                .any(|p| (0..2).any(|i| !(source[i]..=source[i] + 1.).contains(&p[i])))
                || to
                    .iter()
                    .any(|p| (0..2).any(|i| !(origin[i]..=origin[i] + 1.).contains(&p[i])))
            {
                if tile != destination {
                    return Err("跨瓦片移动需要选择完整的 UV 岛".into());
                }
                return Err("保持独立贴图时，请在同一瓦片内调整整张 UV 面".into());
            }
            if tangents && !preserves_basis(from, to) {
                return Err("为保持独立法线贴图方向，请只平移或等比缩放整岛".into());
            }
            for (i, range) in region.iter_mut().enumerate() {
                let [lo, hi] = span(to, i);
                range[0] = f64::min(range[0], lo);
                range[1] = f64::max(range[1], hi);
            }
        }
        // A single bit per texel. Reuse this mask across all channels.
        let mut occupied = vec![0; (side * side).div_ceil(64)];
        let mut work = 0.;
        for (_, to) in faces().filter(|(a, b)| a == b) {
            let bounds = [0, 1].map(|i| span(to, i));
            if blank && (0..2).all(|i| bounds[i][1] > origin[i] && bounds[i][0] < origin[i] + 1.) {
                return Err("目标瓦片有共用材质的 UV，请选择空白瓦片".into());
            }
            if bounds
                .iter()
                .zip(region)
                .any(|(b, r)| b[0] > r[1] || b[1] < r[0])
            {
                continue;
            }
            work += bounds
                .iter()
                .zip(origin)
                .map(|(b, n)| (b[1].min(n + 1.) - b[0].max(n)) * side as f64 + 1.)
                .product::<f64>();
            if work > (side * side * 64) as f64 {
                return Err("未选中的 UV 过于密集，无法安全转移瓦片贴图".into());
            }
            let face = [0, 1, 2].map(|i| [to[i][0] - origin[0], 1. - (to[i][1] - origin[1])]);
            visit_face(&face, side, |i, w| {
                if w.iter().all(|x| *x > 1e-8) {
                    occupied[i / 64] |= 1 << (i % 64);
                }
                Ok(())
            })?;
        }
        Ok(Self(occupied))
    }

    pub(super) fn check(&self, i: usize, w: [f64; 3], old: [u16; 2], new: [u16; 2]) -> Result<()> {
        if self.0[i / 64] & (1 << (i % 64)) != 0 {
            return Err("移动后会覆盖未移动面的独立贴图，请为 UV 岛留出空间".into());
        }
        if old[0] != EMPTY && old != new && w.iter().all(|x| *x > 1e-8) {
            return Err("移动的 UV 面有重叠，无法同时保留独立贴图".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tangent_maps_require_an_unchanged_basis() {
        let a = [[0., 0.], [1., 0.], [0., 1.]];
        assert!(preserves_basis(&a, &[[0.1, 0.3], [0.6, 0.3], [0.1, 0.8]]));
        for b in [
            [[0., 0.], [0., 1.], [1., 0.]],
            [[0., 0.], [1., 0.], [0., 0.5]],
            [[1., 1.], [0., 1.], [1., 0.]],
        ] {
            assert!(!preserves_basis(&a, &b));
        }
    }
    #[test]
    fn protect_unmoved_face_with_top_left_coordinates() {
        let left = [[0., 0.], [0.5, 0.], [0., 0.5]];
        let right = [[0.5, 0.], [1., 0.], [0.5, 0.5]];
        let mask = Guard::new(
            &[left, right].concat(),
            &[right, right].concat(),
            8,
            false,
            1001,
            1001,
            false,
        )
        .unwrap();
        let far = |p: [Point; 3]| p.map(|[u, v]| [u + 8., v - 99.]);
        let other = Guard::new(
            &[far(left), far(right)].concat(),
            &[far(right), far(right)].concat(),
            8,
            false,
            1999,
            1999,
            false,
        )
        .unwrap();
        assert_eq!(mask.0, other.0);
        assert!(Guard::new(&far(left), &right, 8, false, 1999, 1999, false).is_err());
        assert!(mask.check(4, [0.5, 0.2, 0.3], [EMPTY; 2], [0; 2]).is_err());
        assert!(mask.check(60, [0.5, 0.2, 0.3], [EMPTY; 2], [0; 2]).is_ok());
        assert!(mask.check(0, [0.5, 0.2, 0.3], [1; 2], [0; 2]).is_err());
    }
}
