//! Pack edited positions and freshly accumulated normals for GLB delivery.

use crate::glb_topology::{group_positions_agree, Document};
use crate::mesh_vectors::{cross, difference, dot, Point};
use std::slice::{from_raw_parts, from_raw_parts_mut};

type EncodedVector = [[u8; 4]; 3];

#[repr(C)]
pub struct Mesh {
    positions: *const Point,
    vertex_count: usize,
    indices: *const [u32; 3],
    face_count: usize,
    accessor: usize,
    bytes: *mut EncodedVector,
    low: [f32; 3],
    high: [f32; 3],
    keep_groups: bool,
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
        *encoded = values.map(f32::to_le_bytes);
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
        *encoded = values.map(f32::to_le_bytes);
    }
    Some((low, high))
}

/// Write only the positions and normals reserved by the caller. UV and
/// index accessors still point to the original GLB data.
///
/// # Safety
/// Metadata and mesh descriptors are initialized for the given lengths.
/// Positions and indices have their declared counts. Each writable bytes
/// buffer holds twice vertex_count vectors and is disjoint from all inputs
/// and other outputs. The caller discards the appended bytes on failure.
#[no_mangle]
pub unsafe extern "C" fn arachne_pack_glb_meshes_v1(
    metadata: *const u8,
    metadata_size: usize,
    meshes: *mut Mesh,
    mesh_count: usize,
) -> u8 {
    let Ok(document) = serde_json::from_slice::<Document<'_>>(unsafe { from_raw_parts(metadata, metadata_size) }) else {
        return 2;
    };
    let mut face_normals = Vec::new();
    let mut normals = Vec::new();
    for mesh in unsafe { from_raw_parts_mut(meshes, mesh_count) } {
        let points = unsafe { from_raw_parts(mesh.positions, mesh.vertex_count) };
        let faces = unsafe { from_raw_parts(mesh.indices, mesh.face_count) };
        let output = unsafe { from_raw_parts_mut(mesh.bytes, mesh.vertex_count * 2) };
        let Ok(groups) = document.vertex_groups(mesh.accessor, points.len()) else {
            return 2;
        };
        let Some((low,high)) = pack(points, faces, output, &mut face_normals, &mut normals) else {
            return 1;
        };
        mesh.low = low;
        mesh.high = high;
        mesh.keep_groups = groups.is_some_and(|ids| group_positions_agree(points, &ids));
    }
    0
}
