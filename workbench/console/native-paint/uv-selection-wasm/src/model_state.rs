//! Validate saved modeling commands before binding or replay.

use crate::file_hash::digest_hex;
use serde::Deserialize;
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
};

pub(super) const INVALID: &str = "建模命令或模型绑定无效";
const BYTE_LIMIT: usize = 8 * 1024 * 1024;
const SAFE_INTEGER: u64 = (1 << 53) - 1;
const VERTEX_LIMIT: usize = 1_000_000;
type Record<'a> = HashMap<String, &'a RawValue>;

#[derive(Deserialize)]
struct History<'a> {
    #[serde(borrow)]
    steps: Vec<&'a RawValue>,
}

pub(super) fn fingerprint(bytes: &[u8]) -> Result<Option<String>, &'static str> {
    let history: Option<History> = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    Ok(history
        .filter(|history| !history.steps.is_empty())
        .map(|_| digest_hex(Sha256::digest(bytes))))
}

fn parse<'a, T: Deserialize<'a>>(raw: &'a RawValue) -> Option<T> {
    serde_json::from_str(raw.get()).ok()
}

pub(super) fn hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn bounded_list(raw: &RawValue, limit: usize) -> Option<Vec<&RawValue>> {
    let items: Vec<&RawValue> = parse(raw)?;
    (items.len() <= limit).then_some(items)
}

fn safe_id(raw: &RawValue) -> Option<u64> {
    parse::<u64>(raw).filter(|&id| id <= SAFE_INTEGER)
}

fn vertex_ids(raw: &RawValue) -> Option<Vec<u64>> {
    let vertices: Vec<u64> = parse(raw)?;
    (!vertices.is_empty()
        && vertices.len() <= VERTEX_LIMIT
        && vertices.iter().all(|&id| id <= SAFE_INTEGER))
    .then_some(vertices)
}

fn matrix(raw: &RawValue) -> Option<[f64; 16]> {
    let m: [f64; 16] = parse(raw)?;
    if m.iter().any(|v| !v.is_finite() || v.abs() > 1e6)
        || [m[3], m[7], m[11], m[15]] != [0.0, 0.0, 0.0, 1.0]
    {
        return None;
    }
    let det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9])
        + m[8] * (m[1] * m[6] - m[2] * m[5]);
    (det.abs() >= 1e-10).then_some(m)
}

fn target_vertices(target: &Record<'_>, absolute: bool) -> Option<Option<Vec<u64>>> {
    let vertices = match target.get("vertices") {
        Some(raw) => Some(vertex_ids(raw)?),
        None if !absolute => None,
        _ => return None,
    };
    if absolute {
        let positions: Vec<f64> = parse(target.get("positions")?)?;
        let expected = vertices.as_ref()?.len() * 3;
        if positions.len() != expected
            || positions
                .iter()
                .any(|&v| !v.is_finite() || v.abs() > 1e9 || f64::from(v as f32) != v)
        {
            return None;
        }
    } else if target.contains_key("positions") {
        return None;
    }
    Some(vertices)
}

fn viewport_targets(raw: &RawValue, absolute: bool) -> Option<()> {
    let targets = bounded_list(raw, 4096)?;
    if targets.is_empty() {
        return None;
    }
    let mut used = HashSet::new();
    for raw in targets {
        let target: Record = parse(raw)?;
        let vertices = target_vertices(&target, absolute)?;
        if let Some(id) = target.get("id") {
            if absolute || target.len() != 1 || !used.insert((true, safe_id(id)?)) {
                return None;
            }
        } else {
            let fields = if absolute { 3 } else { 2 };
            let mesh = safe_id(target.get("mesh")?)?;
            let vertices = vertices?;
            let count = vertices.len();
            if target.len() != fields
                || !used.insert((false, mesh))
                || vertices.into_iter().collect::<HashSet<_>>().len() != count
            {
                return None;
            }
        }
    }
    Some(())
}

fn native_targets(raw: &RawValue, absolute: bool) -> Option<()> {
    let targets = bounded_list(raw, 4096)?;
    if targets.is_empty() {
        return None;
    }
    for raw in targets {
        let target: Record = parse(raw)?;
        let label: Cow<'_, str> = parse(target.get("object")?)?;
        if label.is_empty() || label.encode_utf16().count() > 256 {
            return None;
        }
        target_vertices(&target, absolute)?;
    }
    Some(())
}

