//! Read cached shading and original UVs and prepare the triplanar projection.

use crate::fill_projection::{gradients, legacy_face_uv, tangent_frame32, tangent_frame64};
use crate::material_mesh::MaterialMesh;
use crate::registration_cache::{write_error, CacheReader, FaceIndices};
use serde::Deserialize;
use std::{fs, path::PathBuf, ptr::null_mut};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Vector = [f32; 3];
type Triangle = [Vector; 3];
type Gradients = [Vector; 2];
type Uv<T> = [[T; 2]; 3];
const INVALID: &str = "三平面投影的原 UV 或三角面法线格式无效";
const LEGACY_MISSING: &str =
    "此旧表面缓存缺少法线投影所需的 UV 切线数据，请以原生 GLB 重新登记模型";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Request {
    pub(crate) normals: bool,
    pub(crate) format: Option<String>,
    pub(crate) review_source: Option<PathBuf>,
    #[serde(default)]
    pub(crate) preserved_surface: bool,
}

enum Tangents {
    Single(Vec<Vector>),
    Double(Vec<[f64; 3]>),
}

struct TangentFrames {
    axes: Tangents,
    handed: Vec<f32>,
}

pub struct RegisteredFillFrames {
    shading: Vec<Triangle>,
    gradients: Vec<Gradients>,
    tangent_frames: Option<TangentFrames>,
}

fn selected_records<'a, T: 'a>(rows: Vec<T>, flags: &'a [u8]) -> impl Iterator<Item = T> + 'a {
    rows.into_iter()
        .zip(flags)
        .filter_map(|(row, &valid)| (valid != 0).then_some(row))
}

fn tangent_geometry<T: Copy>(
    mesh: &MaterialMesh,
    texcoords: impl Iterator<Item = Uv<T>>,
    tangent: impl Fn([Vector; 2], Vector, Vector, Uv<T>) -> ([T; 3], f32),
) -> (Vec<Gradients>, Vec<[T; 3]>, Vec<f32>) {
    let mut gradient = Vec::with_capacity(mesh.target.len());
    let mut axes = Vec::with_capacity(mesh.target.len());
    let mut handed = Vec::with_capacity(mesh.target.len());
    for ((&triangle, &normal), uv) in mesh.target.iter().zip(&mesh.normals).zip(texcoords) {
        let (grad, edges, face) = gradients(triangle);
        let (axis, sign) = tangent(edges, face, normal, uv);
        gradient.push(grad);
        axes.push(axis);
        handed.push(sign);
    }
    (gradient, axes, handed)
}

impl RegisteredFillFrames {
    pub(crate) fn load(mesh: &MaterialMesh, request: Request) -> Result<Self> {
        let mut cache = CacheReader::open(&mesh.bundle.join("surfaces.npz"))?;
        let rows = Some(mesh.valid.len());
        let normal_shape = [rows, Some(3), Some(3)];
        let shading = match cache.array_format("shading_normals")? {
            (b'f', 4, _) => selected_records(
                cache.array::<Triangle>("shading_normals", &normal_shape, 1)?,
                &mesh.valid,
            )
            .collect(),
            (b'f', 8, _) => selected_records(
                cache.array::<[[f64; 3]; 3]>("shading_normals", &normal_shape, 1)?,
                &mesh.valid,
            )
            .map(|row| row.map(|corner| corner.map(|n| n as f32)))
            .collect(),
            _ => return Err(INVALID.into()),
        };
        if !request.normals {
            let gradients = mesh
                .target
                .iter()
                .copied()
                .map(|triangle| gradients(triangle).0)
                .collect();
            return Ok(Self {
                shading,
                gradients,
                tangent_frames: None,
            });
        }

        let shape = [rows, Some(3), Some(2)];
        let (gradients, axes, handed) = if cache.has_array("uv") {
            match cache.array_format("uv")? {
                (b'f', 4, _) => {
                    let uv = cache.array::<Uv<f32>>("uv", &shape, 1)?;
                    let (grad, axes, handed) =
                        tangent_geometry(mesh, selected_records(uv, &mesh.valid), tangent_frame32);
                    (grad, Tangents::Single(axes), handed)
                }
                (b'f', 8, _) => {
                    let uv = cache.array::<Uv<f64>>("uv", &shape, 1)?;
                    let (grad, axes, handed) =
                        tangent_geometry(mesh, selected_records(uv, &mesh.valid), tangent_frame64);
                    (grad, Tangents::Double(axes), handed)
                }
                _ => return Err(INVALID.into()),
            }
        } else {
            // Older native caches kept per-instance polygon IDs, so the same
            // GLB can supply its authored UV even after a modeling replay.
            let path = request
                .review_source
                .filter(|_| request.format.as_deref() == Some("glb") && !request.preserved_surface)
                .ok_or(LEGACY_MISSING)?;
            let narrow = |indices: &FaceIndices| {
                indices.iter().map(|index| index as i32).collect::<Vec<_>>()
            };
            let uv = legacy_face_uv(
                &fs::read(path)?,
                &narrow(&mesh.objects),
                &narrow(&mesh.polygons),
            )?;
            let (grad, axes, handed) = tangent_geometry(mesh, uv.into_iter(), tangent_frame32);
            (grad, Tangents::Single(axes), handed)
        };
        Ok(Self {
            shading,
            gradients,
            tangent_frames: Some(TangentFrames { axes, handed }),
        })
    }

    pub(crate) fn view(&self) -> FillFramesView {
        let (tangents, handed, wide_tangents) = match &self.tangent_frames {
            Some(TangentFrames {
                axes: Tangents::Single(axes),
                handed,
            }) => (axes.as_ptr().cast(), handed.as_ptr(), false),
            Some(TangentFrames {
                axes: Tangents::Double(axes),
                handed,
            }) => (axes.as_ptr().cast(), handed.as_ptr(), true),
            None => (std::ptr::null(), std::ptr::null(), false),
        };
        FillFramesView {
            shading: self.shading.as_ptr(),
            gradients: self.gradients.as_ptr(),
            tangents,
            handed,
            count: self.shading.len(),
            wide_tangents,
        }
    }
}

#[repr(C)]
pub struct FillFramesView {
    pub(crate) shading: *const Triangle,
    pub(crate) gradients: *const Gradients,
    pub(crate) tangents: *const u8,
    pub(crate) handed: *const f32,
    pub(crate) count: usize,
    pub(crate) wide_tangents: bool,
}

/// # Safety
/// The mesh is a live native handle. Input bytes are readable, and view and
/// the error buffer are writable. Returned arrays borrow the result handle.
#[no_mangle]
pub unsafe extern "C" fn arachne_load_registered_fill_frames_v1(
    mesh: &MaterialMesh,
    request: *const u8,
    length: usize,
    view: &mut FillFramesView,
    error: *mut u8,
    capacity: usize,
) -> *mut RegisteredFillFrames {
    let load = || -> Result<RegisteredFillFrames> {
        let input = unsafe { std::slice::from_raw_parts(request, length) };
        RegisteredFillFrames::load(mesh, serde_json::from_slice(input)?)
    };
    let frames = match load() {
        Ok(frames) => Box::new(frames),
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
    *view = frames.view();
    Box::into_raw(frames)
}

/// # Safety
/// The handle was returned by a successful load and no borrowed views remain.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_registered_fill_frames_v1(frames: *mut RegisteredFillFrames) {
    drop(unsafe { Box::from_raw(frames) });
}
