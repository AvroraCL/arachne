//! Fit evaluated Blender bounds without depending on scene or camera objects.

use crate::render_camera_math::resolve_lens;
use crate::{
    blender_json::return_plan, legacy_blender_surface::is_scene_background,
    mesh_vectors::blender_dot,
};
use std::slice::from_raw_parts;

type Point = [f32; 3];
type Bounds = [[f64; 2]; 3];

/// # Safety
/// Input contains length readable bytes. Size is writable and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_framing_objects_v1(
    input: *const u8,
    length: usize,
    size: &mut usize,
) -> *mut u8 {
    let result = serde_json::from_slice::<Vec<String>>(unsafe { from_raw_parts(input, length) })
        .map_err(|_| "取景物体列表无效")
        .map(|names| {
            let selected: Vec<_> = names
                .iter()
                .enumerate()
                .filter_map(|(index, name)| (!is_scene_background(name)).then_some(index))
                .collect();
            serde_json::to_vec(&selected)
        });
    return_plan(result, size)
}

fn bounds(points: &[Point]) -> Option<Bounds> {
    let first = *points.first()?;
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

#[repr(C)]
pub struct CameraFit {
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
    let limits = bounds(points)?;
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

#[repr(C)]
pub struct ModelExtent {
    center: Point,
    diagonal: f64,
}

/// # Safety
/// Points contains count aligned entries. Output is writable and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_camera_model_extent_v1(
    points: *const Point,
    count: usize,
    output: &mut ModelExtent,
) -> bool {
    if count == 0 {
        return false;
    }
    let Some(limits) = bounds(unsafe { from_raw_parts(points, count) }) else {
        return false;
    };
    let span = limits.map(|[low, high]| high as f32 - low as f32);
    *output = ModelExtent {
        center: limits.map(|[low, high]| (low as f32 + high as f32) * 0.5),
        diagonal: blender_dot(span, span).sqrt(),
    };
    true
}

#[repr(C)]
pub struct FrameBounds {
    bounds: Bounds,
    inside: bool,
}

/// # Safety
/// Points contains count aligned entries. Output is writable and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_camera_frame_bounds_v1(
    points: *const Point,
    count: usize,
    clip_start: f64,
    clip_end: f64,
    output: &mut FrameBounds,
) -> bool {
    if count == 0 {
        return false;
    }
    let Some(result) = bounds(unsafe { from_raw_parts(points, count) }) else {
        return false;
    };
    let [x, y, [nearest, farthest]] = result;
    let inside = [x, y]
        .into_iter()
        .all(|[low, high]| low >= -1e-5 && low <= high && high <= 1.0 + 1e-5)
        && clip_start < nearest
        && nearest <= farthest
        && farthest < clip_end;
    *output = FrameBounds {
        bounds: result,
        inside,
    };
    true
}

/// # Safety
/// Points contains count aligned entries. Frame has four corners of Blender’s
/// unit orthographic or perspective camera frame. Output is writable and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_fit_blender_camera_v1(
    points: *const Point,
    count: usize,
    frame: &[Point; 4],
    ortho: bool,
    size: f64,
    source_distance: f64,
    output: &mut CameraFit,
) -> bool {
    if count == 0 {
        return false;
    }
    let Some(result) = fit(
        unsafe { from_raw_parts(points, count) },
        frame,
        ortho,
        size,
        source_distance,
    ) else {
        return false;
    };
    *output = result;
    true
}

#[repr(C)]
pub struct ViewportCamera {
    matrix: [[f32; 4]; 4],
    target_distance: f64,
    focal_length: f64,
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
#[no_mangle]
pub extern "C" fn arachne_viewport_camera_v1(
    eye: &Point,
    target: &Point,
    up: &Point,
    fov: f64,
    output: &mut ViewportCamera,
) -> bool {
    let from_y_up = |[x, y, z]: Point| [x, -z, y];
    let eye = from_y_up(*eye);
    let target = from_y_up(*target);
    let back = std::array::from_fn(|i| eye[i] - target[i]);
    let Some(z) = normal(back) else { return false };
    let Some(x) = normal(cross(from_y_up(*up), z)) else {
        return false;
    };
    let Some(y) = normal(cross(z, x)) else {
        return false;
    };
    let mut matrix = [[0.0; 4]; 4];
    for (i, row) in matrix.iter_mut().take(3).enumerate() {
        *row = [x[i], y[i], z[i], eye[i]];
    }
    matrix[3][3] = 1.0;
    *output = ViewportCamera {
        matrix,
        target_distance: blender_dot(back, back).sqrt(),
        focal_length: 24.0 / (2.0 * (fov.to_radians() / 2.0).tan()),
    };
    true
}

#[no_mangle]
pub extern "C" fn arachne_camera_lens_v1(
    follow_target: bool,
    target: f64,
    focus: f64,
    rotation: f64,
    output: &mut [f64; 2],
) {
    *output = resolve_lens(follow_target, target, focus, rotation);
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
        assert_eq!(bounds(&points), Some([[-4., 0.], [0., 2.], [-1., 3.]]));
    }

    #[test]
    fn rejects_nonfinite_bounds_and_degenerate_camera_frames() {
        assert!(bounds(&[[f32::NAN, 0.0, 0.0]]).is_none());
        assert!(fit(&[[0.0; 3]], &[[0.0; 3]; 4], false, 1.0, 0.0).is_none());
        assert!(fit(&[], &[[1.0; 3]; 4], true, 1.0, 0.0).is_none());
    }

    #[test]
    fn converts_saved_gltf_views_and_resolves_their_vertical_lens() {
        let mut pose = ViewportCamera {
            matrix: [[0.; 4]; 4],
            target_distance: 0.,
            focal_length: 0.,
        };
        assert!(arachne_viewport_camera_v1(
            &[3., 5., 2.],
            &[3., 0., 2.],
            &[0., 0., -1.],
            90.,
            &mut pose,
        ));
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
        assert!(!arachne_viewport_camera_v1(
            &[3., 5., 2.],
            &[3., 0., 2.],
            &[0., 1., 0.],
            90.,
            &mut pose,
        ));
    }
}
