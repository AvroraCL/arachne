//! Generate the old-format sample and publish its verified project and viewport.

use crate::{
    demo_glb::{demo_uv, COVER, FACES, HOUSING},
    file_hash::file_sha256,
    glb_surface_cache::{collect_hashes, read_json, write_json, StageDir},
    release_demo::{
        copy_directory, finish_project_install, publish_directory, stage_directory, Source,
        LEGACY_ID,
    },
    workspace_paths::Layout,
};
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs, path::Path};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const MATERIAL: &str = "f_16xl";

fn box_mesh(name: &str, [[x, y, z], [mx, my, mz]]: [[f64; 3]; 2], first_uv: usize) -> Value {
    json!({
        "name": name,
        "vertices": [[x,y,z],[mx,y,z],[mx,my,z],[x,my,z],[x,y,mz],[mx,y,mz],[mx,my,mz],[x,my,mz]],
        "faces": FACES,
        "uv": (first_uv..first_uv + FACES.len()).flat_map(demo_uv).collect::<Vec<_>>(),
    })
}

fn projection_config(model: &Path, cameras: &Path, image: &Path) -> Value {
    json!({
        "model": model, "camera_file": cameras, "resolution": 4096, "uv_layer": "active",
        "normal_policy": "as_is", "exclude_contains": [], "projection_exclude_objects": ["Cover"],
        "projection_exclude_regions": [], "projection_exclude_materials": [], "min_projection_cos": 0.2,
        "guide": {"facing_power": 3}, "designs": {"top": {"image": image, "flip_u": false, "flip_v": false}},
        "mode": "baseline", "angle_margin": 0.08, "overlap_policy": "strict", "grazing_cos": 0.2,
    })
}

