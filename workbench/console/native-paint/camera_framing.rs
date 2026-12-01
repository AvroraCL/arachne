//! Fit evaluated Blender bounds without depending on scene or camera objects.

use crate::{
    blender_model::{transform_point, Matrix},
    mesh_vectors::blender_dot,
};

type Point = [f32; 3];
type Bounds = [[f64; 2]; 3];

fn bounds(mut points: impl Iterator<Item = Point>) -> Option<Bounds> {
    let first = points.next()?;
    if first.iter().any(|value| !value.is_finite()) {
        return None;
    }
    let mut result = first.map(|value| [f64::from(value); 2]);
    for point in points {
        for (&value, [low, high]) in point.iter().zip(&mut result) {
            let value = f64::from(value);
            if !value.is_finite() {
                return None;
            }
            if value < *low {
                *low = value;
            }
            if value > *high {
                *high = value;
            }
        }
    }
    Some(result)
}

struct CameraFit {
    ortho_scale: f64,
    distance: f64,
    clip_start: f64,
    farthest: f64,
}

fn fit(
    points: &[Point],
    frame: &[Point; 4],
    ortho: bool,
    size: f64,
    source_distance: f64,
) -> Option<CameraFit> {
    const MARGIN: f64 = 1.08;
    let limits = bounds(points.iter().copied())?;
    let mut extent = [0.0_f64; 2];
    for &[x, y, z] in frame {
        let depth = if ortho { 1.0 } else { f64::from(z) };
        for (maximum, coordinate) in extent.iter_mut().zip([x, y]) {
            let half = (f64::from(coordinate) / depth).abs();
            if !half.is_finite() {
                return None;
            }
            *maximum = maximum.max(half);
        }
    }
    let [half_width, half_height] = extent;
    if half_width <= 0.0 || half_height <= 0.0 {
        return None;
    }

    let (ortho_scale, distance) = if ortho {
        let scale = points.iter().fold(0.0_f64, |scale, &[x, y, _]| {
            scale.max((f64::from(x).abs() / half_width).max(f64::from(y).abs() / half_height))
        });
        ((MARGIN * scale).max(1e-6), source_distance.max(size * 2.0))
    } else {
        let extent = limits
            .into_iter()
            .map(|[low, high]| high - low)
            .fold(0.0, f64::max);
        let padding = (extent * 0.01).max(1e-5);
        let distance = points
            .iter()
            .fold(f64::NEG_INFINITY, |distance, &[x, y, z]| {
                let [x, y, z] = [x, y, z].map(f64::from);
                distance
                    .max(z + MARGIN * x.abs() / half_width)
                    .max(z + MARGIN * y.abs() / half_height)
                    .max(z + padding)
            });
        (0.0, distance)
    };
    let [min_z, max_z] = limits[2];
    Some(CameraFit {
        ortho_scale,
        distance,
        clip_start: ((distance - max_z) * 0.1).min(size * 0.01).max(1e-6),
        farthest: distance - min_z,
    })
}

pub(crate) struct ModelExtent {
    pub(crate) center: Point,
    pub(crate) diagonal: f64,
}

pub(crate) fn model_extent(points: &[[f32; 3]]) -> Option<ModelExtent> {
    let limits = bounds(points.iter().copied())?;
    let span = limits.map(|[low, high]| high as f32 - low as f32);
    Some(ModelExtent {
        center: limits.map(|[low, high]| (low as f32 + high as f32) * 0.5),
        diagonal: blender_dot(span, span).sqrt(),
    })
}

pub(crate) struct FrameBounds {
    pub(crate) bounds: Bounds,
    pub(crate) inside: bool,
}

fn project_frame([x, y, z]: Point, frame: &[Point; 4], ortho: bool) -> Point {
    let depth = -z;
    if !ortho && depth == 0.0 {
        return [0.5, 0.5, 0.0];
    }
    let project = |corner: usize, axis: usize| {
        let position = frame[corner];
        if ortho {
            position[axis]
        } else {
            // Blender converts the divisor to f32 before the vector op.
            let divisor = (f64::from(position[2]) / f64::from(depth)) as f32;
            -(position[axis] * divisor.recip())
        }
    };
    let normalize = |value: f32, low: f32, high: f32| {
        let [value, low, high] = [value, low, high].map(f64::from);
        ((value - low) / (high - low)) as f32
    };
    let x = normalize(x, project(2, 0), project(1, 0));
    let y = normalize(y, project(1, 1), project(0, 1));
    [x, y, depth]
}

