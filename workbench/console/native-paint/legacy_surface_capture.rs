//! Turn Blender's captured mesh buffers into the native atlas and guide inputs.

use crate::{
    glb_surface_cache::{read_json, write_json},
    legacy_blender_surface::{collect_scene, MeshSource, ReadMesh},
    legacy_visibility::{project_faces, LegacyView, RayQuery},
    projection_scope::{protect, Exclusions, Scope},
    registration_cache::{write_error, write_npz_with_options, NumericArray},
};
use indexmap::IndexMap;
use serde::{de::IgnoredAny, Deserialize};
use serde_json::json;
use std::{
    ffi::{c_char, CStr},
    fs,
    path::PathBuf,
    time::Instant,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
struct Capture {
    folder: PathBuf,
    blender: String,
    meshes: Vec<MeshSource>,
    handles: Vec<usize>,
    elapsed: f64,
}

#[derive(Deserialize)]
struct GuideSettings {
    resolution: usize,
}

#[derive(Deserialize)]
struct ProjectionSettings {
    camera_file: PathBuf,
    designs: IndexMap<String, IgnoredAny>,
    normal_policy: String,
    overlap_policy: String,
    #[serde(default)]
    min_projection_cos: f64,
    ray_epsilon: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct Cameras {
    center: [f32; 3],
    views: IndexMap<String, LegacyView>,
}

/// # Safety
/// Request is null-terminated UTF-8. On success the mesh reader initializes
/// its output descriptor. Its nonempty buffers are aligned, initialized, and
/// remain live up to the next reader call or until this function returns.
/// The positions and normals are writable and disjoint from the other buffers.
/// A call with a null descriptor releases the previous buffers.
/// The ray callback may only borrow its parameters for a single call.
/// The error buffer is writable for capacity bytes and is disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_write_blender_surface_capture_v3(
    request: *const c_char,
    read: ReadMesh,
    query: Option<RayQuery>,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let start = Instant::now();
    let write = (|| -> Result<()> {
        let capture: Capture =
            serde_json::from_slice(unsafe { CStr::from_ptr(request) }.to_bytes())?;
        let config = fs::read(capture.folder.join("resolved_config.json"))?;
        let objects: Vec<_> = capture
            .meshes
            .iter()
            .map(|mesh| mesh.name.clone())
            .collect();
        let scope = |materials: &[&str]| -> Result<Scope> {
            Ok(Scope {
                objects: objects.clone(),
                materials: materials.iter().map(|name| (*name).into()).collect(),
                exclusions: serde_json::from_slice::<Exclusions>(&config)?,
            })
        };
        if let Some(query) = query {
            let captured = unsafe { collect_scene::<f32, i16>(&capture.meshes, read, false) }?;
            let faces = captured.faces;
            let count = faces.positions.len();
            let mut protected = vec![0; count];
            let face_shape = [count];
            let triangle_shape = [count, 3, 3];
            let normal_shape = [count, 3];
            let uv_shape = [count, 3, 2];
            let settings: ProjectionSettings = serde_json::from_slice(&config)?;
            let cameras: Cameras = read_json(&settings.camera_file)?;
            let names: Vec<_> = settings.designs.keys().collect();
            let views: Vec<_> = names
                .iter()
                .map(|&name| cameras.views.get(name).copied().ok_or("缺少投影相机"))
                .collect::<std::result::Result<_, _>>()?;
            let epsilon = match settings.ray_epsilon {
                None => 1e-4,
                Some(serde_json::Value::String(raw)) => raw.parse()?,
                Some(raw) => raw.as_f64().ok_or("投影射线偏移无效")?,
            };
            protect(
                scope(&captured.materials)?,
                &faces.positions,
                &faces.objects,
                &faces.materials,
                &mut protected,
                true,
            )?;
            let visibility = project_faces(
                &faces.positions,
                &faces.normals,
                &protected,
                &faces.objects,
                &faces.polygons,
                &capture.handles,
                views,
                cameras.center,
                settings.min_projection_cos,
                epsilon as f32,
                query,
            )
            .ok_or("旧表面的投影采样尺寸无效或 Blender 射线查询失败")?;
            let view_shape = [count, names.len()];
            let entries = [
                (
                    "positions",
                    NumericArray::new(
                        faces.positions.as_flattened().as_flattened(),
                        &triangle_shape,
                    ),
                ),
                (
                    "uv",
                    NumericArray::new(faces.uv.as_flattened().as_flattened(), &uv_shape),
                ),
                (
                    "normals",
                    NumericArray::new(faces.normals.as_flattened(), &normal_shape),
                ),
                ("objects", NumericArray::new(&faces.objects, &face_shape)),
                ("mat", NumericArray::new(&faces.materials, &face_shape)),
                (
                    "centers",
                    NumericArray::new(visibility.centers.as_flattened(), &normal_shape),
                ),
                (
                    "candidates",
                    NumericArray::new(&visibility.candidates, &view_shape),
                ),
                (
                    "partial",
                    NumericArray::new(&visibility.partial, &view_shape),
                ),
                ("scores", NumericArray::new(&visibility.scores, &view_shape)),
                (
                    "projection_excluded",
                    NumericArray::new(&protected, &face_shape),
                ),
            ];
            write_npz_with_options(
                &capture.folder.join("atlas-input.npz"),
                entries.into_iter().map(Ok),
                false,
            )?;
            write_json(
                &capture.folder.join("geometry-input.json"),
                json!({
                    "blender": capture.blender, "objects": objects.len(), "triangles": count,
                    "out_of_tile_triangles": captured.excluded, "min_projection_cos": settings.min_projection_cos,
                    "normal_policy": settings.normal_policy, "overlap_policy": settings.overlap_policy,
                    "materials": captured.materials, "view_names": names,
                    "seconds": capture.elapsed + start.elapsed().as_secs_f64(),
                }),
            )?;
        } else {
            let captured = unsafe { collect_scene::<f64, i32>(&capture.meshes, read, true) }?;
            let faces = captured.faces;
            let count = faces.positions.len();
            let mut protected = vec![0; count];
            let face_shape = [count];
            let triangle_shape = [count, 3, 3];
            let normal_shape = [count, 3];
            let uv_shape = [count, 3, 2];
            let settings: GuideSettings = serde_json::from_slice(&config)?;
            protect(
                scope(&captured.materials)?,
                &faces.positions,
                &faces.objects,
                &faces.materials,
                &mut protected,
                false,
            )?;
            let entries = [
                (
                    "positions",
                    NumericArray::new(
                        faces.positions.as_flattened().as_flattened(),
                        &triangle_shape,
                    ),
                ),
                (
                    "shading_normals",
                    NumericArray::new(faces.shading.as_flattened().as_flattened(), &triangle_shape),
                ),
                (
                    "polygon_normals",
                    NumericArray::new(faces.normals.as_flattened(), &normal_shape),
                ),
                ("object_ids", NumericArray::new(&faces.objects, &face_shape)),
                (
                    "polygon_ids",
                    NumericArray::new(&faces.polygons, &face_shape),
                ),
                ("protected", NumericArray::flags(&protected, &face_shape)),
                (
                    "uv_valid",
                    NumericArray::flags(&faces.uv_valid, &face_shape),
                ),
                (
                    "uv",
                    NumericArray::new(faces.uv.as_flattened().as_flattened(), &uv_shape),
                ),
            ];
            write_npz_with_options(
                &capture.folder.join("surfaces.npz"),
                entries.into_iter().map(Ok),
                true,
            )?;
            write_json(
                &capture.folder.join("guide-input.json"),
                json!({
                    "blender": capture.blender, "resolution": settings.resolution, "objects": objects,
                    "triangles": count,
                }),
            )?;
        }
        Ok(())
    })();
    write_error(write, error, capacity)
}
