//! Finite, front-facing ray projection for high-to-low normal baking.

use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 3];
type Triangle = [Point; 3];
type Shading = [[f32; 3]; 3];

fn difference(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: Point, b: Point) -> Point {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

struct Ray {
    origin: Point,
    direction: Point,
    inverse: Point,
    best: f64,
    detail: Option<Point>,
}

impl Ray {
    fn reaches(&self, [low, high]: [Point; 2]) -> bool {
        let (mut entry, mut exit) = (0.0_f64, self.best);
        for axis in 0..3 {
            let origin = self.origin[axis];
            if self.direction[axis] == 0.0 {
                if origin < low[axis] || origin > high[axis] {
                    return false;
                }
            } else {
                let a = (low[axis] - origin) * self.inverse[axis];
                let b = (high[axis] - origin) * self.inverse[axis];
                entry = entry.max(a.min(b));
                exit = exit.min(a.max(b));
            }
        }
        entry <= exit
    }

    fn sample(&mut self, [origin, e1, e2]: Triangle, [n0, n1, n2]: Shading) {
        let h = cross(self.direction, e2);
        let det = dot(h, e1);
        if det == 0.0 {
            return;
        }
        let reciprocal = det.recip();
        let delta = difference(self.origin, origin);
        let u = dot(delta, h) * reciprocal;
        let q = cross(delta, e1);
        let v = dot(q, self.direction) * reciprocal;
        let t = dot(q, e2) * reciprocal;
        if u >= -1e-8 && v >= -1e-8 && u + v <= 1.0 + 1e-8 && t >= 0.0 && t <= self.best {
            // The authored corner normal differences are calculated at source f32 precision.
            let normal = std::array::from_fn(|i| {
                f64::from(n0[i]) + u * f64::from(n1[i] - n0[i]) + v * f64::from(n2[i] - n0[i])
            });
            if dot(normal, self.direction) < 0.0 {
                self.best = t;
                self.detail = Some(normal);
            }
        }
    }
}

struct Surface<'a> {
    bounds: &'a [[Point; 2]],
    nodes: &'a [[usize; 3]],
    faces: &'a [usize],
    triangles: &'a [Triangle],
    shading: &'a [Shading],
}

impl Surface<'_> {
    fn project(&self, origin: Point, direction: Point, distance: f64) -> Option<Point> {
        let mut ray = Ray { origin, direction, inverse: direction.map(f64::recip), best: distance, detail: None };
        let mut index = 0;
        while let Some(&[escape, first, end]) = self.nodes.get(index) {
            if !ray.reaches(self.bounds[index]) {
                index = escape;
                continue;
            }
            // Interior nodes have an empty face span. The following node is
            // their first child in traversal order.
            for &face in &self.faces[first..end] {
                ray.sample(self.triangles[face], self.shading[face]);
            }
            index += 1;
        }
        ray.detail.map(|normal| {
            let length = dot(normal, normal).sqrt().max(1e-20);
            normal.map(|value| value / length)
        })
    }
}

/// Project a batch of rays without copying the geometry or the hierarchy.
/// # Safety
/// Inputs are initialized aligned arrays of their declared lengths. Bounds
/// and nodes have node_count entries, with forward escapes and valid spans
/// into faces. Each face references both triangle and shading arrays. Output
/// buffers are separate and have ray_count entries.
#[no_mangle]
pub unsafe extern "C" fn arachne_project_high_normals_v1(
    triangles: *const Triangle,
    shading: *const Shading,
    face_count: usize,
    bounds: *const [Point; 2],
    nodes: *const [usize; 3],
    node_count: usize,
    faces: *const usize,
    origins: *const Point,
    directions: *const Point,
    ray_count: usize,
    distance: f64,
    hit: *mut MaybeUninit<u8>,
    normal: *mut MaybeUninit<Point>,
) {
    let (surface, origins, directions, hit, normal) = unsafe {
        (
            Surface {
                bounds: from_raw_parts(bounds, node_count),
                nodes: from_raw_parts(nodes, node_count),
                faces: from_raw_parts(faces, face_count),
                triangles: from_raw_parts(triangles, face_count),
                shading: from_raw_parts(shading, face_count),
            },
            from_raw_parts(origins, ray_count),
            from_raw_parts(directions, ray_count),
            from_raw_parts_mut(hit, ray_count),
            from_raw_parts_mut(normal, ray_count),
        )
    };
    for ((&origin, &direction), (hit, normal)) in origins.iter().zip(directions).zip(hit.iter_mut().zip(normal)) {
        let projected = surface.project(origin, direction, distance);
        hit.write(u8::from(projected.is_some()));
        normal.write(projected.unwrap_or([0.0; 3]));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finite_rays_skip_backfaces_and_keep_equal_distance_order() {
        let triangle = |z| [[0., 0., z], [1., 0., 0.], [0., 1., 0.]];
        let bounds = [
            [[0., 0., 0.], [1., 1., 1.]],
            [[0., 0., 0.], [1., 1., 1.]],
            [[0., 0., 0.], [1., 1., 0.]],
        ];
        let surface = Surface {
            bounds: &bounds,
            nodes: &[[3, 0, 0], [2, 0, 2], [3, 2, 3]],
            faces: &[0, 1, 2],
            triangles: &[triangle(1.), triangle(0.), triangle(0.)],
            shading: &[[[0., 0., -1.]; 3], [[0., 0., 1.]; 3], [[0., 1., 1.]; 3]],
        };
        let direction = [0., 0., -1.];
        assert_eq!(surface.project([0.25, 0.25, 2.], direction, 1.), None);
        assert_eq!(surface.project([1.25, 0.25, 2.], direction, 2.), None);
        let n = 2.0_f64.sqrt().recip();
        assert_eq!(surface.project([0.25, 0.25, 2.], direction, 2.), Some([0., n, n]));
    }
}