pub(crate) fn frame_bounds(
    points: &[Point],
    inverse: &Matrix,
    frame: &[Point; 4],
    ortho: bool,
    clip_start: f64,
    clip_end: f64,
) -> Option<FrameBounds> {
    let projected = points
        .iter()
        .map(|&point| project_frame(transform_point(inverse, point), frame, ortho));
    let result = bounds(projected)?;
    let [x, y, [nearest, farthest]] = result;
    let inside = [x, y]
        .into_iter()
        .all(|[low, high]| low >= -1e-5 && low <= high && high <= 1.0 + 1e-5)
        && clip_start < nearest
        && nearest <= farthest
        && farthest < clip_end;
    Some(FrameBounds {
        bounds: result,
        inside,
    })
}

type Quaternion = [f32; 4];

fn quaternion_product([aw, ax, ay, az]: Quaternion, [bw, bx, by, bz]: Quaternion) -> Quaternion {
    [
        aw * bw - ax * bx - ay * by - az * bz,
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by + ay * bw + az * bx - ax * bz,
        aw * bz + az * bw + ax * by - ay * bx,
    ]
}

pub(crate) fn aim_negative_z([x, y, z]: Point) -> Quaternion {
    let length = (x * x + y * y + z * z).sqrt();
    if length == 0.0 {
        return [1., 0., 0., 0.];
    }
    // Match Blender's vec_to_quat (blenlib/intern/math_rotation_c.cc):
    // aim local -Z toward the target, then roll about that axis for local Y-up.
    let axis = [if x.abs() + y.abs() < 1e-4 { 1.0 } else { -y }, x];
    let axis_length = (axis[0] * axis[0] + axis[1] * axis[1]).sqrt();
    let (sin, cos) = ((z / length).clamp(-1., 1.).acos() * 0.5).sin_cos();
    let axis_scale = 1.0 / axis_length;
    let aim = [
        cos,
        (axis[0] * axis_scale) * sin,
        (axis[1] * axis_scale) * sin,
        0.0,
    ];
    let [w, rx, ry, rz] = aim.map(|value| f64::from(value) * std::f64::consts::SQRT_2);
    let back_x = (w * ry + rx * rz) as f32;
    let back_y = (-w * rx + ry * rz) as f32;
    let roll = -0.5 * (-back_x).atan2(-back_y);
    let (sin, cos) = roll.sin_cos();
    let roll_scale = sin / length;
    quaternion_product([cos, x * roll_scale, y * roll_scale, z * roll_scale], aim)
}

fn rotate([w, a, b, c]: Quaternion, [x, y, z]: Point) -> Point {
    // The two Hamilton products follow mathutils' float32 convention.
    let real = -a * x - b * y - c * z;
    let mixed_x = w * x + b * z - c * y;
    let mixed_y = w * y + c * x - a * z;
    let mixed_z = w * z + a * y - b * x;
    [
        real * -a + mixed_x * w - mixed_y * c + mixed_z * b,
        real * -b + mixed_y * w - mixed_z * a + mixed_x * c,
        real * -c + mixed_z * w - mixed_x * b + mixed_y * a,
    ]
}

pub(crate) struct CameraPlacement {
    pub(crate) center: Point,
    pub(crate) orientation: Quaternion,
    pub(crate) inverse: Quaternion,
    pub(crate) source_position: Point,
    pub(crate) frame: [Point; 4],
    pub(crate) size: f64,
    pub(crate) ortho: bool,
}

pub(crate) struct SceneCameraFit {
    pub(crate) position: Point,
    pub(crate) ortho_scale: f64,
    pub(crate) distance: f64,
    pub(crate) clip_start: f64,
    pub(crate) clip_end: f64,
}

