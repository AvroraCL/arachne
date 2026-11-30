//! Projection protection for Blender's registered world-space faces.

use crate::registration_cache::write_error;
use crate::registration_surface::ProtectionRegion;
use serde::Deserialize;
use std::collections::{BTreeSet, HashSet};
use std::ffi::{c_char, c_void, CStr};
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Triangle<T> = [[T; 3]; 3];

#[derive(Deserialize)]
struct Region {
    objects: Option<HashSet<String>>,
    min: [f64; 3],
    max: [f64; 3],
}

#[derive(Deserialize)]
struct Scope {
    objects: Vec<String>,
    materials: Vec<String>,
    #[serde(default)]
    projection_exclude_objects: HashSet<String>,
    #[serde(default)]
    projection_exclude_materials: HashSet<String>,
    #[serde(default)]
    projection_exclude_regions: Vec<Region>,
}

fn validate_names<'a>(
    names: &[String],
    references: impl Iterator<Item = &'a String>,
    kind: &str,
) -> Result<()> {
    let names: HashSet<_> = names.iter().collect();
    let missing: BTreeSet<_> = references.filter(|name| !names.contains(name)).collect();
    if !missing.is_empty() {
        let missing: Vec<_> = missing.into_iter().map(String::as_str).collect();
        return Err(format!("投影保护引用了不存在的{kind}：{}", missing.join("、")).into());
    }
    Ok(())
}

fn protect<T: Copy + Into<f64>>(
    scope: Scope,
    points: &[Triangle<T>],
    object_ids: &[i32],
    material_ids: &[i32],
    out: &mut [u8],
    single: bool,
) -> Result<()> {
    validate_names(
        &scope.objects,
        scope.projection_exclude_objects.iter().chain(
            scope
                .projection_exclude_regions
                .iter()
                .filter_map(|region| region.objects.as_ref())
                .flatten(),
        ),
        "物体",
    )?;
    validate_names(
        &scope.materials,
        scope.projection_exclude_materials.iter(),
        "材质",
    )?;
    let bounds = |bounds: [f64; 3]| {
        // In the old atlas extractor NumPy compared float32 coordinates with
        // bounds rounded to float32. The guide extractor used float64 bounds.
        if single {
            bounds.map(|value| f64::from(value as f32))
        } else {
            bounds
        }
    };
    let objects: Vec<_> = scope
        .objects
        .iter()
        .map(|name| {
            let regions = scope
                .projection_exclude_regions
                .iter()
                .filter(|region| {
                    region
                        .objects
                        .as_ref()
                        .is_none_or(|names| names.is_empty() || names.contains(name))
                })
                .map(|region| ProtectionRegion {
                    low: bounds(region.min),
                    high: bounds(region.max),
                })
                .collect::<Vec<_>>();
            (scope.projection_exclude_objects.contains(name), regions)
        })
        .collect();
    let materials: Vec<_> = scope
        .materials
        .iter()
        .map(|name| scope.projection_exclude_materials.contains(name))
        .collect();
    for (((&face, &object), &material), flag) in
        points.iter().zip(object_ids).zip(material_ids).zip(out)
    {
        let (whole, regions) = objects
            .get(object as usize)
            .ok_or("投影面引用了无效的物体编号")?;
        let protected_material = if material == -1 {
            false
        } else {
            *materials
                .get(material as usize)
                .ok_or("投影面引用了无效的材质编号")?
        };
        *flag = u8::from(
            *whole
                || protected_material
                || regions
                    .iter()
                    .any(|region| region.overlaps(face.map(|point| point.map(Into::into)))),
        );
    }
    Ok(())
}

/// Compute one mask over the triangle order supplied by the Blender adapter.
///
/// # Safety
/// Scope is a null-terminated UTF-8 JSON object. Positions are packed triangles
/// of f32 when single is true, f64 otherwise. Every array has count entries.
/// The initialized output and error buffers are writable and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_projection_scope_v1(
    scope: *const c_char,
    positions: *const c_void,
    single: bool,
    objects: *const i32,
    materials: *const i32,
    count: usize,
    out: *mut u8,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let result = (|| {
        let scope: Scope = serde_json::from_slice(unsafe { CStr::from_ptr(scope) }.to_bytes())?;
        let (objects, materials, out) = unsafe {
            (
                from_raw_parts(objects, count),
                from_raw_parts(materials, count),
                from_raw_parts_mut(out, count),
            )
        };
        if single {
            protect(
                scope,
                unsafe { from_raw_parts(positions.cast::<Triangle<f32>>(), count) },
                objects,
                materials,
                out,
                true,
            )
        } else {
            protect(
                scope,
                unsafe { from_raw_parts(positions.cast::<Triangle<f64>>(), count) },
                objects,
                materials,
                out,
                false,
            )
        }
    })();
    write_error(result, error, capacity)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whole_objects_materials_and_touching_regions_share_the_mask() {
        let scope = || {
            serde_json::from_str(r#"{
            "objects":["盖板","壳体","边界"],"materials":["漆层","金属"],"projection_exclude_objects":["盖板"],
            "projection_exclude_materials":["金属"],
            "projection_exclude_regions":[{"objects":["边界"],"min":[0.100000002,0,0],"max":[2,2,2]}]
        }"#).unwrap()
        };
        let face = [[0.1_f32, 0., 0.], [0., 0., 0.], [0., 1., 0.]];
        let mut flags = [0; 5];
        protect(
            scope(),
            &[face; 5],
            &[0, 1, 1, 2, 1],
            &[-1, 1, 0, -1, -1],
            &mut flags,
            true,
        )
        .unwrap();
        assert_eq!(flags, [1, 1, 0, 1, 0]);
        let promoted = face.map(|point| point.map(f64::from));
        protect(scope(), &[promoted], &[2], &[-1], &mut flags[..1], false).unwrap();
        assert_eq!(flags[0], 0);
        assert!(protect(scope(), &[face], &[3], &[-1], &mut flags[..1], true).is_err());
    }
}
