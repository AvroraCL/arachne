//! Validated registered triangles reused by masks, 3D brushes and projections.

use crate::registration_cache::{write_error, CacheReader, FaceIndices, Numeric};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Point = [f32; 3];
type Triangle = [Point; 3];
const TRIANGLE_MISMATCH: &str = "三维表面与原 UV 登记的三角形不一致";

#[derive(Deserialize)]
struct Request {
    bundle: PathBuf,
    faces: PathBuf,
}

fn cast_floats<Narrow: Numeric, Wide: Numeric>(
    cache: &mut CacheReader,
    name: &str,
    shape: &[Option<usize>],
    width: usize,
    narrow: impl Fn(Wide) -> Narrow,
) -> Result<Vec<Narrow>> {
    if width == 4 {
        return cache.array(name, shape, 1);
    }
    Ok(cache
        .array::<Wide>(name, shape, 1)?
        .into_iter()
        .map(narrow)
        .collect())
}

fn mean([a, b, c]: Triangle) -> Point {
    std::array::from_fn(|axis| ((a[axis] + b[axis]) + c[axis]) / 3.0)
}

fn verify_centers(target: &[Triangle], cache: &mut CacheReader) -> Result<()> {
    let shape = [Some(target.len()), Some(3)];
    let consistent = match cache.array_format("centers")? {
        (b'f', 4, _) => {
            let centers = cache.array::<Point>("centers", &shape, 1)?;
            target
                .iter()
                .copied()
                .map(mean)
                .zip(centers)
                .all(|(observed, stored)| {
                    observed
                        .into_iter()
                        .zip(stored)
                        .all(|(a, b)| (a - b).abs() <= 2e-5_f32 + 1e-5_f32 * b.abs())
                })
        }
        (b'f', 8, _) => {
            let centers = cache.array::<[f64; 3]>("centers", &shape, 1)?;
            target
                .iter()
                .copied()
                .map(mean)
                .zip(centers)
                .all(|(observed, stored)| {
                    observed
                        .into_iter()
                        .zip(stored)
                        .all(|(a, b)| (f64::from(a) - b).abs() <= 2e-5_f64 + 1e-5_f64 * b.abs())
                })
        }
        _ => false,
    };
    if !consistent {
        return Err(TRIANGLE_MISMATCH.into());
    }
    Ok(())
}

pub struct MaterialMesh {
    pub(crate) bundle: PathBuf,
    pub(crate) positions: Vec<Triangle>,
    pub(crate) valid: Vec<u8>,
    pub(crate) target: Vec<Triangle>,
    pub(crate) normals: Vec<Point>,
    pub(crate) objects: FaceIndices,
    pub(crate) polygons: FaceIndices,
    pub(crate) protected: Vec<u8>,
    pub(crate) bounds: [Point; 2],
}

