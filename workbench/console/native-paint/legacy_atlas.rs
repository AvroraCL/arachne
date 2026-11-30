//! Build legacy projection and UV caches from Blender's original face order and visibility.

use crate::glb_registration::{field, set, Object};
use crate::glb_surface_cache::{member, read_json, stage, write_json};
use crate::legacy_viewport::LegacyUvStreams;
use crate::registration_atlas::{rasterize_legacy, LegacyFace};
use crate::registration_cache::{read_atlas_flags, write_npz, CacheReader, NumericArray};
use crate::registration_topology::{choose_views, legacy_edges};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::time::Instant;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
struct Settings {
    resolution: usize,
    overlap_policy: String,
    mode: String,
    angle_margin: f32,
    mapping_materials: Option<Vec<String>>,
}

#[derive(Serialize)]
struct Material {
    name: String,
    file: String,
    #[serde(skip)]
    slot: usize,
}

fn mapping_materials(names: Vec<String>, selected: Option<&[String]>) -> Result<Vec<Material>> {
    if selected.is_some_and(|selection| {
        selection.is_empty() || selection.iter().any(|name| !names.contains(name))
    }) {
        return Err("指定的映射材质不存在".into());
    }
    Ok(names
        .into_iter()
        .enumerate()
        .filter(|(_, name)| selected.is_none_or(|selection| selection.contains(name)))
        .map(|(slot, name)| {
            let safe: String = name
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                        c
                    } else {
                        '_'
                    }
                })
                .collect();
            let safe = if safe.is_empty() { "none" } else { &safe };
            Material {
                name,
                file: format!("{slot:02}_{safe}"),
                slot,
            }
        })
        .collect())
}

