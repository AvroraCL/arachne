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
    material: i32,
    protected: bool,
    regions: *const ProtectionRegion,
    region_count: usize,
}

#[repr(C)]
pub struct ProtectionRegion {
    pub(crate) low: Point,
    pub(crate) high: Point,
}

pub(crate) struct SurfaceSource<'a> {
    pub(crate) positions: Vec<Point>,
    pub(crate) indices: Vec<[u32; 3]>,
    pub(crate) normals: Option<Vec<Point>>,
    pub(crate) uv: Option<Vec<[f64; 2]>>,
    pub(crate) world: [[f64; 4]; 3],
    pub(crate) object: i32,
    pub(crate) material: i32,
    pub(crate) protected: bool,
    pub(crate) regions: &'a [ProtectionRegion],
}

pub(crate) struct Surface {
    pub(crate) positions: Vec<Triangle>,
    pub(crate) shading: Vec<Triangle>,
    pub(crate) normals: Vec<Point>,
    pub(crate) uv: Vec<Uv>,
    pub(crate) objects: Vec<i32>,
    pub(crate) polygons: Vec<i32>,
    pub(crate) materials: Vec<i32>,
    pub(crate) valid: Vec<u8>,
    pub(crate) protected: Vec<u8>,
    pub(crate) centers: Vec<[f32; 3]>,
}

