//! Fit evaluated Blender bounds without depending on scene or camera objects.

use std::slice::from_raw_parts;

type Point = [f32; 3];
type Bounds = [[f64; 2]; 3];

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

/// # Safety
/// Points contains count aligned entries. Output is writable and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_camera_point_bounds_v1(
    points: *const Point,
    count: usize,
    output: &mut Bounds,
) -> bool {
    if count == 0 {
        return false;
    }
    let Some(result) = bounds(unsafe { from_raw_parts(points, count) }) else {
        return false;
    };
    *output = result;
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
}
