//! Bind a modeling edit against the exact on-disk viewport and topology.

use crate::file_hash::sha256_reader;
use crate::glb_header::json_chunk_size;
use crate::model_binding::{bind_parsed, Step};
use crate::model_state;
use crate::registered_viewport;
use crate::render_scene_info;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{value::RawValue, Value};
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{self, Cursor, Read, Seek, Write};
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const MISSING_MODEL: &str = "请先打开三维视口，准备登记模型";

fn read_description(file: &mut File) -> Result<([u8; 20], Vec<u8>)> {
    let mut header = [0; 20];
    file.read_exact(&mut header)
        .map_err(incomplete_description)?;
    let length = json_chunk_size(&header, Some(file.metadata()?.len()))
        .ok_or("登记模型不是有效的 GLB 2.0")?;
    let mut bytes = vec![0; length as usize];
    file.read_exact(&mut bytes)
        .map_err(incomplete_description)?;
    Ok((header, bytes))
}

fn incomplete_description(error: io::Error) -> io::Error {
    if error.kind() == io::ErrorKind::UnexpectedEof {
        io::Error::new(error.kind(), "登记 GLB 场景描述不完整")
    } else {
        error
    }
}

fn open_registered(path: &Path) -> io::Result<File> {
    File::open(path).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            io::Error::new(error.kind(), MISSING_MODEL)
        } else {
            error
        }
    })
}

fn read_registration(folder: &Path) -> io::Result<Vec<u8>> {
    let mut registration = Vec::new();
    open_registered(&folder.join("metadata.json"))?.read_to_end(&mut registration)?;
    Ok(registration)
}

fn read_topology(folder: &Path, sha: &str) -> Result<Vec<u8>> {
    match fs::read(folder.join("topology.json")) {
        Ok(bytes) => return Ok(bytes),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Topology<'a> {
        model_sha256: Option<&'a str>,
    }

    for entry in folder.read_dir()? {
        let entry = entry?;
        let name = entry.file_name();
        let tag = name
            .to_str()
            .and_then(|name| name.strip_prefix("topology-"))
            .and_then(|name| name.strip_suffix(".json"));
        if !tag.is_some_and(|tag| !tag.is_empty() && model_state::hex(tag, tag.len())) {
            continue;
        }
        let bytes = fs::read(entry.path())?;
        if serde_json::from_slice::<Topology<'_>>(&bytes)?.model_sha256 == Some(sha) {
            return Ok(bytes);
        }
    }
    Ok(Vec::new())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request<'a> {
    file: PathBuf,
    binding_key: &'a str,
    source_sha256: &'a str,
    glb_source: bool,
    #[serde(borrow)]
    modeling: &'a RawValue,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Modeling<'a> {
    version: u8,
    binding: &'a str,
    model_sha256: &'a str,
    steps: Vec<Step>,
    #[serde(borrow)]
    native_steps: Option<&'a RawValue>,
}

