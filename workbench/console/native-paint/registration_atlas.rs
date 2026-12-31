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
            let coords = uv[face];
            if crate::registration_surface::uv_in_range(coords) {
                covered |= self.triangle::<STEP>(id, triangle, coords, flags[face] != 0);
                continue;
            }
            // Translate the triangle as a whole. Wrapping its three vertices
            // independently would stretch every triangle crossing a seam.
            let mut span = [1usize; 2];
            let mut local = coords;
            for (axis, count) in span.iter_mut().enumerate() {
                let [a,b,c] = coords.map(|p| p[axis]);
                let low = a.min(b).min(c).floor();
                *count = ((a.max(b).max(c).ceil() - low) as usize).max(1);
                for p in &mut local { p[axis] -= low; }
            }
            // Prevent malformed input from requesting unbounded raster passes.
            if span[0].saturating_mul(span[1]) > 256 { return 3; }
            for y in 0..span[1] {
                for x in 0..span[0] {
                    let sample = local.map(|[u,v]| [u - x as f64, v - y as f64]);
                    covered |= self.triangle::<STEP>(id, triangle, sample, flags[face] != 0);
                }
            }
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
    // Each band traverses the face list once. Limit repeat work on dense
    // meshes, and keep small preview grids on the calling thread.
    let min_band = selection.len().saturating_mul(8).max(256 * 1024);
    let budget = side.saturating_mul(side) / min_band;
    let workers = if budget > 1 && !selection.is_empty() {
        crate::pixel_bands::worker_count(budget.min(crate::pixel_bands::bake_limit()))
    } else {
        1
    };
    draw_grid::<STEP>(points, uv, flags, selection, side, baseline, workers)
}

fn draw_grid<const STEP: usize>(
    points: &[Triangle],
    uv: &[UvTriangle],
    flags: &[u8],
    selection: &[i32],
    side: usize,
    baseline: Option<[Vec<u8>; 2]>,
    workers: usize,
) -> Result<Option<Atlas>, &'static str> {
    let mut atlas = Atlas::blank(side, baseline);
    if atlas.protected.len() != atlas.owner.len() || atlas.collision.len() != atlas.owner.len() {
        return Err("原 UV 保护区与烘焙分辨率不一致");
    }
    let status = if workers <= 1 {
        let mut raster = Raster {
            size: side,
            first_row: 0,
            owner: &mut atlas.owner,
            xyz: &mut atlas.xyz,
            protected: &mut atlas.protected,
            collision: &mut atlas.collision,
        };
        raster.draw::<STEP>(points, uv, flags, selection)
    } else {
        // Preserve face order for first ownership, protection and collisions.
        // Workers share no writable texels even when a UV triangle wraps.
        let stride = side.div_ceil(workers) * side;
        let mut bands: Vec<_> = atlas
            .owner
            .chunks_mut(stride)
            .zip(atlas.xyz.chunks_mut(stride))
            .zip(atlas.protected.chunks_mut(stride))
            .zip(atlas.collision.chunks_mut(stride))
            .enumerate()
            .map(|(i, (((owner, xyz), protected), collision))| {
                let raster = Raster {
                    size: side,
                    first_row: i * stride / side,
                    owner,
                    xyz,
                    protected,
                    collision,
                };
                (raster, 0)
            })
            .collect();
        crate::pixel_bands::for_each_task(&mut bands, workers, |_, (raster, result)| {
            *result = raster.draw::<STEP>(points, uv, flags, selection);
        });
        bands.iter().map(|(_, status)| *status).max().unwrap_or(0)
    };
    match status {
        0 => Ok(None),
        1 => Ok(Some(atlas)),
        3 => Err("单个三角面跨越超过 256 个 UV 周期，请先细分该面"),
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
    rasterize_bands(points, uv, flags, selection, side, None)
}

