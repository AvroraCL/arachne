//! Pack edited positions and freshly accumulated normals for GLB delivery.

use crate::mesh_vectors::{cross, difference, dot, Point};

type EncodedVector = [u8; 12];

pub(crate) fn append_vectors(
    points: &[Point],
    faces: &[[u32; 3]],
    binary: &mut Vec<u8>,
) -> Result<([f32; 3], [f32; 3]), &'static str> {
    let start = binary.len();
    binary.resize(start + points.len() * 24, 0);
    let output = binary[start..].as_chunks_mut::<12>().0;
    let result = pack(points, faces, output, &mut Vec::new(), &mut Vec::new());
    if result.is_none() {
        binary.truncate(start);
    }
    result.ok_or("GLB 建模网格包含无效的顶点或索引")
}

fn pack(
    points: &[Point],
    faces: &[[u32; 3]],
    output: &mut [EncodedVector],
    face_normals: &mut Vec<Point>,
    normals: &mut Vec<Point>,
) -> Option<([f32; 3], [f32; 3])> {
    let (positions, encoded_normals) = output.split_at_mut(points.len());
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
    face_normals.clear();
    for [a, b, c] in faces.iter().map(|face| face.map(|index| index as usize)) {
        let [a, b, c] = [*points.get(a)?, *points.get(b)?, *points.get(c)?];
        face_normals.push(cross(difference(b, a), difference(c, a)));
    }
    normals.clear();
    normals.resize(points.len(), [0.0; 3]);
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
    Some((low, high))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_unused_normals_and_rejects_bad_faces_without_appending() {
        let points = [[0., 0., 0.], [1., 0., 0.], [0., 0., 1.], [4., 0., 0.]];
        let mut binary = b"original".to_vec();
        append_vectors(&points, &[[0, 1, 2], [0, 0, 0]], &mut binary).unwrap();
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
        let before = binary.clone();
        assert!(append_vectors(&points, &[[0, 1, 4]], &mut binary).is_err());
        assert_eq!(binary, before);
    }
}
