//! Pack edited positions and freshly accumulated normals for GLB delivery.

use crate::glb_binary::Rows;
use crate::mesh_vectors::{cross, difference, dot, Point};

type EncodedVector = [u8; 12];

// Replay rounds each edited position to f32. Intersect the ranges of offsets
// that could produce those values instead of comparing rounded deltas directly.
pub(crate) fn translation_only(source: &Rows<'_>, points: &[Point]) -> bool {
    let mut low = [f64::NEG_INFINITY; 3];
    let mut high = [f64::INFINITY; 3];
    for (row, point) in points.iter().enumerate() {
        let original = source.vector::<3>(row);
        for axis in 0..3 {
            let value = point[axis] as f32;
            let shift = point[axis] - original[axis];
            let bound = |adjacent: f32| shift + (f64::from(adjacent) - point[axis]) * 0.5;
            low[axis] = low[axis].max(bound(value.next_down()));
            high[axis] = high[axis].min(bound(value.next_up()));
            if low[axis] > high[axis] {
                return false;
            }
        }
    }
    true
}

pub(crate) fn append_vectors(
    points: &[Point],
    faces: Option<&[[u32; 3]]>,
    binary: &mut Vec<u8>,
) -> Result<([f32; 3], [f32; 3]), &'static str> {
    let start = binary.len();
    let stride = if faces.is_some() { 24 } else { 12 };
    binary.resize(start + points.len() * stride, 0);
    let output = binary[start..].as_chunks_mut::<12>().0;
    let (positions, normals) = output.split_at_mut(points.len());
    let result = pack_positions(points, positions).and_then(|bounds| {
        if let Some(faces) = faces {
            pack_normals(points, faces, normals)?;
        }
        Some(bounds)
    });
    if result.is_none() {
        binary.truncate(start);
    }
    result.ok_or("GLB 建模网格包含无效的顶点或索引")
}

pub(crate) fn append_normals(
    points: &[Point],
    faces: &[[u32; 3]],
    binary: &mut Vec<u8>,
) -> Result<(), &'static str> {
    let start = binary.len();
    binary.resize(start + points.len() * 12, 0);
    let output = binary[start..].as_chunks_mut::<12>().0;
    pack_normals(points, faces, output).ok_or_else(|| {
        binary.truncate(start);
        "GLB 建模网格包含无效的顶点或索引"
    })
}

fn pack_positions(
    points: &[Point],
    positions: &mut [EncodedVector],
) -> Option<([f32; 3], [f32; 3])> {
    let mut low = [f32::INFINITY; 3];
    let mut high = [f32::NEG_INFINITY; 3];
    for (&point, encoded) in points.iter().zip(positions) {
        let values = point.map(|coordinate| coordinate as f32);
        if !values.iter().all(|value| value.is_finite()) {
            return None;
        }
        for (axis, value) in values.into_iter().enumerate() {
            if value <= low[axis] {
                low[axis] = value;
            }
            if value >= high[axis] {
                high[axis] = value;
            }
        }
        encoded.copy_from_slice(values.map(f32::to_le_bytes).as_flattened());
    }
    Some((low, high))
}

fn pack_normals(
    points: &[Point],
    faces: &[[u32; 3]],
    encoded_normals: &mut [EncodedVector],
) -> Option<()> {
    let mut face_normals = Vec::with_capacity(faces.len());
    for [a, b, c] in faces.iter().map(|face| face.map(|index| index as usize)) {
        let [a, b, c] = [*points.get(a)?, *points.get(b)?, *points.get(c)?];
        face_normals.push(cross(difference(b, a), difference(c, a)));
    }
    let mut normals = vec![[0.0; 3]; points.len()];
    // Sum in corner-major order, including repeated indices, as in the
    // existing exporter. The order affects heavily shared vertex fans.
    for corner in 0..3 {
        for (face, direction) in faces.iter().zip(face_normals.iter()) {
            let normal = &mut normals[face[corner] as usize];
            for axis in 0..3 {
                normal[axis] += direction[axis];
            }
        }
    }
    for (&normal, encoded) in normals.iter().zip(encoded_normals) {
        let length = dot(normal, normal).sqrt();
        let values = if length < 1e-20 {
            [0.0, 0.0, 1.0]
        } else {
            normal.map(|component| (component / length) as f32)
        };
        encoded.copy_from_slice(values.map(f32::to_le_bytes).as_flattened());
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_unused_normals_and_rejects_bad_faces_without_appending() {
        let points = [[0., 0., 0.], [1., 0., 0.], [0., 0., 1.], [4., 0., 0.]];
        let mut binary = b"original".to_vec();
        append_vectors(&points, Some(&[[0, 1, 2], [0, 0, 0]]), &mut binary).unwrap();
        let bytes = &binary[8 + 12 * points.len()..];
        let normals: Vec<_> = bytes
            .chunks_exact(12)
            .map(|normal| {
                std::array::from_fn(|i| {
                    f32::from_le_bytes(normal[i * 4..(i + 1) * 4].try_into().unwrap())
                })
            })
            .collect();
        assert_eq!(
            normals,
            [[0., -1., 0.], [0., -1., 0.], [0., -1., 0.], [0., 0., 1.]]
        );
        let mut normals_only = Vec::new();
        append_normals(&points, &[[0, 1, 2], [0, 0, 0]], &mut normals_only).unwrap();
        assert_eq!(normals_only, bytes);
        assert!(append_normals(&points, &[[0, 1, 4]], &mut normals_only).is_err());
        assert_eq!(normals_only, bytes);
        let before = binary.clone();
        assert!(append_vectors(&points, Some(&[[0, 1, 4]]), &mut binary).is_err());
        assert_eq!(binary, before);
    }
}