fn bound_model(request: Request<'_>) -> Result<Vec<u8>> {
    let raw = request.modeling.get().as_bytes();
    if !model_state::validate(raw, true) {
        return Err(model_state::INVALID.into());
    }
    let state: Modeling<'_> = serde_json::from_slice(raw)?;
    if state.version == 2 && !request.glb_source || state.binding != request.binding_key {
        return Err(model_state::INVALID.into());
    }
    let folder = request.file.parent().ok_or(MISSING_MODEL)?;
    let mut file = open_registered(&request.file)?;
    let registration = read_registration(folder)?;
    registered_viewport::check(&registration, request.source_sha256)?;
    let (header, metadata) = read_description(&mut file)?;
    let sha = sha256_reader(Cursor::new(header).chain(metadata.as_slice()).chain(file))?;
    if sha != state.model_sha256 {
        return Err(model_state::INVALID.into());
    }
    let topology = if state.steps.iter().any(Step::needs_topology) {
        read_topology(folder, &sha)?
    } else {
        Vec::new()
    };
    let native = bind_parsed(
        state.steps,
        Some(state.model_sha256),
        state.native_steps,
        &metadata,
        &topology,
    )?;
    // Keep step arrays borrowed, including any extension fields. Validate the
    // exact bytes we will write instead of serializing the bound history twice.
    let mut document: IndexMap<String, &RawValue> = serde_json::from_slice(raw)?;
    let pending = document
        .insert("nativeSteps".into(), serde_json::from_slice(&native)?)
        .is_none();
    let extra = if pending { native.len() + br#","nativeSteps":"#.len() } else { 0 };
    let mut bytes = Vec::with_capacity(raw.len() + extra);
    serde_json::to_writer(&mut bytes, &document)?;
    if pending && !model_state::validate(&bytes, false) {
        return Err(model_state::INVALID.into());
    }
    Ok(bytes)
}

pub fn write_bound_model(mut input: impl Read, mut output: impl Write) -> Result<()> {
    let mut bytes = Vec::new();
    input.read_to_end(&mut bytes)?;
    let request = serde_json::from_slice(&bytes).map_err(|_| model_state::INVALID)?;
    output.write_all(&bound_model(request)?)?;
    output.flush()?;
    Ok(())
}

pub fn write_model_metadata(file: &Path, mut output: impl Write) -> Result<()> {
    let (_, metadata) = read_description(&mut File::open(file)?)?;
    output.write_all(&metadata)?;
    output.flush()?;
    Ok(())
}

pub fn write_registered_viewport(
    file: &Path,
    source_sha256: &str,
    render_visibility: Option<Value>,
    mut output: impl Write,
) -> Result<()> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Registration<'a> {
        sha256: String,
        uv_sha256: &'a str,
        metadata: &'a RawValue,
        #[serde(skip_serializing_if = "BTreeSet::is_empty")]
        hidden_materials: BTreeSet<String>,
    }
    let mut model = open_registered(file)?;
    let bytes = read_registration(file.parent().ok_or(MISSING_MODEL)?)?;
    let viewport = registered_viewport::check(&bytes, source_sha256)?;
    let mut hidden_materials = BTreeSet::new();
    if let Some(overrides) = render_visibility {
        let defaults: Value = serde_json::from_str(viewport.render_visibility.unwrap_or(RawValue::NULL).get())?;
        // Existing requests send just the flag map. A layer adds an object allowlist.
        let (overrides, included) = if overrides.is_array() {
            let (flags, names): (Value, std::collections::HashSet<String>) = serde_json::from_value(overrides)?;
            (flags, Some(names))
        } else {
            (overrides, None)
        };
        if included.is_some() || [&defaults, &overrides].into_iter().any(|flags| {
            flags.as_object().is_some_and(|flags| flags.values().any(|value| value == false))
        }) {
            let (_, description) = read_description(&mut model)?;
            model.rewind()?;
            hidden_materials = render_scene_info::hidden_materials(&description, &defaults, &overrides, included.as_ref())?;
        }
    }
    let info = Registration {
        sha256: sha256_reader(model)?,
        uv_sha256: viewport.uv_before,
        metadata: serde_json::from_slice(&bytes)?,
        hidden_materials,
    };
    serde_json::to_writer(&mut output, &info)?;
    output.flush()?;
    Ok(())
}

pub fn write_render_scene_info(
    file: &Path,
    source_sha256: &str,
    mut output: impl Write,
) -> Result<()> {
    let scene = read_render_scene_info(file, source_sha256)?;
    serde_json::to_writer(&mut output, &scene)?;
    output.flush()?;
    Ok(())
}

pub fn read_registered_material_slots(
    file: &Path, source_sha256: &str,
) -> Result<(std::collections::BTreeSet<String>, crate::RegisteredSourceMaterials)> {
    registered_material_slots(file, source_sha256, false)
}

pub(crate) fn registered_material_slots(
    file: &Path, source_sha256: &str, include_unused: bool,
) -> Result<(BTreeSet<String>, crate::RegisteredSourceMaterials)> {
    let scene = read_render_scene_info(file, source_sha256)?;
    let mut slots: BTreeSet<_> = scene.texture_slots.into_keys().collect();
    if include_unused {
        slots.extend(scene.unused_texture_slots);
    }
    Ok((slots, crate::RegisteredSourceMaterials {
        materials: scene.materials,
        transmission_materials: scene.transmission_materials,
    }))
}

pub(crate) fn read_render_scene_info<'a>(file: &Path, source_sha256: &'a str) -> Result<render_scene_info::Summary<'a>> {
    let mut model = open_registered(file)?;
    let registration = read_registration(file.parent().ok_or(MISSING_MODEL)?)?;
    let viewport = registered_viewport::check(&registration, source_sha256)?;
    let (_, metadata) = read_description(&mut model)?;
    let flags = viewport.render_visibility.unwrap_or(RawValue::NULL).get();
    Ok(render_scene_info::inspect(&metadata, flags.as_bytes(), source_sha256)?)
}
