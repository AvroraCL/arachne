//! Orthographic guide images and depth buffers for registered models.

use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 3];
type Triangle = [Point; 3];

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn difference(a: Point, b: Point) -> Point {
    std::array::from_fn(|i| a[i] - b[i])
}

#[repr(C)]
pub struct GuideCamera {
    pub(crate) center: Point,
    pub(crate) right: Point,
    pub(crate) up: Point,
    pub(crate) direction: Point,
    pub(crate) location: Point,
    pub(crate) span: f64,
    pub(crate) power: f64,
    pub(crate) cutoff: f64,
    pub(crate) flip_u: bool,
    pub(crate) flip_v: bool,
}

impl GuideCamera {
    fn project(&self, point: Point, scale: f64) -> Point {
        let delta = difference(point, self.center);
        let u = dot(delta, self.right) / self.span + 0.5;
        let v = dot(delta, self.up) / self.span + 0.5;
        let u = if self.flip_u { 1.0 - u } else { u };
        let v = if self.flip_v { 1.0 - v } else { v };
        [u * scale, (1.0 - v) * scale, dot(delta, self.direction)]
    }

    fn facing(&self, mut normal: Point, flat: Point) -> u8 {
        let length = dot(normal, normal).sqrt();
        let length = if length < 1e-10 {
            normal = flat;
            dot(flat, flat).sqrt()
        } else { length };
        let unit = normal.map(|value| value / length.max(1e-10));
        let linear = dot(unit, self.direction).abs().powf(self.power).clamp(0.0, 1.0);
        let display = if linear <= 0.0031308 {
            12.92 * linear
        } else {
            1.055 * linear.powf(1.0 / 2.4) - 0.055
        };
        (display as f32 * 255.0).round_ties_even() as u8
    }
}

struct GuideRaster<'a> {
    side: usize,
    camera: &'a GuideCamera,
    owner: &'a mut [i32],
    depth: &'a mut [f64],
    facing: &'a mut [u8],
}

impl GuideRaster<'_> {
    fn triangle(&mut self, id: i32, [a, b, c]: Triangle, shading: Triangle, flat: Point) {
        let weight_a = [b[1] - c[1], c[0] - b[0]];
        let weight_b = [c[1] - a[1], a[0] - c[0]];
        let denominator = weight_a[0] * (a[0] - c[0]) + weight_a[1] * (a[1] - c[1]);
        if denominator.abs() < 1e-12 {
            return;
        }
        let low = |i: usize| a[i].min(b[i]).min(c[i]).floor().max(0.0) as usize;
        let high = |i: usize| a[i].max(b[i]).max(c[i]).ceil().min((self.side - 1) as f64) as isize;
        let (left, top, right, bottom) = (low(0), low(1), high(0), high(1));
        if right < 0 || bottom < 0 || left > right as usize || top > bottom as usize {
            return;
        }
        for y in top..=bottom as usize {
            let dy = y as f64 - c[1];
            let a_dy = weight_a[1] * dy;
            let b_dy = weight_b[1] * dy;
            let row = y * self.side;
            for x in left..=right as usize {
                let dx = x as f64 - c[0];
                let wa = (weight_a[0] * dx + a_dy) / denominator;
                let wb = (weight_b[0] * dx + b_dy) / denominator;
                let wc = 1.0 - wa - wb;
                if !(wa >= -1e-7 && wb >= -1e-7 && wc >= -1e-7) {
                    continue;
                }
                let index = row + x;
                let z = wa * a[2] + wb * b[2] + wc * c[2];
                if z > self.depth[index] + 1e-9 {
                    let normal = std::array::from_fn(|axis| {
                        wa * shading[0][axis] + wb * shading[1][axis] + wc * shading[2][axis]
                    });
                    self.owner[index] = id;
                    self.depth[index] = z;
                    self.facing[index] = self.camera.facing(normal, flat);
                }
            }
        }
    }
}

#[repr(C)]
pub struct GuideBuffers {
    side: usize,
    images: *mut u8,
    owner: *mut i32,
    depth: *mut MaybeUninit<f32>,
}

/// Rasterize five gray guide images followed by owner and depth tables.
/// # Safety
/// Inputs hold face_count aligned entries. Output arrays are disjoint.
/// Owner and depth have side * side entries and images has 5 times as
/// many. Owner and images are initialized before the call.
#[no_mangle]
pub unsafe extern "C" fn arachne_rasterize_registration_guides_v1(
    points: *const Triangle,
    shading: *const Triangle,
    normals: *const Point,
    protected: *const u8,
    valid_uv: *const u8,
    face_count: usize,
    camera: &GuideCamera,
    buffers: &GuideBuffers,
) -> bool {
    let len = buffers.side * buffers.side;
    let (points, shading, normals, protected, valid_uv, images, owner, depth) = unsafe {
        (
            from_raw_parts(points, face_count),
            from_raw_parts(shading, face_count),
            from_raw_parts(normals, face_count),
            from_raw_parts(protected, face_count),
            from_raw_parts(valid_uv, face_count),
            from_raw_parts_mut(buffers.images, 5 * len),
            from_raw_parts_mut(buffers.owner, len),
            from_raw_parts_mut(buffers.depth, len),
        )
    };
    draw(points, shading, normals, protected, valid_uv, camera, buffers.side, images, owner,
        |index, value| { depth[index].write(value); }).is_some()
}