pub(crate) fn collect_surface(sources: &[SurfaceSource<'_>], frames_only: bool) -> Result<Surface, &'static str> {
    let faces = sources.iter().map(|source| source.indices.len()).sum();
    let descriptors: Vec<_> = sources.iter().map(|source| Primitive {
        positions: source.positions.as_ptr(), position_count: source.positions.len(),
        indices: source.indices.as_ptr(), face_count: source.indices.len(),
        normals: source.normals.as_ref().map_or(std::ptr::null(), |normals| normals.as_ptr()),
        uv: source.uv.as_ref().map_or(std::ptr::null(), |uv| uv.as_ptr()),
        world: source.world, object: source.object, material: source.material, protected: source.protected,
        regions: source.regions.as_ptr(), region_count: source.regions.len(),
    }).collect();
    let atlas = if frames_only { 0 } else { faces };
    let mut surface = Surface {
        positions: vec![[[0.; 3]; 3]; faces], shading: vec![[[0.; 3]; 3]; faces],
        normals: vec![[0.; 3]; atlas], uv: vec![[[0.; 2]; 3]; atlas],
        objects: vec![0; atlas], polygons: vec![0; atlas], materials: vec![0; atlas],
        valid: vec![0; atlas], protected: vec![0; atlas], centers: vec![[0.; 3]; atlas],
    };
    let mut usable = vec![MaybeUninit::uninit(); sources.len()];
    let buffers = SurfaceBuffers {
        positions: surface.positions.as_mut_ptr().cast(), shading: surface.shading.as_mut_ptr().cast(),
        normals: if frames_only { std::ptr::null_mut() } else { surface.normals.as_mut_ptr().cast() },
        uv: surface.uv.as_mut_ptr().cast(),
        objects: surface.objects.as_mut_ptr().cast(), polygons: surface.polygons.as_mut_ptr().cast(),
        materials: surface.materials.as_mut_ptr().cast(), valid: surface.valid.as_mut_ptr().cast(),
        protected: surface.protected.as_mut_ptr().cast(), centers: surface.centers.as_mut_ptr().cast(),
        usable: usable.as_mut_ptr(),
    };
    debug_assert!(sources.iter().all(|source| {
        source.normals.as_ref().is_none_or(|items| items.len() == source.positions.len()) &&
        source.uv.as_ref().is_none_or(|items| items.len() == source.positions.len())
    }));
    // All descriptors borrow their owned source vectors until the return;
    // every output points to a separate vector with the declared length.
    match unsafe { arachne_registration_surface_v2(descriptors.as_ptr(), descriptors.len(), faces, &buffers) } {
        0 => Ok(surface),
        2 => Err("GLB 物体变换无法用于法线计算"),
        _ => Err("GLB 表面三角索引超出顶点或面数范围"),
    }
}

impl ProtectionRegion {
    pub(crate) fn overlaps(&self, triangle: Triangle) -> bool {
        (0..3).all(|axis| {
            let [a, b, c] = triangle.map(|point| point[axis]);
            a.max(b).max(c) >= self.low[axis] && a.min(b).min(c) <= self.high[axis]
        })
    }
}

#[repr(C)]
pub struct SurfaceBuffers {
    positions: *mut MaybeUninit<Triangle>,
    shading: *mut MaybeUninit<Triangle>,
    normals: *mut MaybeUninit<Point>,
    uv: *mut MaybeUninit<Uv>,
    objects: *mut MaybeUninit<i32>,
    polygons: *mut MaybeUninit<i32>,
    materials: *mut MaybeUninit<i32>,
    valid: *mut MaybeUninit<u8>,
    protected: *mut MaybeUninit<u8>,
    centers: *mut MaybeUninit<[f32; 3]>,
    usable: *mut MaybeUninit<u8>,
}

pub(crate) fn to_paint([x, y, z]: Point) -> Point {
    [x, -z, y]
}

pub(crate) fn transform([x, y, z]: Point, world: &[[f64; 4]; 3]) -> Point {
    to_paint(world.map(|[a, b, c, translation]| dot([x, y, z], [a, b, c]) + translation))
}

pub(crate) fn normal_basis(world: &[[f64; 4]; 3]) -> Option<([Point; 3], bool)> {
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

pub(crate) fn paint_uv([u, v]: [f64; 2]) -> [f64; 2] {
    [u + 0., 1. - v]
}

/// The 1001–1999 atlas omits the upper-right tile. Work in glTF
/// coordinates (V down), allowing an edge that only touches the corner.
pub(crate) fn valid_udim_triangle(uv: [[f64; 2]; 3]) -> bool {
    const EPS: f64 = 1e-6;
    const X: f64 = 9.0 + EPS;
    const Y: f64 = -98.0 - EPS;
    for [u, v] in uv {
        if !(-EPS..=10.0 + EPS).contains(&u) || !(-99.0 - EPS..=1.0 + EPS).contains(&v) {
            return false;
        }
        if u > X {
            // Every edge from the right column into the last row must
            // cross the line V=Y at or left of X. Avoid division at a rim.
            if v < Y || uv.iter().any(|&[x, y]| y < Y && (u - X) * (Y - y) > (X - x) * (v - Y)) {
                return false;
            }
        }
    }
    true
}

/// Return the one page containing this triangle in paint coordinates (V up).
/// Use its interior to disambiguate vertices exactly on shared page borders.
pub(crate) fn paint_page(uv: Uv) -> Option<u16> {
    if !valid_udim_triangle(uv.map(paint_uv)) { return None; }
    let [x, y] = [0, 1].map(|i| ((uv[0][i] + uv[1][i] + uv[2][i]) / 3.).floor());
    if x < 0. || y < 0. || x >= 10. || y >= 100. { return None; }
    let number = 1001 + x as u16 + 10 * y as u16;
    (number <= 1999 && uv.iter().all(|&[u, v]|
        (x..=x + 1.).contains(&u) && (y..=y + 1.).contains(&v))).then_some(number)
}

pub(crate) fn accepts_uv(uv: Uv, repeat: [bool; 2]) -> bool {
    uv.iter().all(|p| p.iter().enumerate().all(|(i, v)| {
        v.is_finite() && (repeat[i] || (0.0..=1.0).contains(v))
    }))
}

pub(crate) fn uv_in_range(uv: Uv) -> bool {
    uv.iter().flatten().all(|coordinate| (0.0..=1.0).contains(coordinate))
}

pub(crate) fn drawable_uv(normal: Point, [[u, v], [u1, v1], [u2, v2]]: Uv) -> bool {
    dot(normal, normal).sqrt() > 0.5 &&
        ((u1 - u) * (v2 - v) - (v1 - v) * (u2 - u)).abs() > 1e-12
}

struct Atlas<'a> {
    normals: &'a mut [MaybeUninit<Point>],
    uv: &'a mut [MaybeUninit<Uv>],
    objects: &'a mut [MaybeUninit<i32>],
    polygons: &'a mut [MaybeUninit<i32>],
    materials: &'a mut [MaybeUninit<i32>],
    valid: &'a mut [MaybeUninit<u8>],
    protected: &'a mut [MaybeUninit<u8>],
    centers: &'a mut [MaybeUninit<[f32; 3]>],
    usable: &'a mut [MaybeUninit<u8>],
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
/// are disjoint borrowed buffers of face_count elements, except usable which
/// has one entry per primitive, and are unused when normals is null.
#[no_mangle]
pub unsafe extern "C" fn arachne_registration_surface_v2(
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
            materials: from_raw_parts_mut(buffers.materials, face_count),
            valid: from_raw_parts_mut(buffers.valid, face_count),
            protected: from_raw_parts_mut(buffers.protected, face_count),
            centers: from_raw_parts_mut(buffers.centers, face_count),
            usable: from_raw_parts_mut(buffers.usable, primitive_count),
        }
    });
    let mut object_offsets = HashMap::<i32, i32>::new();
    let mut vertices = Vec::new();
    let mut normals = Vec::new();
    let mut offset: usize = 0;
    for (part_index, primitive) in primitives.iter().enumerate() {
        let Some(end) = offset.checked_add(primitive.face_count).filter(|&end| end <= face_count) else {
            return 1;
        };
        let authored = unsafe { optional_vertices(primitive.normals, primitive.position_count) };
        let uvs = unsafe { optional_vertices(primitive.uv, primitive.position_count) };
        let regions = unsafe { optional_vertices(primitive.regions, primitive.region_count) }.unwrap_or_default();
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
        let mut usable = false;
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
                let uv = uvs.map_or([[-1.; 2]; 3], |uvs| ids.map(|index| paint_uv(uvs[index])));
                atlas.normals[face].write(normal);
                atlas.uv[face].write(uv);
                atlas.objects[face].write(primitive.object);
                atlas.polygons[face].write(polygon);
                atlas.materials[face].write(primitive.material);
                let valid = uv_in_range(uv);
                atlas.valid[face].write(u8::from(valid));
                atlas.protected[face].write(u8::from(primitive.protected ||
                    regions.iter().any(|region| region.overlaps(corners))));
                atlas.centers[face].write(std::array::from_fn(|i| {
                    (a[i] as f32 + b[i] as f32 + c[i] as f32) / 3.0
                }));
                // Registration needs a drawable UV triangle. Existing
                // atlases still include every in-range UV row in face order.
                if !usable && valid {
                    usable = drawable_uv(normal, uv);
                }
                polygon += 1;
            }
        }
        if let Some(atlas) = &mut atlas {
            atlas.usable[part_index].write(u8::from(usable));
        }
        object_offsets.insert(primitive.object, polygon);
        offset = end;
    }
    u8::from(offset != face_count)
}

