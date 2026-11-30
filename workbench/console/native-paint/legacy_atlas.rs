//! Build a legacy UV atlas from Blender's original face order and visibility.

use crate::glb_surface_cache::{member, read_json, stage};
use crate::registration_atlas::{rasterize_legacy, LegacyFace};
use crate::registration_cache::{read_atlas_flags, write_npz, CacheReader, NumericArray};
use serde::Deserialize;
use std::fs;
use std::path::Path;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
struct Settings {
    resolution: usize,
    overlap_policy: String,
}

#[derive(Deserialize)]
struct Report {
    triangles: usize,
    materials: Vec<Material>,
    view_names: Vec<String>,
}

#[derive(Deserialize)]
struct Material {
    name: String,
    file: String,
}

pub fn build_legacy_atlases(cache: &Path, baseline: Option<(&str, &Path)>) -> Result<()> {
    stage("栅格化原 UV")?;
    let report: Report = read_json(&cache.join("geometry_report.json"))?;
    let settings: Settings = read_json(&cache.join("resolved_config.json"))?;
    let (count, size, views) = (
        report.triangles,
        settings.resolution,
        report.view_names.len(),
    );
    if size == 0 || size.checked_mul(size).is_none() || i32::try_from(count).is_err() {
        return Err("旧表面缓存的尺寸或面数无效".into());
    }
    if let Some((target, _)) = baseline {
        if !report
            .materials
            .iter()
            .any(|material| material.name == target)
        {
            return Err("重建的旧表面没有目标材质".into());
        }
    }
    let input_file = cache.join("atlas-input.npz");
    let mut input = CacheReader::open(&input_file)?;
    let positions =
        input.array::<[[f32; 3]; 3]>("positions", &[Some(count), Some(3), Some(3)], 1)?;
    let uv = input.array::<[[f32; 2]; 3]>("uv", &[Some(count), Some(3), Some(2)], 1)?;
    let slots = input.array::<i32>("slots", &[Some(report.materials.len())], 1)?;
    drop(input);
    let mapping = cache.join("mapping");
    let mut faces = CacheReader::open(&mapping.join("faces.npz"))?;
    let material_ids = faces.array::<i16>("mat", &[Some(count)], 1)?;
    let protected = faces.array::<u8>("projection_excluded", &[Some(count)], 1)?;
    let recover = settings.overlap_policy == "unique_visible";
    let visible = if recover {
        let choice = faces.array::<i16>("choice", &[Some(count)], 1)?;
        let partial = faces.array::<u8>("partial", &[Some(count), Some(views)], 1)?;
        choice
            .into_iter()
            .enumerate()
            .map(|(face, view)| {
                let Ok(view) = usize::try_from(view) else {
                    return Ok(None);
                };
                if view >= views {
                    return Err("旧表面的投影视角无效");
                }
                Ok(Some(partial[face * views + view] != 0))
            })
            .collect::<std::result::Result<Vec<_>, _>>()?
    } else {
        Vec::new()
    };
    let shape = [size, size];
    let xyz_shape = [size, size, 3];
    for (material, slot) in report.materials.iter().zip(slots) {
        let faces = material_ids
            .iter()
            .enumerate()
            .filter(|&(_, &id)| i32::from(id) == slot)
            .map(|(face, _)| LegacyFace {
                id: face as i32,
                points: positions[face],
                uv: uv[face],
                protected: protected[face] != 0,
                visible: visible.get(face).copied().flatten(),
            });
        let (mut atlas, visibility) = rasterize_legacy(faces, size, recover);
        if let Some((_, file)) = baseline.filter(|(name, _)| *name == material.name) {
            let [protected, collision] = read_atlas_flags(file, size)?;
            // The old flags remain protective, but must not change which texels
            // were classified as overlaps by this rebuild's visibility pass.
            for (current, old) in [
                (&mut atlas.protected, protected),
                (&mut atlas.collision, collision),
            ] {
                for (value, previous) in current.iter_mut().zip(old) {
                    *value = (*value).max(previous);
                }
            }
        }
        println!(
            "raster {} occupied {} overlap {}",
            material.name,
            atlas.owner.iter().filter(|&&owner| owner >= 0).count(),
            atlas.collision.iter().filter(|&&flag| flag != 0).count()
        );
        let mut arrays = vec![
            ("owner", NumericArray::new(&atlas.owner, &shape)),
            (
                "xyz",
                NumericArray::new(atlas.xyz.as_flattened(), &xyz_shape),
            ),
            ("collision", NumericArray::new(&atlas.collision, &shape)),
            ("protected", NumericArray::new(&atlas.protected, &shape)),
        ];
        if let Some(flags) = &visibility {
            arrays.extend([
                (
                    "visible_conflict",
                    NumericArray::new(&flags.conflict, &shape),
                ),
                (
                    "visible_uncertain",
                    NumericArray::new(&flags.uncertain, &shape),
                ),
            ]);
        }
        write_npz(
            &mapping.join(format!("{}.npz", member(&material.file)?)),
            arrays.into_iter().map(Ok),
        )?;
    }
    fs::remove_file(input_file)?;
    Ok(())
}