fn draw(
    points: &[Triangle], shading: &[Triangle], normals: &[Point], protected: &[u8], valid_uv: &[u8],
    camera: &GuideCamera, side: usize, images: &mut [u8], owner: &mut [i32],
    mut write_depth: impl FnMut(usize, f32),
) -> Option<usize> {
    let len = side * side;
    let (silhouette, rest) = images.split_at_mut(len);
    let (facing, rest) = rest.split_at_mut(len);
    let (protection, rest) = rest.split_at_mut(len);
    let (receiver, layout) = rest.split_at_mut(len);
    let mut depths = vec![f64::NEG_INFINITY; len];
    let mut raster = GuideRaster { side, camera, owner, depth: &mut depths, facing };
    let limit = dot(difference(camera.location, camera.center), camera.direction) - 1e-7;
    let scale = (side - 1) as f64;
    let mut crossing = 0;
    for (face, &triangle) in points.iter().enumerate() {
        let projected = triangle.map(|point| camera.project(point, scale));
        if projected.iter().any(|point| point[2] >= limit) {
            return None;
        }
        if projected.iter().any(|&[u, v, _]| u < 0.0 || v < 0.0 || u > scale || v > scale) {
            crossing += 1;
        }
        raster.triangle(face as i32, projected, shading[face], normals[face]);
    }
    for (index, (&face, &z)) in owner.iter().zip(&depths).enumerate() {
        if face < 0 {
            write_depth(index, f32::NAN);
            continue;
        }
        write_depth(index, z as f32);
        let face = face as usize;
        silhouette[index] = 255;
        if protected[face] != 0 {
            protection[index] = 255;
        } else if valid_uv[face] != 0 {
            let cosine = dot(normals[face], camera.direction);
            if cosine > 1e-6 && cosine >= camera.cutoff {
                receiver[index] = 255;
                layout[index] = facing[index];
            }
        }
    }
    Some(crossing)
}

pub(crate) struct Guides {
    pub(crate) images: Vec<u8>,
    pub(crate) owner: Vec<i32>,
    pub(crate) depth: Vec<f32>,
    pub(crate) crossing: usize,
}

pub(crate) fn rasterize(
    points: &[Triangle], shading: &[Triangle], normals: &[Point], protected: &[u8],
    valid_uv: &[u8], camera: &GuideCamera, side: usize,
) -> Result<Guides, &'static str> {
    let length = side * side;
    let mut result = Guides { images: vec![0; 5 * length], owner: vec![-1; length], depth: vec![0.; length], crossing: 0 };
    result.crossing = draw(points, shading, normals, protected, valid_uv, camera, side, &mut result.images,
        &mut result.owner, |index, value| result.depth[index] = value)
        .ok_or("投影相机位于模型内部或背面，请将相机移到模型前方")?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_depth_keeps_first_owner_and_flat_normal_controls_receiver() {
        let triangles = [[[-0.5, -0.5, 0.0], [0.5, -0.5, 0.0], [-0.5, 0.5, 0.0]]; 2];
        let shading = [[[0.0, 0.0, -1.0]; 3]; 2];
        let normals = [[0.0, 0.0, 1.0], [0.0, 0.0, 1.0]];
        let mut camera = GuideCamera {
            center: [0.0; 3], right: [1.0, 0.0, 0.0], up: [0.0, 1.0, 0.0],
            direction: [0.0, 0.0, 1.0], location: [0.0, 0.0, 2.0], span: 1.0,
            power: 3.0, cutoff: 0.2, flip_u: false, flip_v: false,
        };
        let mut images = [[0_u8; 9]; 5];
        let mut owner = [-1; 9];
        let mut depth = [MaybeUninit::uninit(); 9];
        let buffers = GuideBuffers { side: 3, images: images.as_mut_ptr().cast(), owner: owner.as_mut_ptr(),
                                     depth: depth.as_mut_ptr() };
        let bake = |camera: &GuideCamera| unsafe {
            arachne_rasterize_registration_guides_v1(triangles.as_ptr(), shading.as_ptr(), normals.as_ptr(),
                [0, 1].as_ptr(), [1, 1].as_ptr(), triangles.len(), camera, &buffers)
        };
        assert!(bake(&camera));
        assert_eq!((owner[0], owner[2]), (0, -1));
        assert_eq!(images.map(|plane| plane[0]), [255, 255, 0, 255, 255]);
        assert_eq!(unsafe { depth[0].assume_init() }, 0.0);
        assert!(unsafe { depth[2].assume_init() }.is_nan());
        camera.location[2] = 0.0;
        assert!(!bake(&camera));
        camera.location[2] = 2.0;
        camera.span = 0.8;
        camera.flip_u = true;
        let clipped = rasterize(&triangles, &shading, &normals, &[0, 1], &[1, 1], &camera, 3).unwrap();
        assert_eq!(clipped.crossing, 2);
        assert_eq!(clipped.owner[4], 0);
    }
}
