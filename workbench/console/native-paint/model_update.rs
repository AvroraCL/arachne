//! Stage an updated GLB, keeping authored surface and modeling bindings intact.

#[path = "model_animation_transfer.rs"]
mod animation_transfer;
#[path = "model_reprojection.rs"]
mod reprojection;
#[path = "model_reorder.rs"]
pub(crate) mod reorder;
use crate::registered_glb::with_registered_geometry;
use crate::glb_history::{Retention, INVALID_HISTORY};
use crate::glb_registration::{display_label, field, register, set, Config, Object, Registration};
use crate::model_binding::bind_steps;
use crate::model_source_install::Target;
use crate::model_state;
use crate::model_transform::Step;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use serde_json::Value;
use std::collections::{BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::{BufReader, Write};
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    format: String,
    review_source: PathBuf,
    base_image: PathBuf,
    material: String,
    files: HashMap<PathBuf, String>,
    #[serde(default)]
    history: Vec<String>,
    #[serde(default)]
    preserved_surface: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Surface {
    model_sha256: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Modeling {
    binding: String,
    model_sha256: String,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    #[serde(default)]
    authored_topology: bool,
    reproject: Option<Vec<String>>,
    #[serde(default)]
    transfer_preview: bool,
    #[serde(default)]
    tiled: Vec<String>,
    #[serde(default)]
    target_tiles: Vec<u16>,
    #[serde(default)]
    material_forks: Vec<crate::glb_registration::MaterialFork>,
    input: PathBuf,
    scratch: PathBuf,
    data: PathBuf,
    workflow_type: String,
    source: Source,
    modeling: Option<Box<RawValue>>,
    #[serde(default)]
    source_materials: IndexMap<String, Object>,
    #[serde(default)]
    texture_sets: Vec<String>,
    #[serde(default)]
    primary_channels: Vec<String>,
    #[serde(default)]
    animation_vertices: animation_transfer::Requests,
    #[serde(default)]
    surface_bindings: IndexMap<String, Option<Surface>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Update {
    restored_order: bool,
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    vertex_remap: animation_transfer::Remap,
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    vertex_welds: animation_transfer::Welds,
    #[serde(skip_serializing_if = "Option::is_none")]
    remapped_objects: Option<usize>,
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    order_changes: reorder::Changes,
    #[serde(skip_serializing_if = "Option::is_none")]
    order_change_total: Option<usize>,
    old_sha: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    transfers: Vec<reprojection::Transfer>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    unused_transfers: Vec<String>,
    source: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    modeling: Option<Object>,
}

// Match the archive reader's slot checks before publishing. A same-name GLB
// material can lose its editable UV channel or become unlit on export.
fn check_slots(
    registered: &Registration, primary: &str, sets: &[String], overrides: &IndexMap<String, Object>,
    unused: &BTreeSet<String>, forked: &BTreeSet<String>,
) -> Result<()> {
    if sets.is_empty() && overrides.is_empty() && unused.is_empty() {
        return Ok(());
    }
    let scene = crate::render_scene_info::inspect(&registered.metadata, b"{}", &registered.sha)?;
    for name in unused {
        if !scene.unused_texture_slots.contains(name) {
            return Err(format!(
                "材质「{}」在规范名称后失去空槽，请消除同名材质再换模",
                display_label(name)
            ).into());
        }
    }
    for name in sets {
        // Only an explicit fork, checked per primitive in verify_layout,
        // can retire the last user of a previously active secondary slot.
        let retired = forked.contains(name) && scene.unused_texture_slots.contains(name);
        if name == primary || (!retired && !unused.contains(name) && !scene.texture_slots.contains_key(name)) {
            return Err(format!(
                "纹理集「{}」已无法绘制，请保留原材质和 UV，关闭该材质的无光照选项后再导出",
                display_label(name)
            ).into());
        }
    }
    let slots = crate::RegisteredSourceMaterials {
        materials: scene.materials,
        transmission_materials: scene.transmission_materials,
    };
    for (name, params) in overrides {
        let record = serde_json::to_value(HashMap::from([(name, params)]))?;
        crate::check_source_materials(&record, Some(primary), Some(&slots))
            .map_err(|reason| format!("「{}」{reason}，请保留原材质和通道后再导出", display_label(name)))?;
    }
    Ok(())
}

fn prepare(mut request: Request, target: &Target, staging: &Path) -> Result<Update> {
    let source = request.source;
    if request.workflow_type != "pbr_paint" || source.format != "glb" || source.preserved_surface {
        return Err("此入口适用于原生 GLB 涂装工程".into());
    }
    let old_sha = source
        .files
        .get(&source.review_source)
        .ok_or(INVALID_HISTORY)?
        .clone();
    // Retain a stack without running a fictitious transfer only when its
    // material is uniquely declared and unreferenced in BOTH registrations.
    let mut unused = BTreeSet::new();
    let mut unused_transfers = Vec::new();
    if !request.authored_topology && (!request.texture_sets.is_empty() || !request.tiled.is_empty()) {
        let before = crate::model_file_binding::read_render_scene_info(
            &source.review_source.with_file_name("model.glb"), &old_sha,
        )?;
        unused.extend(request.texture_sets.iter().chain(&request.tiled).filter(|name|
            before.unused_texture_slots.contains(*name)
        ).cloned());
        request.tiled.retain(|name| !unused.contains(name));
        if let Some(slots) = &mut request.reproject {
            unused_transfers.extend(slots.iter().filter(|name| unused.contains(*name)).cloned());
            slots.retain(|name| !unused.contains(name));
        }
    }
    let mut config = Config::default();
    config.reproject = request.reproject.is_some();
    if config.reproject && (request.authored_topology || request.modeling.is_some() || !request.material_forks.is_empty()){
        return Err("迁移前请先应用建模变换，并保留材质槽".into());
    }
    config.authored_topology = request.authored_topology;
    config.target_tiles = request.target_tiles.into_iter().filter(|n| (1002..=1999).contains(n)).collect();
    config.primary_channels = request.primary_channels;
    let mut needs_topology = false;
    if let Some(raw) = &request.modeling {
        if !model_state::validate(raw.get().as_bytes(), false) {
            return Err(model_state::INVALID.into());
        }
        let Modeling {
            binding,
            model_sha256,
            mut steps,
        } = serde_json::from_str(raw.get())?;
        if model_sha256 != old_sha || old_sha.get(..32) != Some(binding.as_str()) {
            return Err("建模步骤绑定的源模型与当前工程不一致".into());
        }
        needs_topology = steps
            .iter()
            .any(|step| step.targets.iter().any(|target| target.mesh.is_some()));
        let replay = steps
            .iter()
            .rposition(|step| step.kind.as_deref() == Some("vertexPositions"));
        steps.truncate(replay.map_or(0, |index| index + 1));
        config.position_replay = steps;
    }
    for (name, material) in &request.source_materials {
        if field::<Object>(material, "mark")?.is_some() {
            config.marked_materials.push(name.clone());
        }
        if material.contains_key("transmission") {
            config.transmission_materials.push(name.clone());
        }
    }
    let forked = request.material_forks.iter().map(|fork| fork.source.clone()).collect();
    config.material_forks = request.material_forks;
    config.input = request.input;
    config.out = staging.to_owned();
    config.previous_model = Some(source.review_source.clone());
    config.target_material = Some(source.material.clone());
    config.retention = Some(Retention {
        old_sha: old_sha.clone(),
        base_image: source.base_image,
        history: source.history,
        files: source.files,
        surfaces: request
            .surface_bindings
            .into_iter()
            .map(|(key, surface)| (key, surface.map(|value| value.model_sha256)))
            .collect(),
    });
    fs::create_dir(staging)?;
    let mut transfers = Vec::new();
    let ordered = request.scratch.join("ordered.glb");
    let changes = if config.reproject {
        reorder::prepare(&source.review_source, &old_sha, &config.input, &ordered)?
    } else { None };
    let restored_order = changes.is_some();
    if restored_order { config.input = ordered; }
    if config.reproject && !request.tiled.is_empty() {
        let projected = request.scratch.join("projected.glb");
        transfers = with_registered_geometry(&source.review_source, Some((&old_sha, INVALID_HISTORY)), |old| {
            crate::registered_glb::with_registration_source(&config.input, |input| {
                reprojection::retain_tiles(old, input, &request.tiled, &projected, restored_order)
            })
        })?;
        config.input = projected;
    }
    config.unused_texture_sets = unused.clone();
    let registered = register(config)?;
    if !request.authored_topology {
        check_slots(&registered, &source.material, &request.texture_sets, &request.source_materials, &unused, &forked)?;
    }
    let mut animation = animation_transfer::Plan::default();
    if let Some(mut slots) = request.reproject {
        slots.retain(|m| !request.tiled.contains(m));
        if !slots.is_empty() || !request.animation_vertices.is_empty() {
            let model = staging.join("model.glb");
            with_registered_geometry(&source.review_source, Some((&old_sha, INVALID_HISTORY)), |old| {
                with_registered_geometry(&model, None, |new| {
                    if !request.animation_vertices.is_empty() {
                        animation = animation_transfer::plan(old, new, request.animation_vertices, changes.as_ref())?;
                    }
                    if !slots.is_empty() {
                        transfers.extend(reprojection::plan(old, new, &slots, request.transfer_preview, restored_order)?);
                    }
                    Ok(())
                })
            })?;
        }
    }
    let remapped_objects = (!animation.remap.is_empty()).then_some(animation.remap.len());
    if request.transfer_preview { animation.remap.clear(); }
    let mut modeling = None;
    if let Some(raw) = request.modeling {
        let mut state: Object = serde_json::from_str(raw.get())?;
        set(&mut state, "binding", &registered.sha[..32])?;
        set(&mut state, "modelSha256", &registered.sha)?;
        let topology = if needs_topology {
            fs::read(staging.join("topology.json"))?
        } else {
            Vec::new()
        };
        bind_steps(
            &serde_json::to_vec(&state)?,
            &registered.metadata,
            &topology,
        )?;
        modeling = Some(state);
    }
    let mut document = target.document(staging)?;
    // Only the review dialog consumes object examples. Keep the native
    // response bounded even when every object in a scene has been edited.
    const EXAMPLES: usize = 8;
    let changes = changes.filter(|_|request.transfer_preview).unwrap_or_default();
    Ok(Update {
        restored_order,
        vertex_remap: animation.remap,
        vertex_welds: animation.welds,
        remapped_objects,
        order_change_total: (changes.len()>EXAMPLES).then_some(changes.len()),
        order_changes: changes.into_iter().take(EXAMPLES).collect(),
        transfers,
        unused_transfers,
        old_sha,
        source: document["source"].take(),
        modeling,
    })
}

pub fn prepare_glb_update(config: &Path, output: impl Write) -> Result<()> {
    let request: Request = serde_json::from_reader(BufReader::new(File::open(config)?))?;
    let staging = request.scratch.join("registration");
    let target = Target::unique(&request.data);
    let update = prepare(request, &target, &staging)?;
    target.publish(&staging, &update, output)
}