fn step(view: &RawValue, native: Option<&RawValue>, version: u8) -> Option<()> {
    let view: Record = parse(view)?;
    let native: Option<Record> = match native {
        Some(raw) => Some(parse(raw)?),
        None => None,
    };
    let is_absolute =
        |kind: &RawValue| parse::<Cow<'_, str>>(kind).as_deref() == Some("vertexPositions");
    let absolute = match view.get("type") {
        Some(kind) if version == 2 && is_absolute(kind) => true,
        None => false,
        _ => return None,
    };
    if absolute {
        if view.contains_key("matrix")
            || native.as_ref().is_some_and(|native| {
                native.contains_key("matrix")
                    || !native.get("type").is_some_and(|kind| is_absolute(kind))
            })
        {
            return None;
        }
    } else {
        let expected = matrix(view.get("matrix")?)?;
        if let Some(native) = &native {
            let actual: [f64; 16] = parse(native.get("matrix")?)?;
            if native.contains_key("type") || expected != actual {
                return None;
            }
        }
    }
    viewport_targets(view.get("targets")?, absolute)?;
    if let Some(native) = &native {
        native_targets(native.get("targets")?, absolute)?;
    }
    Some(())
}

fn validate_fields(bytes: &[u8], pending_binding: bool) -> Option<()> {
    let state: Record = serde_json::from_slice(bytes).ok()?;
    let version: u8 = parse(state.get("version")?)?;
    let binding: &str = parse(state.get("binding")?)?;
    let digest: &str = parse(state.get("modelSha256")?)?;
    if !matches!(version, 1 | 2) || !hex(binding, 32) || !hex(digest, 64) {
        return None;
    }
    let steps = bounded_list(state.get("steps")?, 2000)?;
    if let Some(native) = state.get("nativeSteps") {
        let native = bounded_list(native, steps.len())?;
        if native.len() != steps.len() {
            return None;
        }
        for (view, bound) in steps.into_iter().zip(native) {
            step(view, Some(bound), version)?;
        }
    } else if pending_binding {
        for view in steps {
            step(view, None, version)?;
        }
    } else {
        return None;
    }
    Some(())
}

pub(super) fn validate(bytes: &[u8], pending_binding: bool) -> bool {
    bytes.len() <= BYTE_LIMIT && validate_fields(bytes, pending_binding).is_some()
}

#[derive(Deserialize)]
struct RecoveryBinding {
    objects: HashSet<u64>,
    meshes: Vec<usize>,
}

fn legacy_id(raw: &RawValue) -> Option<u64> {
    let value: f64 = parse(raw)?;
    ((0.0..=SAFE_INTEGER as f64).contains(&value) && value.fract() == 0.0).then_some(value as u64)
}

fn mesh_index(raw: &RawValue) -> Option<usize> {
    if let Some(id) = legacy_id(raw) {
        return usize::try_from(id).ok();
    }
    // Legacy drafts are replayed through the scene's mesh array. JavaScript
    // array indices accept canonical decimal keys as well as numeric IDs.
    let key: Cow<'_, str> = parse(raw)?;
    let index: usize = key.parse().ok()?;
    (index.to_string() == key).then_some(index)
}

impl RecoveryBinding {
    fn target(&self, raw: &RawValue, absolute: bool) -> Option<()> {
        let target: Record = parse(raw)?;
        if !absolute {
            if let Some(id) = target.get("id") {
                return self.objects.contains(&legacy_id(id)?).then_some(());
            }
        }
        let count = self.meshes.get(mesh_index(target.get("mesh")?)?)?;
        let vertices: Vec<f64> = parse(target.get("vertices")?)?;
        if vertices.is_empty()
            || vertices
                .iter()
                .any(|&v| v < 0.0 || v >= *count as f64 || v.fract() != 0.0)
        {
            return None;
        }
        if absolute {
            let positions: Vec<f64> = parse(target.get("positions")?)?;
            if positions.len() != vertices.len() * 3 || positions.iter().any(|v| !v.is_finite()) {
                return None;
            }
        }
        Some(())
    }

    fn step(&self, raw: &RawValue) -> Option<()> {
        let step: Record = parse(raw)?;
        let absolute = step
            .get("type")
            .and_then(|kind| parse::<Cow<'_, str>>(kind))
            .as_deref()
            == Some("vertexPositions");
        if !absolute {
            let matrix: [f64; 16] = parse(step.get("matrix")?)?;
            if matrix.iter().any(|v| !v.is_finite()) {
                return None;
            }
        }
        let targets: Vec<&RawValue> = parse(step.get("targets")?)?;
        if targets.is_empty() {
            return None;
        }
        for target in targets {
            self.target(target, absolute)?;
        }
        Some(())
    }
}

pub(super) fn recover<'a>(binding: &[u8], draft: &'a [u8]) -> Vec<&'a RawValue> {
    let Ok(binding) = serde_json::from_slice::<RecoveryBinding>(binding) else {
        return Vec::new();
    };
    let Ok(steps) = serde_json::from_slice::<Vec<&RawValue>>(draft) else {
        return Vec::new();
    };
    steps
        .into_iter()
        .filter(|step| binding.step(step).is_some())
        .collect()
}