fn build(
    console: &Path,
    destination: &Path,
    updated: &str,
    blender: &mut impl FnMut(&Path, &Path, &[&str]) -> Result<()>,
    check_alive: &impl Fn() -> Result<()>,
) -> Result<()> {
    let stage = StageDir::create(console, ".demo-staging-")?;
    let folder = &stage.0;
    let recipe = folder.join("scene.json");
    write_json(
        &recipe,
        json!({
            "material": MATERIAL, "baseColor": [0.18,0.22,0.27,1], "roughness": 0.46,
            "baseImage": {"size": 32, "color": [0.27,0.31,0.37,1]},
            "worldColor": [0.32,0.36,0.42,1], "light": {"energy": 850, "size": 6, "location": [0,-2,5]},
            "meshes": [box_mesh("Housing", HOUSING, 0), box_mesh("Cover", COVER, 6)],
        }),
    )?;
    blender(&console.join("scripts/generate-demo.py"), &recipe, &[])?;
    fs::remove_file(recipe)?;

    let guides = folder.join("guides");
    let cache = folder.join("cache");
    fs::create_dir(&guides)?;
    fs::create_dir(&cache)?;
    write_json(
        &guides.join("cameras.json"),
        json!({
            "center": [0,0,0], "views": {"top": {"right":[1,0,0], "up":[0,1,0], "dir":[0,0,1],
                "span":6, "cam_loc":[0,0,12]}}
        }),
    )?;
    let model = folder.join("demo.blend");
    let mut config = projection_config(
        &model,
        &guides.join("cameras.json"),
        &folder.join("base.png"),
    );
    write_json(&cache.join("resolved_config.json"), &config)?;
    config["resolution"] = json!(512);
    write_json(&guides.join("resolved_config.json"), &config)?;
    let capture = console.join("blender_mesh.py");
    blender(&capture, &guides, &["guides"])?;
    crate::build_legacy_guides(&guides)?;
    blender(&capture, &cache, &["projection"])?;
    crate::build_legacy_atlases(&cache, None)?;
    let guide: Value = read_json(&guides.join("report.json"))?;
    let geometry: Value = read_json(&cache.join("geometry_report.json"))?;
    if guide["uv_unchanged"] != true
        || geometry["uv_unchanged"] != true
        || guide["uv_before_sha256"] != geometry["uv_before_sha256"]
        || geometry["visible_faces"].as_u64().unwrap_or(0) == 0
        || guide["views"]["top"]["receiver_hint_pixels"]
            .as_u64()
            .unwrap_or(0)
            == 0
        || guide["views"]["top"]["protected_visible_pixels"]
            .as_u64()
            .unwrap_or(0)
            == 0
    {
        return Err("示例模型 UV 或投影验证失败".into());
    }
    let viewport = folder.join("viewport-export");
    fs::create_dir(&viewport)?;
    let request = viewport.join("input.json");
    write_json(
        &request,
        json!({
            "source": model, "sourceSha256": file_sha256(&model)?, "material": MATERIAL,
            "out": viewport, "destination": folder.join("viewport"),
        }),
    )?;
    blender(&console.join("viewport_export.py"), &request, &[])?;
    crate::finish_legacy_viewport(&request)?;
    fs::remove_dir_all(viewport)?;

    let portable = |name: &str| format!("arachne-package:/workbench/console/.demo/{name}");
    let mut registered = projection_config(
        Path::new(&portable("demo.blend")),
        Path::new(&portable("guides/cameras.json")),
        Path::new(&portable("base.png")),
    );
    write_json(&cache.join("resolved_config.json"), &registered)?;
    registered["resolution"] = json!(512);
    write_json(&guides.join("resolved_config.json"), &registered)?;

    let mut files = BTreeMap::new();
    collect_hashes(folder, &cache.join("mapping"), &mut files)?;
    for name in [
        "demo.blend",
        "base.png",
        "guides/cameras.json",
        "guides/surfaces.npz",
        "guides/resolved_config.json",
        "guides/top/raster.npz",
        "guides/top/receiver.png",
        "guides/top/protected.png",
        "guides/top/silhouette.png",
        "guides/top/facing.png",
        "cache/geometry_report.json",
        "cache/resolved_config.json",
    ] {
        files.insert(name.into(), file_sha256(&folder.join(name))?);
    }
    let files: BTreeMap<_, _> = files
        .into_iter()
        .map(|(name, hash)| (portable(&name), hash))
        .collect();
    write_json(
        &folder.join("project.json"),
        json!({
            "id": LEGACY_ID, "schemaVersion": 1, "workflowType": "pbr_paint",
            "name": "示例模型 · PBR 涂装", "revision": 0, "updated": updated,
            "canvas": {"width": 4096, "height": 4096}, "layers": [], "assets": {}, "fonts": {}, "guides": {},
            "source": {"reviewSource": portable("demo.blend"), "baseImage": portable("base.png"),
                "bundle": portable("guides"), "cacheRun": portable("cache"),
                "material": MATERIAL, "bindingVersion": 2, "files": files},
            "basecoat": {"color":"#464f5e"}, "paint": {"base":{"color":"#464f5e","metallic":0,"roughness":0.46},
                "layers": [], "assets": {}},
        }),
    )?;
    check_alive()?;
    publish_directory(&stage, destination)
}

pub fn seed_legacy_demo(
    console: &Path,
    data: &Path,
    updated: &str,
    mut blender: impl FnMut(&Path, &Path, &[&str]) -> Result<()>,
    check_alive: impl Fn() -> Result<()>,
) -> Result<()> {
    let folder = console.join(".demo");
    if !folder.try_exists()? {
        build(console, &folder, updated, &mut blender, &check_alive)?;
    }
    let document: Value = read_json(&folder.join("project.json"))?;
    let root = console
        .parent()
        .and_then(Path::parent)
        .ok_or("工作台路径无效")?;
    let layout = Layout::for_workspace(root)?;
    let source = Source::read(&layout, &document, &folder, LEGACY_ID, "demo.blend")?;
    for (file, expected) in &source.files {
        if file_sha256(file)? != *expected {
            return Err("示例模型文件或缓存已改变，请在干净副本重新生成".into());
        }
    }
    let viewport = folder.join("viewport");
    let target = data
        .join("viewport")
        .join(source.legacy_viewport_key(&viewport)?);
    if !target.try_exists()? {
        let staged = stage_directory(&target)?;
        copy_directory(&viewport, &staged.0)?;
        check_alive()?;
        publish_directory(&staged, &target)?;
    }
    let project = data.join("projects").join(LEGACY_ID);
    if !project.join("project.json").try_exists()? {
        let staged = stage_directory(&project)?;
        write_json(&staged.0.join("history.json"), json!({"undo":[],"redo":[]}))?;
        write_json(&staged.0.join("project.json"), document)?;
        check_alive()?;
        finish_project_install(&staged, &project)?;
    }
    Ok(())
}