pub(crate) fn rasterize_bands(
    points: &[Triangle], uv: &[UvTriangle], flags: &[u8], selection: &[i32], side: usize,
    mut positions: Option<&mut dyn std::io::Write>,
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
        if positions.is_some() { xyz[..end-start].fill([0.; 3]); }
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
            3 => return Err("单个三角面跨越超过 256 个 UV 周期，请先细分该面"),
            _ => return Err("原 UV 缓存引用了无效的三角面"),
        }
        if let Some(file) = positions.as_deref_mut() {
            let rows = &xyz[..end-start];
            // Contiguous initialized arrays of three f32s, consumed locally in native endian.
            let bytes = unsafe { std::slice::from_raw_parts(rows.as_ptr().cast(), std::mem::size_of_val(rows)) };
            file.write_all(bytes).map_err(|_| "8K 表面换页写入失败，请检查临时磁盘空间")?;
        }
    }
    Ok(covered.then_some(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeat_crosses_seam_without_folding_geometry_or_losing_protection() {
        let points = [[[0.,0.,0.],[1.,0.,0.],[0.,1.,0.]]];
        let uv = [[[0.75,-1.],[1.25,-1.],[0.75,0.]]];
        let atlas = rasterize(&points,&uv,&[1],&[0],8,None).unwrap();
        assert_eq!(&atlas.owner[..8], &[0,0,-1,-1,-1,-1,0,0]);
        assert_eq!(atlas.protected[0],1);
        assert_eq!(atlas.xyz[0],[0.625,0.0625,0.]);
        let huge = [[[0.,0.],[1e12,0.],[0.,1.]]];
        assert!(rasterize(&points,&huge,&[0],&[0],8,None).is_err());
    }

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
            let mut pages=Vec::new();
            let paged=rasterize_bands(&points,&uv,&flags,&selected,side,Some(&mut pages)).unwrap().unwrap();
            assert_eq!(paged.owner,reference.owner);
            let decoded: Vec<_>=pages.chunks_exact(4).map(|v| f32::from_ne_bytes(v.try_into().unwrap())).collect();
            assert_eq!(decoded,reference.xyz.as_flattened());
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
    fn split_rows_keep_first_owner_wraps_and_baseline_flags() {
        let plane = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]];
        let points = [plane, plane.map(|[x, y, _]| [x, y, 0.1]), plane];
        let uv = [
            [[0.2, 0.95], [1.15, 0.07], [0.98, 0.39]],
            [[-0.12, -0.4], [0.9, 0.9], [0.04, 1.23]],
            [[0., 0.], [1., 0.], [1., 1.]],
        ];
        let side = 131;
        let mask = |step| {
            (0..side * side)
                .map(|i| (i % step == 0) as u8)
                .collect::<Vec<_>>()
        };
        let make = |n| {
            draw_grid::<4>(
                &points,
                &uv,
                &[1, 0, 0],
                &[2, 1, 0, 2],
                side,
                Some([mask(5), mask(13)]),
                n,
            )
            .unwrap()
            .unwrap()
        };
        let reference = make(1);
        for workers in [2, 3, 8] {
            let result = make(workers);
            assert_eq!(reference.owner, result.owner);
            assert_eq!(reference.protected, result.protected);
            assert_eq!(reference.collision, result.collision);
            assert_eq!(reference.xyz, result.xyz);
        }
        assert!(draw_grid::<1>(&points, &uv, &[0; 3], &[], side, None, 3)
            .unwrap()
            .is_none());
        assert!(draw_grid::<1>(&points, &uv, &[0; 3], &[0, -1], side, None, 3).is_err());
        let huge = [[[0., 0.], [1e6, 0.], [0., 1.]]];
        assert!(draw_grid::<1>(&points, &huge, &[0], &[0], side, None, 3).is_err());
        assert!(draw_grid::<1>(
            &points,
            &uv,
            &[0; 3],
            &[1],
            side,
            Some([vec![0], vec![0]]),
            3
        )
        .is_err());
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