impl MaterialMesh {
    pub(crate) fn load(bundle: &Path, faces: &Path) -> Result<Self> {
        let mut mesh = CacheReader::open(&bundle.join("surfaces.npz"))?;
        let (kind, width, dims) = mesh.array_format("positions")?;
        let [count, 3, 3] = dims[..] else {
            return Err(TRIANGLE_MISMATCH.into());
        };
        if kind != b'f' || !matches!(width, 4 | 8) || count == 0 {
            return Err(TRIANGLE_MISMATCH.into());
        }
        let positions = cast_floats(
            &mut mesh,
            "positions",
            &[Some(count), Some(3), Some(3)],
            width,
            |triangle: [[f64; 3]; 3]| triangle.map(|point| point.map(|value| value as f32)),
        )?;
        let face_count = [Some(count)];
        let mut valid: Vec<u8> = mesh.array("uv_valid", &face_count, 1)?;
        for flag in &mut valid {
            *flag = u8::from(*flag != 0);
        }

        let mut low = [f32::INFINITY; 3];
        let mut high = [f32::NEG_INFINITY; 3];
        let mut target = Vec::new();
        for (&triangle, &draw) in positions.iter().zip(&valid) {
            if draw != 0 {
                target.push(triangle);
            }
            for point in triangle {
                for axis in 0..3 {
                    if !point[axis].is_finite() {
                        return Err(TRIANGLE_MISMATCH.into());
                    }
                    low[axis] = low[axis].min(point[axis]);
                    high[axis] = high[axis].max(point[axis]);
                }
            }
        }
        let mut face_table = CacheReader::open(faces)?;
        verify_centers(&target, &mut face_table)?;
        let mut protected: Vec<u8> =
            face_table.array("projection_excluded", &[Some(target.len())], 1)?;
        for flag in &mut protected {
            *flag = u8::from(*flag != 0);
        }
        let (kind, width, _) = mesh.array_format("polygon_normals")?;
        if kind != b'f' || !matches!(width, 4 | 8) {
            return Err(TRIANGLE_MISMATCH.into());
        }
        let mut normals = cast_floats(
            &mut mesh,
            "polygon_normals",
            &[Some(count), Some(3)],
            width,
            |normal: [f64; 3]| normal.map(|value| value as f32),
        )?;
        let mut flags = valid.iter();
        normals.retain(|_| flags.next().is_some_and(|&draw| draw != 0));
        let mut objects = FaceIndices::read(&mut mesh, "object_ids", &face_count, 1)?;
        let mut polygons = FaceIndices::read(&mut mesh, "polygon_ids", &face_count, 1)?;
        objects.retain_valid(&valid);
        polygons.retain_valid(&valid);
        Ok(Self {
            bundle: bundle.to_owned(),
            positions,
            valid,
            target,
            normals,
            objects,
            polygons,
            protected,
            bounds: [low, high],
        })
    }
}

#[repr(C)]
pub struct MeshView {
    positions: *const Triangle,
    valid: *const u8,
    target: *const Triangle,
    normals: *const Point,
    objects: *const u8,
    polygons: *const u8,
    protected: *const u8,
    bounds: *const Point,
    triangle_count: usize,
    target_count: usize,
    objects_wide: bool,
    polygons_wide: bool,
}

/// # Safety
/// Request is readable through length; view and the error buffer are writable.
/// The view borrows the mesh for as long as the handle is kept alive.
#[no_mangle]
pub unsafe extern "C" fn arachne_load_material_mesh_v1(
    request: *const u8,
    length: usize,
    view: &mut MeshView,
    error: *mut u8,
    capacity: usize,
) -> *mut MaterialMesh {
    let load = || -> Result<MaterialMesh> {
        let bytes = unsafe { std::slice::from_raw_parts(request, length) };
        let request: Request = serde_json::from_slice(bytes)?;
        MaterialMesh::load(&request.bundle, &request.faces)
    };
    let mesh = match load() {
        Ok(mesh) => Box::new(mesh),
        Err(failure) => {
            if capacity > 0 {
                let count = write_error(Err(failure), error, capacity - 1);
                unsafe {
                    *error.add(count) = 0;
                }
            }
            return null_mut();
        }
    };
    let (objects, objects_wide) = mesh.objects.view();
    let (polygons, polygons_wide) = mesh.polygons.view();
    *view = MeshView {
        positions: mesh.positions.as_ptr(),
        valid: mesh.valid.as_ptr(),
        target: mesh.target.as_ptr(),
        normals: mesh.normals.as_ptr(),
        objects,
        polygons,
        protected: mesh.protected.as_ptr(),
        bounds: mesh.bounds.as_ptr(),
        triangle_count: mesh.positions.len(),
        target_count: mesh.target.len(),
        objects_wide,
        polygons_wide,
    };
    Box::into_raw(mesh)
}

/// # Safety
/// Handle was returned by a successful mesh load and no borrowed views remain.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_material_mesh_v1(mesh: *mut MaterialMesh) {
    drop(unsafe { Box::from_raw(mesh) });
}