pub(crate) struct TangentPart<'a> {
    pub(crate) vectors: &'a [[f64; 4]],
    pub(crate) indices: &'a [[u32; 3]],
    pub(crate) polygon_start: i32,
    pub(crate) world: [[f64; 4]; 3],
}

/// Align authored directions with the registered low-mesh polygon rows.
pub(crate) fn align_tangent_frames(
    part: TangentPart<'_>, selected: &[usize], polygons: &[i32], frames: &mut [[[f32; 4]; 3]],
) -> bool {
    if part.vectors.iter().any(|vector| vector[3].abs() != 1.) {
        return false;
    }
    let sign = normal_basis(&part.world).map_or(0., |(_, mirrored)| if mirrored { -1. } else { 1. });
    let linear = part.world.map(|[a, b, c, _]| [a, b, c]);
    let tangents: Vec<_> = part.vectors.iter().map(|&[x, y, z, w]| {
        let [x, y, z] = unit(to_paint(linear.map(|row| dot([x, y, z], row))));
        [x as f32, y as f32, z as f32, (w * sign) as f32]
    }).collect();

    for &row in selected {
        let face = (i64::from(polygons[row]) - i64::from(part.polygon_start)) as usize;
        let Some(&corners) = part.indices.get(face) else { return false };
        if corners.iter().any(|&index| index as usize >= tangents.len()) {
            return false;
        }
        frames[row] = corners.map(|index| tangents[index as usize]);
    }
    true
}

#[cfg(test)]
mod udim_bounds {
    use super::{paint_page,valid_udim_triangle};

    #[test]
    fn paint_pages_require_one_whole_valid_tile() {
        for (x,y,n) in [(0.,0.,1001),(1.,1.,1012),(9.,98.,1990),(8.,99.,1999)] {
            let mut corners = [[x,y],[x+1.,y+1.],[x,y+1.]];
            for _ in 0..3 {
                assert_eq!(paint_page(corners), Some(n));
                corners.rotate_left(1);
            }
        }
        for outside in [[-0.2,0.], [9.,99.], [10.,0.], [0.,100.], [f64::NAN,1.]] {
            assert_eq!(paint_page([outside;3]), None);
        }
        assert_eq!(paint_page([[0.8,0.1],[1.2,0.1],[1.,0.7]]), None);
    }

    #[test]
    fn permit_edges_but_exclude_every_open_segment_inside_tile_2000() {
        let valid = [[8.75, -98.75], [9., -99.], [8.25, -98.875]];
        let touch = [[8.5, -98.5], [9.5, -97.5], [8.05, -97.6]];
        let cross = [[8.75, -98.75], [9.75, -97.75], [8.05, -97.6]];
        for (mut tri, expected) in [(valid, true), (touch, true), (cross, false)] {
            for _ in 0..3 {
                assert_eq!(valid_udim_triangle(tri), expected);
                assert_eq!(valid_udim_triangle([tri[2], tri[1], tri[0]]), expected);
                tri.rotate_left(1);
            }
        }
        assert!(valid_udim_triangle([[0., 1.], [10., 1.], [10., -98.]]));
        assert!(valid_udim_triangle([[0., 1.], [9., -99.], [0., -99.]]));
        for outside in [[9.5, -98.5], [-0.1, 0.], [10.1, 0.], [0., -99.1], [0., 1.01], [f64::NAN, 0.]] {
            assert!(!valid_udim_triangle([outside, valid[0], valid[1]]));
        }
    }
}
