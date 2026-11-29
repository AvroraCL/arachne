//! Rasterize the original UV texel centers used by the registered surface.

use std::mem::MaybeUninit;
use std::ops::RangeInclusive;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 3];
type Triangle = [Point; 3];
type UvTriangle = [[f64; 2]; 3];

fn pixel_bounds(uv: UvTriangle, axis: usize, size: usize) -> Option<RangeInclusive<usize>> {
    let [a, b, c] = uv.map(|vertex| vertex[axis]);
    let scale = size as f64;
    let low = (a.min(b).min(c) * scale - 0.5).floor().max(0.0);
    let high = (a.max(b).max(c) * scale - 0.5).ceil().min((size - 1) as f64);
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
        let [a, b, c] = uv;
        let weight_a = [b[1] - c[1], c[0] - b[0]];
        let weight_b = [c[1] - a[1], a[0] - c[0]];
        let denominator = weight_a[0] * (a[0] - c[0]) + weight_a[1] * (a[1] - c[1]);
        if denominator.abs() < 1e-12 {
            return false;
        }
        let (Some(columns), Some(rows)) = (pixel_bounds(uv, 0, self.size), pixel_bounds(uv, 1, self.size)) else {
            return false;
        };
        let mut covered = false;
        for y in rows {
            let dy = (y as f64 + 0.5) / self.size as f64 - c[1];
            let a_dy = weight_a[1] * dy;
            let b_dy = weight_b[1] * dy;
            let row = y * self.size;
            for x in columns.clone() {
                let dx = (x as f64 + 0.5) / self.size as f64 - c[0];
                let wa = (weight_a[0] * dx + a_dy) / denominator;
                let wb = (weight_b[0] * dx + b_dy) / denominator;
                let wc = 1.0 - wa - wb;
                if !(wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6) {
                    continue;
                }
                covered = true;
                let index = row + x;
                if protected {
                    self.protected[index] = self.protected[index].max(1);
                }
                let position: Point = std::array::from_fn(|axis| {
                    wa * points[0][axis] + wb * points[1][axis] + wc * points[2][axis]
                });
                if self.owner[index] < 0 {
                    self.owner[index] = id;
                    self.xyz[index] = position.map(|component| component as f32);
                } else if self.collision[index] == 0 {
                    let [x, y, z] = std::array::from_fn(|axis| f64::from(self.xyz[index][axis]) - position[axis]);
                    if (x * x + y * y + z * z).sqrt() > 1e-4 {
                        self.collision[index] = 1;
                    }
                }
            }
        }
        covered
    }
}

pub(crate) struct Atlas {
    pub(crate) owner: Vec<i32>,
    pub(crate) xyz: Vec<[f32; 3]>,
    pub(crate) protected: Vec<u8>,
    pub(crate) collision: Vec<u8>,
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

#[repr(C)]
pub struct AtlasBuffers {
    size: usize,
    owner: *mut MaybeUninit<i32>,
    xyz: *mut MaybeUninit<[f32; 3]>,
    protected: *mut u8,
    collision: *mut u8,
}

/// Rasterize selected faces in input order. UV rows remain bottom-up.
/// Returns 0 without covered texels, 1 on success, or 2 for an invalid face.
/// # Safety
/// Points, UVs, and flags have face_count aligned entries. Selection holds
/// selected_count indices. The four disjoint atlas outputs have size * size
/// entries. Protected/collision are initialized (including any prior masks).
#[no_mangle]
pub unsafe extern "C" fn arachne_rasterize_registration_atlas_v1(
    points: *const Triangle,
    uv: *const UvTriangle,
    protected_faces: *const u8,
    face_count: usize,
    selection: *const i32,
    selected_count: usize,
    buffers: &AtlasBuffers,
) -> u8 {
    let length = buffers.size * buffers.size;
    let (points, uv, flags, selection, mut atlas) = unsafe {
        from_raw_parts_mut(buffers.owner, length).fill(MaybeUninit::new(-1));
        from_raw_parts_mut(buffers.xyz, length).fill(MaybeUninit::new([0.0; 3]));
        (
            from_raw_parts(points, face_count),
            from_raw_parts(uv, face_count),
            from_raw_parts(protected_faces, face_count),
            from_raw_parts(selection, selected_count),
            Raster {
                size: buffers.size,
                owner: from_raw_parts_mut(buffers.owner.cast(), length),
                xyz: from_raw_parts_mut(buffers.xyz.cast(), length),
                protected: from_raw_parts_mut(buffers.protected, length),
                collision: from_raw_parts_mut(buffers.collision, length),
            },
        )
    };
    atlas.draw(points, uv, flags, selection)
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
}
