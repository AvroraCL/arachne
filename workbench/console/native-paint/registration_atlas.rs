//! Rasterize the original UV texel centers used by the registered surface.

use std::ops::RangeInclusive;

type Point = [f64; 3];
type Triangle = [Point; 3];
type UvTriangle = [[f64; 2]; 3];

fn pixel_bounds(uv: UvTriangle, axis: usize, size: usize, legacy: bool) -> Option<RangeInclusive<usize>> {
    let [a, b, c] = uv.map(|vertex| vertex[axis]);
    let (min, max) = (a.min(b).min(c), a.max(b).max(c));
    let center = |edge: f64| if legacy {
        f64::from(edge as f32 * size as f32 - 0.5)
    } else {
        edge * size as f64 - 0.5
    };
    let low = center(min).floor().max(0.0);
    let high = center(max).ceil().min((size - 1) as f64);
    (low <= high).then_some(low as usize..=high as usize)
}

struct Raster<'a> {
    size: usize,
    owner: &'a mut [i32],
    xyz: &'a mut [[f32; 3]],
    protected: &'a mut [u8],
    collision: &'a mut [u8],
}

impl Raster<'_> {
    fn draw(&mut self, points: &[Triangle], uv: &[UvTriangle], flags: &[u8], selection: &[i32]) -> u8 {
        let mut covered = false;
        for &id in selection {
            let face = id as usize;
            let Some(&triangle) = points.get(face) else { return 2 };
            covered |= self.triangle(id, triangle, uv[face], flags[face] != 0);
        }
        u8::from(covered)
    }

    fn triangle(&mut self, id: i32, points: Triangle, uv: UvTriangle, protected: bool) -> bool {
        triangle_samples(self.size, points, uv, false, |index, position| {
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

fn triangle_samples(size: usize, points: Triangle, uv: UvTriangle, legacy: bool, mut sample: impl FnMut(usize, Point)) -> bool {
    let [a, b, c] = uv;
    let (weight_a, weight_b, denominator) = if legacy {
        // The Blender cache computed edge coefficients in NumPy float32, then
        // promoted them when evaluating the float64 texel centers.
        let [a, b, c] = uv.map(|point| point.map(|value| value as f32));
        let wa = [b[1] - c[1], c[0] - b[0]];
        let wb = [c[1] - a[1], a[0] - c[0]];
        let den = wa[0] * (a[0] - c[0]) + wa[1] * (a[1] - c[1]);
        (wa.map(f64::from), wb.map(f64::from), f64::from(den))
    } else {
        let wa = [b[1] - c[1], c[0] - b[0]];
        let wb = [c[1] - a[1], a[0] - c[0]];
        (wa, wb, wa[0] * (a[0] - c[0]) + wa[1] * (a[1] - c[1]))
    };
    let epsilon = if legacy { f64::from(1e-12_f32) } else { 1e-12 };
    if denominator.abs() < epsilon {
        return false;
    }
    let (Some(columns), Some(rows)) = (pixel_bounds(uv, 0, size, legacy), pixel_bounds(uv, 1, size, legacy)) else {
        return false;
    };
    let mut covered = false;
    for y in rows {
        let dy = (y as f64 + 0.5) / size as f64 - c[1];
        let a_dy = weight_a[1] * dy;
        let b_dy = weight_b[1] * dy;
        let row = y * size;
        for x in columns.clone() {
            let dx = (x as f64 + 0.5) / size as f64 - c[0];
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

pub(crate) struct LegacyFace {
    pub(crate) id: i32,
    pub(crate) points: [[f32; 3]; 3],
    pub(crate) uv: [[f32; 2]; 3],
    pub(crate) protected: bool,
    pub(crate) visible: Option<bool>,
}

pub(crate) struct VisibleFlags {
    pub(crate) conflict: Vec<u8>,
    pub(crate) uncertain: Vec<u8>,
}

pub(crate) fn rasterize_legacy(
    faces: impl Iterator<Item = LegacyFace>, size: usize, recover: bool,
) -> (Atlas, Option<VisibleFlags>) {
    let length = size * size;
    let mut atlas = Atlas {
        owner: vec![-1; length], xyz: vec![[0.; 3]; length],
        protected: vec![0; length], collision: vec![0; length],
    };
    let mut visible = recover.then(|| (
        vec![-1; length], vec![[0.; 3]; length],
        VisibleFlags { conflict: vec![0; length], uncertain: vec![0; length] },
    ));
    let mut raster = Raster { size, owner: &mut atlas.owner, xyz: &mut atlas.xyz,
        protected: &mut atlas.protected, collision: &mut atlas.collision };
    for face in faces {
        let points = face.points.map(|p| p.map(f64::from));
        let uv = face.uv.map(|p| p.map(f64::from));
        triangle_samples(size, points, uv, true, |index, position| {
            raster.sample(index, face.id, position, face.protected);
            if let (Some((owner, xyz, flags)), Some(uncertain)) = (&mut visible, face.visible) {
                record_sample(&mut owner[index], &mut xyz[index], &mut flags.conflict[index], face.id, position);
                flags.uncertain[index] |= u8::from(uncertain);
            }
        });
    }
    let flags = visible.map(|(owner, xyz, flags)| {
        for (index, id) in owner.into_iter().enumerate() {
            if id >= 0 && atlas.collision[index] != 0 {
                atlas.owner[index] = id;
                atlas.xyz[index] = xyz[index];
            }
        }
        flags
    });
    (atlas, flags)
}

pub(crate) fn rasterize(
    points: &[Triangle], uv: &[UvTriangle], flags: &[u8], selection: &[i32], side: usize,
    baseline: Option<[Vec<u8>; 2]>,
) -> Result<Atlas, &'static str> {
    let length = side * side;
    let [protected, collision] = baseline.unwrap_or_else(|| [vec![0; length], vec![0; length]]);
    let mut atlas = Atlas { owner: vec![-1; length], xyz: vec![[0.; 3]; length], protected, collision };
    let mut raster = Raster { size: side, owner: &mut atlas.owner, xyz: &mut atlas.xyz,
        protected: &mut atlas.protected, collision: &mut atlas.collision };
    match raster.draw(points, uv, flags, selection) {
        0 => Err("目标材质没有可烘焙的 UV 像素"),
        1 => Ok(atlas),
        _ => Err("原 UV 缓存引用了无效的三角面"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_face_keeps_ownership_and_every_overlap_contributes_protection() {
        let mut owner = [-1; 16];
        let mut xyz = [[0.0; 3]; 16];
        let mut protected = [0; 16];
        let mut collision = [0; 16];
        protected[15] = 1;
        collision[15] = 1;
        let mut atlas = Raster { size: 4, owner: &mut owner, xyz: &mut xyz, protected: &mut protected, collision: &mut collision };
        let uv = [[0., 0.], [1., 0.], [0., 1.]];
        let points = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]];
        assert!(atlas.triangle(3, points, uv, false));
        assert!(atlas.triangle(1, points, uv, true));
        assert_eq!(atlas.owner[0], 3);
        assert_eq!(atlas.xyz[0], [0.125, 0.125, 0.0]);
        assert_eq!(atlas.protected[0], 1);
        assert_eq!(atlas.collision[0], 0);
        assert!(atlas.triangle(2, points.map(|[x, y, _]| [x, y, 0.1]), uv, false));
        assert_eq!(atlas.owner[0], 3);
        assert_eq!(atlas.xyz[0][2], 0.0);
        assert_eq!(atlas.collision[0], 1);
        assert_eq!(atlas.owner[15], -1);
        assert_eq!((atlas.protected[15], atlas.collision[15]), (1, 1));
    }

    #[test]
    fn legacy_visibility_recovers_first_visible_owner_and_retains_overlap_diagnostics() {
        let faces = || [
            (9, 0.0, true, None),
            (3, 0.1, false, Some(true)),
            (18, 0.2, false, Some(false)),
        ].into_iter().map(|(id, z, protected, visible)| LegacyFace {
            id, protected, visible,
            points: [[0., 0., z], [1., 0., z], [0., 1., z]],
            uv: [[0., 0.], [1., 0.], [0., 1.]],
        });
        let (strict, _) = rasterize_legacy(faces(), 4, false);
        let (recovered, flags) = rasterize_legacy(faces(), 4, true);
        let flags = flags.unwrap();
        assert_eq!((strict.owner[0], recovered.owner[0]), (9, 3));
        assert_eq!(recovered.xyz[0], [0.125, 0.125, 0.1]);
        assert_eq!(recovered.collision, strict.collision);
        assert_eq!(recovered.protected, strict.protected);
        assert_eq!((flags.conflict[0], flags.uncertain[0]), (1, 1));
        assert_eq!((recovered.owner[15], flags.conflict[15], flags.uncertain[15]), (-1, 0, 0));
    }
}
