//! Rasterize the original UV texel centers used by the registered surface.

use std::ops::RangeInclusive;

type Point = [f64; 3];
type Triangle = [Point; 3];
type UvTriangle = [[f64; 2]; 3];

fn pixel_bounds(uv: UvTriangle, axis: usize, size: usize) -> Option<RangeInclusive<usize>> {
    let [a, b, c] = uv.map(|vertex| vertex[axis]);
    let (min, max) = (a.min(b).min(c), a.max(b).max(c));
    let center = |edge: f64| edge * size as f64 - 0.5;
    let low = center(min).floor().max(0.0);
    let high = center(max).ceil().min((size - 1) as f64);
    (low <= high).then_some(low as usize..=high as usize)
}

struct Raster<'a> {
    size: usize,
    first_row: usize,
    owner: &'a mut [i32],
    xyz: &'a mut [[f32; 3]],
    protected: &'a mut [u8],
    collision: &'a mut [u8],
}

impl Raster<'_> {
    fn draw<const STEP: usize>(&mut self, points: &[Triangle], uv: &[UvTriangle], flags: &[u8], selection: &[i32]) -> u8 {
        let mut covered = false;
        for &id in selection {
            let face = id as usize;
            let Some(&triangle) = points.get(face) else { return 2 };
            covered |= self.triangle::<STEP>(id, triangle, uv[face], flags[face] != 0);
        }
        u8::from(covered)
    }

    fn triangle<const STEP: usize>(&mut self, id: i32, points: Triangle, uv: UvTriangle, protected: bool) -> bool {
        let rows=self.first_row..self.first_row+self.owner.len()/self.size;
        triangle_samples::<STEP>(self.size, rows, points, uv, |index, position| {
            self.sample(index, id, position, protected);
        })
    }

    fn sample(&mut self, index: usize, id: i32, position: Point, protected: bool) {
        if protected {
            self.protected[index] = self.protected[index].max(1);
        }
        record_sample(&mut self.owner[index], &mut self.xyz[index], &mut self.collision[index], id, position);
    }
}

fn record_sample(owner: &mut i32, xyz: &mut [f32; 3], collision: &mut u8, id: i32, position: Point) {
    if *owner < 0 {
        *owner = id;
        *xyz = position.map(|component| component as f32);
    } else if *collision == 0 {
        let [x, y, z] = std::array::from_fn(|axis| f64::from(xyz[axis]) - position[axis]);
        if (x * x + y * y + z * z).sqrt() > 1e-4 {
            *collision = 1;
        }
    }
}

fn triangle_samples<const STEP: usize>(side: usize, band: std::ops::Range<usize>, points: Triangle, uv: UvTriangle, mut sample: impl FnMut(usize, Point)) -> bool {
    let size = side * STEP;
    let [a, b, c] = uv;
    let weight_a = [b[1] - c[1], c[0] - b[0]];
    let weight_b = [c[1] - a[1], a[0] - c[0]];
    let denominator = weight_a[0] * (a[0] - c[0]) + weight_a[1] * (a[1] - c[1]);
    if denominator.abs() < 1e-12 {
        return false;
    }
    let (Some(columns), Some(rows)) = (pixel_bounds(uv, 0, size), pixel_bounds(uv, 1, size)) else {
        return false;
    };
    // Restrict iteration, not the UV transform. A fresh low-resolution
    // raster would land half a 4K pixel off at every preview sample.
    let coarse = |range: RangeInclusive<usize>| {
        let first = |x: usize| x.saturating_sub(STEP / 2).div_ceil(STEP);
        first(*range.start())..first(*range.end() + 1)
    };
    let center = |i: usize| ((i * STEP + STEP / 2) as f64 + 0.5) / size as f64;
    let columns = coarse(columns);
    let mut covered = false;
    let rows = coarse(rows);
    for y in rows.start.max(band.start)..rows.end.min(band.end) {
        let dy = center(y) - c[1];
        let a_dy = weight_a[1] * dy;
        let b_dy = weight_b[1] * dy;
        let row = (y - band.start) * side;
        for x in columns.clone() {
            let dx = center(x) - c[0];
            let wa = (weight_a[0] * dx + a_dy) / denominator;
            let wb = (weight_b[0] * dx + b_dy) / denominator;
            let wc = 1.0 - wa - wb;
            if !(wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6) {
                continue;
            }
            covered = true;
            let position = std::array::from_fn(|axis| {
                wa * points[0][axis] + wb * points[1][axis] + wc * points[2][axis]
            });
            sample(row + x, position);
        }
    }
    covered
}

pub(crate) struct Atlas {
    pub(crate) owner: Vec<i32>,
    pub(crate) xyz: Vec<[f32; 3]>,
    pub(crate) protected: Vec<u8>,
    pub(crate) collision: Vec<u8>,
}

impl Atlas {
    pub(crate) fn blank(side: usize, baseline: Option<[Vec<u8>; 2]>) -> Self {
        let length = side * side;
        let [protected, collision] = baseline.unwrap_or_else(|| [vec![0; length], vec![0; length]]);
        Self { owner: vec![-1; length], xyz: vec![[0.; 3]; length], protected, collision }
    }
}

pub(crate) fn rasterize(
    points: &[Triangle], uv: &[UvTriangle], flags: &[u8], selection: &[i32], side: usize,
    baseline: Option<[Vec<u8>; 2]>,
) -> Result<Atlas, &'static str> {
    rasterize_grid::<1>(points, uv, flags, selection, side, baseline)?
        .ok_or("目标材质没有可烘焙的 UV 像素")
}

