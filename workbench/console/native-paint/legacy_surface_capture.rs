//! Turn Blender's captured world-space faces into the native atlas and guide inputs.

use crate::{
    glb_surface_cache::{read_json, write_json},
    legacy_visibility::{project_faces, LegacyView, RayQuery},
    projection_scope::{protect, Exclusions, Scope},
    registration_cache::{write_error, write_npz_with_options, NumericArray},
};
use indexmap::IndexMap;
use serde::{de::IgnoredAny, Deserialize};
use serde_json::json;
use std::{
    ffi::{c_char, c_void, CStr},
    fs,
    path::PathBuf,
    slice::from_raw_parts,
    time::Instant,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
struct Capture {
    folder: PathBuf,
    blender: String,
    objects: Vec<String>,
    materials: Vec<String>,
    handles: Vec<usize>,
    excluded_triangles: usize,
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

#[repr(C)]
pub struct CapturedFaces {
    positions: *const c_void,
    shading: *const [f64; 3],
    normals: *const c_void,
    uv: *const f32,
    uv_valid: *const u8,
    polygons: *const i32,
    objects: *const i32,
    materials: *const c_void,
    count: usize,
}

/// # Safety
/// Request is null-terminated UTF-8. All face buffers are readable and aligned
/// for count faces. Projections use f32 positions and normals and i16 materials.
/// Guides use f64 positions and normals and i32 materials, with f64 shading.
/// The callback may only borrow its ray and hit parameters for a single call.
/// The error buffer is writable for capacity bytes and is disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_write_blender_surface_capture_v1(
    request: *const c_char,
    faces: &CapturedFaces,
    query: Option<RayQuery>,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let start = Instant::now();
    let write = (|| -> Result<()> {
        let capture: Capture =
            serde_json::from_slice(unsafe { CStr::from_ptr(request) }.to_bytes())?;
        let config = fs::read(capture.folder.join("resolved_config.json"))?;
        let scope = Scope {
            objects: capture.objects.clone(),
            materials: capture.materials.clone(),
            exclusions: serde_json::from_slice::<Exclusions>(&config)?,
        };
        let count = faces.count;
        let (uv, objects, polygons) = unsafe {
            (
                from_raw_parts(faces.uv, count * 6),
                from_raw_parts(faces.objects, count),
                from_raw_parts(faces.polygons, count),
            )
        };
        let mut protected = vec![0; count];
        let uv_shape = [count, 3, 2];
        let face_shape = [count];
        let triangle_shape = [count, 3, 3];
        let normal_shape = [count, 3];
        let uv = NumericArray::new(uv, &uv_shape);
        if let Some(query) = query {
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
            let (positions, normals, materials) = unsafe {
                (
                    from_raw_parts(faces.positions.cast::<[[f32; 3]; 3]>(), count),
                    from_raw_parts(faces.normals.cast::<[f32; 3]>(), count),
                    from_raw_parts(faces.materials.cast::<i16>(), count),
                )
            };
            protect(scope, positions, objects, materials, &mut protected, true)?;
            let visibility = project_faces(
                positions,
                normals,
                &protected,
                objects,
                polygons,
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
                    NumericArray::new(positions.as_flattened().as_flattened(), &triangle_shape),
                ),
                ("uv", uv),
                (
                    "normals",
                    NumericArray::new(normals.as_flattened(), &normal_shape),
                ),
                ("objects", NumericArray::new(objects, &face_shape)),
                ("mat", NumericArray::new(materials, &face_shape)),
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
                    "blender": capture.blender, "objects": capture.objects.len(), "triangles": count,
                    "out_of_tile_triangles": capture.excluded_triangles, "min_projection_cos": settings.min_projection_cos,
                    "normal_policy": settings.normal_policy, "overlap_policy": settings.overlap_policy,
                    "materials": capture.materials, "view_names": names,
                    "seconds": capture.elapsed + start.elapsed().as_secs_f64(),
                }),
            )?;
        } else {
            let settings: GuideSettings = serde_json::from_slice(&config)?;
            let (positions, shading, normals, materials, valid) = unsafe {
                (
                    from_raw_parts(faces.positions.cast::<[[f64; 3]; 3]>(), count),
                    from_raw_parts(faces.shading, count * 3),
                    from_raw_parts(faces.normals.cast::<[f64; 3]>(), count),
                    from_raw_parts(faces.materials.cast::<i32>(), count),
                    from_raw_parts(faces.uv_valid, count),
                )
            };
            protect(scope, positions, objects, materials, &mut protected, false)?;
            let entries = [
                (
                    "positions",
                    NumericArray::new(positions.as_flattened().as_flattened(), &triangle_shape),
                ),
                (
                    "shading_normals",
                    NumericArray::new(shading.as_flattened(), &triangle_shape),
                ),
                (
                    "polygon_normals",
                    NumericArray::new(normals.as_flattened(), &normal_shape),
                ),
                ("object_ids", NumericArray::new(objects, &face_shape)),
                ("polygon_ids", NumericArray::new(polygons, &face_shape)),
                ("protected", NumericArray::flags(&protected, &face_shape)),
                ("uv_valid", NumericArray::flags(valid, &face_shape)),
                ("uv", uv),
            ];
            write_npz_with_options(
                &capture.folder.join("surfaces.npz"),
                entries.into_iter().map(Ok),
                true,
            )?;
            write_json(
                &capture.folder.join("guide-input.json"),
                json!({
                    "blender": capture.blender, "resolution": settings.resolution, "objects": capture.objects,
                    "triangles": count,
                }),
            )?;
        }
        Ok(())
    })();
    write_error(write, error, capacity)
}