pub(crate) fn fit_camera(points: &[Point], placement: &CameraPlacement) -> Option<SceneCameraFit> {
    let relative = |point: Point| std::array::from_fn(|i| point[i] - placement.center[i]);
    let local: Vec<_> = points
        .iter()
        .map(|&point| rotate(placement.inverse, relative(point)))
        .collect();
    let offset = relative(placement.source_position);
    let source_distance = if placement.ortho {
        blender_dot(offset, offset).sqrt()
    } else {
        0.0
    };
    let size = placement.size.max(1e-5);
    let result = fit(
        &local,
        &placement.frame,
        placement.ortho,
        size,
        source_distance,
    )?;
    let displacement = rotate(placement.orientation, [0.0, 0.0, result.distance as f32]);
    Some(SceneCameraFit {
        position: std::array::from_fn(|i| placement.center[i] + displacement[i]),
        ortho_scale: result.ortho_scale,
        distance: result.distance,
        clip_start: result.clip_start,
        // The clip-start setting is stored as float32 by Blender RNA.
        clip_end: (f64::from(result.clip_start as f32) * 10.0).max(result.farthest + size * 0.1),
    })
}

pub(crate) struct ViewportCamera {
    pub(crate) matrix: Matrix,
    pub(crate) target_distance: f64,
    pub(crate) focal_length: f64,
}

fn cross(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn normal(v: Point) -> Option<Point> {
    // mathutils normalizes with a double sum, then scales in float32.
    let [x, y, z] = v.map(f64::from);
    let length = (x * x + y * y + z * z).sqrt() as f32;
    (length.is_finite() && length > 0.0).then(|| {
        let scale = length.recip();
        v.map(|value| value * scale)
    })
}

/// The vectors and matrix follow Blender's single-precision mathutils
/// convention. The workbench uses a fixed Y-up glTF basis.
pub(crate) fn viewport_camera(
    eye: Point,
    target: Point,
    up: Point,
    fov: f64,
) -> Option<ViewportCamera> {
    let from_y_up = |[x, y, z]: Point| [x, -z, y];
    let eye = from_y_up(eye);
    let target = from_y_up(target);
    let back = std::array::from_fn(|i| eye[i] - target[i]);
    let z = normal(back)?;
    let x = normal(cross(from_y_up(up), z))?;
    let y = normal(cross(z, x))?;
    let mut matrix = [[0.0; 4]; 4];
    for (i, row) in matrix.iter_mut().take(3).enumerate() {
        *row = [x[i], y[i], z[i], eye[i]];
    }
    matrix[3][3] = 1.0;
    Some(ViewportCamera {
        matrix,
        target_distance: blender_dot(back, back).sqrt(),
        focal_length: 24.0 / (2.0 * (fov.to_radians() / 2.0).tan()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fits_the_nearest_corner_in_perspective_and_keeps_ortho_source_distance() {
        let points = [[-4., 0., -1.], [0., 2., 3.]];
        let frame = [
            [-2., -1., -1.],
            [2., -1., -1.],
            [2., 1., -1.],
            [-2., 1., -1.],
        ];
        let perspective = fit(&points, &frame, false, 6.0, 16.0).unwrap();
        assert_eq!(perspective.distance, 5.16);
        assert_eq!(perspective.clip_start, 0.06);
        assert_eq!(perspective.farthest, 6.16);

        let ortho = fit(&points, &frame, true, 6.0, 16.0).unwrap();
        assert_eq!(ortho.ortho_scale, 2.16);
        assert_eq!(ortho.distance, 16.0);
        assert_eq!(ortho.farthest, 17.0);
        assert_eq!(
            bounds(points.into_iter()),
            Some([[-4., 0.], [0., 2.], [-1., 3.]])
        );
    }

    #[test]
    fn rejects_nonfinite_bounds_and_degenerate_camera_frames() {
        assert!(bounds([[f32::NAN, 0.0, 0.0]].into_iter()).is_none());
        assert!(fit(&[[0.0; 3]], &[[0.0; 3]; 4], false, 1.0, 0.0).is_none());
        assert!(fit(&[], &[[1.0; 3]; 4], true, 1.0, 0.0).is_none());
    }

    #[test]
    fn converts_saved_gltf_views_and_resolves_their_vertical_lens() {
        let pose = viewport_camera([3., 5., 2.], [3., 0., 2.], [0., 0., -1.], 90.).unwrap();
        assert_eq!(
            pose.matrix,
            [
                [1., 0., 0., 3.],
                [0., 1., 0., -2.],
                [0., 0., 1., 5.],
                [0., 0., 0., 1.]
            ]
        );
        assert_eq!(pose.target_distance, 5.0);
        assert!((pose.focal_length - 12.).abs() < 1e-12);
        assert!(viewport_camera([3., 5., 2.], [3., 0., 2.], [0., 1., 0.], 90.).is_none());
    }
}