pub(crate) fn rasterize_grid<const STEP: usize>(
    points: &[Triangle], uv: &[UvTriangle], flags: &[u8], selection: &[i32], side: usize,
    baseline: Option<[Vec<u8>; 2]>,
) -> Result<Option<Atlas>, &'static str> {
    let mut atlas = Atlas::blank(side, baseline);
    let mut raster = Raster { size: side, first_row: 0, owner: &mut atlas.owner, xyz: &mut atlas.xyz,
        protected: &mut atlas.protected, collision: &mut atlas.collision };
    match raster.draw::<STEP>(points, uv, flags, selection) {
        0 => Ok(None),
        1 => Ok(Some(atlas)),
        _ => Err("原 UV 缓存引用了无效的三角面"),
    }
}

/// Only ownership and flags survive a UV-only preview. Keep positions for
/// overlap tests in a bounded row band instead of a second 192 MiB 4K plane.
pub(crate) struct Coverage {
    pub(crate) owner: Vec<i32>,
    pub(crate) protected: Vec<u8>,
    pub(crate) collision: Vec<u8>,
}

impl From<Atlas> for Coverage {
    fn from(atlas: Atlas) -> Self {
        Self { owner: atlas.owner, protected: atlas.protected, collision: atlas.collision }
    }
}

pub(crate) fn rasterize_coverage(
    points: &[Triangle], uv: &[UvTriangle], flags: &[u8], selection: &[i32], side: usize,
) -> Result<Option<Coverage>, &'static str> {
    let count = side * side;
    let mut out = Coverage {
        owner: vec![-1; count], protected: vec![0; count], collision: vec![0; count],
    };
    let band = side * side.min(128);
    let mut xyz = vec![[0.; 3]; band];
    let mut covered = false;
    for start in (0..count).step_by(band) {
        let end = count.min(start + band);
        // record_sample writes a position on first ownership. No other band
        // shares the owner plane, so stale positions cannot be read.
        let mut raster = Raster {
            size: side, first_row: start / side,
            owner: &mut out.owner[start..end], xyz: &mut xyz[..end-start],
            protected: &mut out.protected[start..end], collision: &mut out.collision[start..end],
        };
        match raster.draw::<1>(points, uv, flags, selection) {
            0 => (),
            1 => covered = true,
            _ => return Err("原 UV 缓存引用了无效的三角面"),
        }
    }
    Ok(covered.then_some(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sparse_grid_matches_full_centers_with_clipping_overlaps_and_small_faces() {
        let flat = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]];
        let points = [flat, flat.map(|[x, y, _]| [x, y, 0.02]), flat, flat];
        let uv = [
            [[-0.03, 0.0], [1.0, 0.0], [0.0, 1.0]],
            [[0.15, 0.05], [1.2, 0.25], [0.25, 0.87]],
            [[0., 0.], [0.02, 0.], [0., 0.02]],
            [[0.01, 0.05], [0.08, 1.0], [0.74, 0.13]],
        ];
        let flags = [0, 1, 1, 0];
        let selected = [0, 1, 2, 3];
        let full = rasterize(&points, &uv, &flags, &selected, 256, None).unwrap();
        for side in [64, 256, 305] {
            let reference = rasterize(&points, &uv, &flags, &selected, side, None).unwrap();
            let bands = rasterize_coverage(&points, &uv, &flags, &selected, side).unwrap().unwrap();
            assert_eq!(bands.owner, reference.owner);
            assert_eq!(bands.collision, reference.collision);
            assert_eq!(bands.protected, reference.protected);
        }
        for (step, sample) in [
            (8, rasterize_grid::<8>(&points, &uv, &flags, &selected, 32, None)),
            (16, rasterize_grid::<16>(&points, &uv, &flags, &selected, 16, None)),
        ] {
            let sample = sample.unwrap().unwrap();
            let side = 256 / step;
            for i in 0..side*side {
                let j = (i / side * step + step / 2) * 256 + i % side * step + step / 2;
                assert_eq!(sample.owner[i], full.owner[j]);
                assert_eq!(sample.xyz[i], full.xyz[j]);
                assert_eq!(sample.protected[i], full.protected[j]);
                assert_eq!(sample.collision[i], full.collision[j]);
            }
        }
        assert!(rasterize_grid::<16>(&points,&uv,&flags,&[2],16,None).unwrap().is_none());
        assert!(rasterize_grid::<8>(&points,&uv,&flags,&[10],32,None).is_err());
    }

    #[test]
    fn first_face_keeps_ownership_and_every_overlap_contributes_protection() {
        let mut owner = [-1; 16];
        let mut xyz = [[0.0; 3]; 16];
        let mut protected = [0; 16];
        let mut collision = [0; 16];
        protected[15] = 1;
        collision[15] = 1;
        let mut atlas = Raster { size: 4, first_row: 0, owner: &mut owner, xyz: &mut xyz, protected: &mut protected, collision: &mut collision };
        let uv = [[0., 0.], [1., 0.], [0., 1.]];
        let points = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]];
        assert!(atlas.triangle::<1>(3, points, uv, false));
        assert!(atlas.triangle::<1>(1, points, uv, true));
        assert_eq!(atlas.owner[0], 3);
        assert_eq!(atlas.xyz[0], [0.125, 0.125, 0.0]);
        assert_eq!(atlas.protected[0], 1);
        assert_eq!(atlas.collision[0], 0);
        assert!(atlas.triangle::<1>(2, points.map(|[x, y, _]| [x, y, 0.1]), uv, false));
        assert_eq!(atlas.owner[0], 3);
        assert_eq!(atlas.xyz[0][2], 0.0);
        assert_eq!(atlas.collision[0], 1);
        assert_eq!(atlas.owner[15], -1);
        assert_eq!((atlas.protected[15], atlas.collision[15]), (1, 1));
    }
}