pub fn build_legacy_atlases(cache: &Path, baseline: Option<(&str, &Path, &str)>) -> Result<()> {
    let start = Instant::now();
    stage("计算投影邻接与 UV 接缝")?;
    let report_path = cache.join("geometry-input.json");
    let mut report: Object = read_json(&report_path)?;
    let streams = LegacyUvStreams::new(cache, "original");
    let uv_digest = streams.verify("生成映射期间原 UV 发生变化")?;
    if baseline.is_some_and(|(_, _, expected)| expected != uv_digest) {
        return Err("重建映射与登记模型的原 UV 不一致".into());
    }
    LegacyUvStreams::fill_report(&mut report, &uv_digest)?;
    let extraction: f64 = field(&report, "seconds")?.ok_or("旧表面缓存缺少提取耗时")?;
    let settings: Settings = read_json(&cache.join("resolved_config.json"))?;
    let count: usize = field(&report, "triangles")?.ok_or("旧表面缓存缺少面数")?;
    let materials = mapping_materials(
        field(&report, "materials")?.ok_or("旧表面缓存缺少材质")?,
        settings.mapping_materials.as_deref(),
    )?;
    set(&mut report, "materials", &materials)?;
    let views = field::<Vec<String>>(&report, "view_names")?
        .ok_or("旧表面缓存缺少投影视图")?
        .len();
    let size = settings.resolution;
    if size == 0
        || size.checked_mul(size).is_none()
        || i32::try_from(count).is_err()
        || !(1..=i16::MAX as usize + 1).contains(&views)
    {
        return Err("旧表面缓存的尺寸、面数或视图数量无效".into());
    }
    if let Some((target, _, _)) = baseline {
        if !materials.iter().any(|material| material.name == target) {
            return Err("重建的旧表面没有目标材质".into());
        }
    }
    let input_file = cache.join("atlas-input.npz");
    let mut input = CacheReader::open(&input_file)?;
    let positions =
        input.array::<[[f32; 3]; 3]>("positions", &[Some(count), Some(3), Some(3)], 1)?;
    let uv = input.array::<[[f32; 2]; 3]>("uv", &[Some(count), Some(3), Some(2)], 1)?;
    let one = [Some(count)];
    let view_shape = [Some(count), Some(views)];
    let material_ids = input.array::<i16>("mat", &one, 1)?;
    let protected = input.array::<u8>("projection_excluded", &one, 1)?;
    set(
        &mut report,
        "projection_excluded_faces",
        protected.iter().filter(|&&flag| flag != 0).count(),
    )?;
    let normals = input.array::<[f32; 3]>("normals", &[Some(count), Some(3)], 1)?;
    let objects = input.array::<i32>("objects", &one, 1)?;
    let edges = legacy_edges(&positions, &uv, &normals, &objects, &material_ids);
    drop((normals, objects));
    let centers = input.array::<f32>("centers", &[Some(count), Some(3)], 1)?;
    let scores = input.array::<f32>("scores", &view_shape, 1)?;
    let candidates = input.array::<u8>("candidates", &view_shape, 1)?;
    let partial = input.array::<u8>("partial", &view_shape, 1)?;
    drop(input);
    let mut choices = vec![-1; count];
    if !choose_views(
        &scores,
        &candidates,
        views,
        &edges.pairs,
        settings.mode == "adjacency",
        settings.angle_margin,
        &mut choices,
    ) {
        return Err("无法根据旧表面的相邻面选择投影视图".into());
    }
    let mapping = cache.join("mapping");
    fs::create_dir(&mapping)?;
    let edge_count = edges.pairs.len();
    write_npz(
        &mapping.join("edges.npz"),
        [
            (
                "faces",
                NumericArray::new(edges.pairs.as_flattened(), &[edge_count, 2]),
            ),
            (
                "xyz",
                NumericArray::new(edges.xyz.as_flattened().as_flattened(), &[edge_count, 2, 3]),
            ),
            (
                "uv",
                NumericArray::new(edges.uv.as_flattened().as_flattened(), &[edge_count, 4, 2]),
            ),
            ("seam", NumericArray::new(&edges.seams, &[edge_count])),
        ]
        .into_iter()
        .map(Ok),
    )?;
    write_npz(
        &mapping.join("faces.npz"),
        [
            (
                "candidates",
                NumericArray::new(&candidates, &[count, views]),
            ),
            ("partial", NumericArray::new(&partial, &[count, views])),
            ("scores", NumericArray::new(&scores, &[count, views])),
            ("choice", NumericArray::new(&choices, &[count])),
            (
                "projection_excluded",
                NumericArray::new(&protected, &[count]),
            ),
            ("centers", NumericArray::new(&centers, &[count, 3])),
            ("mat", NumericArray::new(&material_ids, &[count])),
        ]
        .into_iter()
        .map(Ok),
    )?;
    set(&mut report, "adjacent_edges", edge_count)?;
    set(
        &mut report,
        "uv_seam_edges",
        edges.seams.iter().filter(|&&value| value != 0).count(),
    )?;
    set(&mut report, "nonmanifold_edges_skipped", edges.nonmanifold)?;
    set(
        &mut report,
        "visible_faces",
        choices.iter().filter(|&&view| view >= 0).count(),
    )?;
    set(
        &mut report,
        "projection_excluded_selected_faces",
        protected
            .iter()
            .zip(&choices)
            .filter(|&(&flag, &view)| flag != 0 && view >= 0)
            .count(),
    )?;
    set(
        &mut report,
        "partial_occlusion_candidate_faces",
        partial
            .chunks_exact(views)
            .filter(|row| row.iter().any(|&flag| flag != 0))
            .count(),
    )?;
    drop((edges, candidates, centers, scores));
    let recover = settings.overlap_policy == "unique_visible";
    let visible = if recover {
        choices
            .into_iter()
            .enumerate()
            .map(|(face, view)| (view >= 0).then(|| partial[face * views + view as usize] != 0))
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    let shape = [size, size];
    let xyz_shape = [size, size, 3];
    drop(partial);
    stage("栅格化原 UV")?;
    for material in &materials {
        let faces = material_ids
            .iter()
            .enumerate()
            .filter(|&(_, &id)| usize::try_from(id).ok() == Some(material.slot))
            .map(|(face, _)| LegacyFace {
                id: face as i32,
                points: positions[face],
                uv: uv[face],
                protected: protected[face] != 0,
                visible: visible.get(face).copied().flatten(),
            });
        let (mut atlas, visibility) = rasterize_legacy(faces, size, recover);
        if let Some((_, file, _)) = baseline.filter(|(name, _, _)| *name == material.name) {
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
    fs::remove_file(report_path)?;
    streams.remove()?;
    let seconds = extraction + start.elapsed().as_secs_f64();
    set(&mut report, "seconds", (seconds * 100.0).round() / 100.0)?;
    write_json(&cache.join("geometry_report.json"), report)?;
    Ok(())
}
