//! Assemble evaluated glTF primitives into the workbench's original UV surface.

use crate::mesh_vectors::{cross, difference, dot, unit, Point, Triangle};
use std::collections::HashMap;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Uv = [[f64; 2]; 3];

#[repr(C)]
pub struct Primitive {
    positions: *const Point,
    position_count: usize,
    indices: *const [u32; 3],
    face_count: usize,
    normals: *const Point,
    uv: *const [f64; 2],
    world: [[f64; 4]; 3],
    object: i32,
}

#[repr(C)]
pub struct SurfaceBuffers {
    positions: *mut MaybeUninit<Triangle>,
    shading: *mut MaybeUninit<Triangle>,
    normals: *mut MaybeUninit<Point>,
    uv: *mut MaybeUninit<Uv>,
    objects: *mut MaybeUninit<i32>,
    polygons: *mut MaybeUninit<i32>,
}

fn to_paint([x, y, z]: Point) -> Point {
    [x, -z, y]
}

fn transform([x, y, z]: Point, world: &[[f64; 4]; 3]) -> Point {
    to_paint(world.map(|[a, b, c, translation]| dot([x, y, z], [a, b, c]) + translation))
}

fn normal_basis(world: &[[f64; 4]; 3]) -> Option<([Point; 3], bool)> {
    // Pivoted Gauss-Jordan handles nonuniform and mirrored node transforms.
    let mut rows = world.map(|[a, b, c, _]| [a, b, c, 0., 0., 0.]);
    let mut mirrored = false;
    for axis in 0..3 {
        rows[axis][axis + 3] = 1.;
    }
    for axis in 0..3 {
        let mut pivot = axis;
        for candidate in axis + 1..3 {
            if rows[candidate][axis].abs() > rows[pivot][axis].abs() {
                pivot = candidate;
            }
        }
        rows.swap(axis, pivot);
        let divisor = rows[axis][axis];
        if divisor == 0. || !divisor.is_finite() {
            return None;
        }
        mirrored ^= (axis != pivot) ^ (divisor < 0.);
        let normalized = rows[axis].map(|v| v / divisor);
        rows[axis] = normalized;
        for (i, row) in rows.iter_mut().enumerate() {
            if i != axis {
                let factor = row[axis];
                for column in axis + 1..6 {
                    row[column] -= factor * normalized[column];
                }
                row[axis] = 0.;
            }
        }
    }

    // An authored row-vector normal multiplies the inverse linear basis.
    let inverse_transposed = std::array::from_fn(|axis| rows.map(|row| row[axis + 3]));
    Some((inverse_transposed, mirrored))
}

struct Atlas<'a> {
    normals: &'a mut [MaybeUninit<Point>],
    uv: &'a mut [MaybeUninit<Uv>],
    objects: &'a mut [MaybeUninit<i32>],
    polygons: &'a mut [MaybeUninit<i32>],
}

unsafe fn optional_vertices<'a, T>(data: *const T, count: usize) -> Option<&'a [T]> {
    (!data.is_null()).then(|| unsafe { from_raw_parts(data, count) })
}

/// Gather the final surface in primitive order. A null normals output asks
/// for only the world-space points and shading corners used by high-mesh rays.
///
/// # Safety
/// All primitive descriptors point to aligned inputs of the declared lengths.
/// UVs and authored normals use position_count elements when present. Outputs
/// are disjoint borrowed buffers of face_count elements.
#[no_mangle]
pub unsafe extern "C" fn arachne_registration_surface_v1(
    primitives: *const Primitive,
    primitive_count: usize,
    face_count: usize,
    buffers: &SurfaceBuffers,
) -> u8 {
    let primitives = unsafe { from_raw_parts(primitives, primitive_count) };
    let positions = unsafe { from_raw_parts_mut(buffers.positions, face_count) };
    let shading = unsafe { from_raw_parts_mut(buffers.shading, face_count) };
    let mut atlas = (!buffers.normals.is_null()).then(|| unsafe {
        Atlas {
            normals: from_raw_parts_mut(buffers.normals, face_count),
            uv: from_raw_parts_mut(buffers.uv, face_count),
            objects: from_raw_parts_mut(buffers.objects, face_count),
            polygons: from_raw_parts_mut(buffers.polygons, face_count),
        }
    });
    let mut object_offsets = HashMap::<i32, i32>::new();
    let mut vertices = Vec::new();
    let mut normals = Vec::new();
    let mut offset: usize = 0;
    for primitive in primitives {
        let Some(end) = offset.checked_add(primitive.face_count).filter(|&end| end <= face_count) else {
            return 1;
        };
        let authored = unsafe { optional_vertices(primitive.normals, primitive.position_count) };
        let uvs = unsafe { optional_vertices(primitive.uv, primitive.position_count) };
        let (basis, mirrored) = match normal_basis(&primitive.world) {
            Some(basis) => basis,
            None if authored.is_none() => ([[0.; 3]; 3], false),
            None => return 2,
        };

        let local = unsafe { from_raw_parts(primitive.positions, primitive.position_count) };
        vertices.clear();
        vertices.extend(local.iter().map(|&point| transform(point, &primitive.world)));
        normals.clear();
        if let Some(authored) = authored {
            normals.extend(authored.iter().map(|&normal| unit(to_paint(basis.map(|row| dot(normal, row))))));
        }
        let indices = unsafe { from_raw_parts(primitive.indices, primitive.face_count) };
        let mut polygon = *object_offsets.entry(primitive.object).or_default();
        for (face, &indices) in (offset..end).zip(indices) {
            let ids = indices.map(|index| index as usize);
            if ids.iter().any(|&index| index >= vertices.len()) {
                return 1;
            }
            let corners = ids.map(|index| vertices[index]);
            let [a, b, c] = corners;
            let mut normal = unit(cross(difference(b, a), difference(c, a)));
            if mirrored {
                normal = normal.map(|v| -v);
            }
            positions[face].write(corners);
            shading[face].write(if authored.is_some() { ids.map(|id| normals[id]) } else { [normal; 3] });
            if let Some(atlas) = &mut atlas {
                let uv = uvs.map_or([[-1.; 2]; 3], |uvs| ids.map(|index| {
                    let [u, v] = uvs[index];
                    [u + 0., 1. - v]
                }));
                atlas.normals[face].write(normal);
                atlas.uv[face].write(uv);
                atlas.objects[face].write(primitive.object);
                atlas.polygons[face].write(polygon);
                polygon += 1;
            }
        }
        object_offsets.insert(primitive.object, polygon);
        offset = end;
    }
    u8::from(offset != face_count)
}
