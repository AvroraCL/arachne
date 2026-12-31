//! Validate saved modeling commands before binding or replay.

#[path = "../../model_history_digest.rs"]
mod model_history_digest;

use serde::{
    de::{SeqAccess, Visitor},
    Deserialize, Deserializer,
};
use serde_json::value::RawValue;
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
};

pub(super) const INVALID: &str = "建模命令或模型绑定无效";
const BYTE_LIMIT: usize = 8 * 1024 * 1024;
const SAFE_INTEGER: u64 = (1 << 53) - 1;
const VERTEX_LIMIT: usize = 1_000_000;
type Record<'a> = HashMap<String, &'a RawValue>;

pub(super) fn fingerprint(bytes: &[u8]) -> Result<Option<String>, &'static str> {
    model_history_digest::fingerprint(bytes).map_err(|_| INVALID)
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

// Stream target maps so we only keep one live and don't scan the large
// vertex and position arrays an extra time to collect raw target slices.
fn visit_targets<'a>(
    raw: &'a RawValue,
    limit: usize,
    visit: impl FnMut(Record<'a>) -> Option<()>,
) -> Option<()> {
    struct Targets<F>(usize, F);
    impl<'de, F: FnMut(Record<'de>) -> Option<()>> Visitor<'de> for Targets<F> {
        type Value = Option<()>;

        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("a nonempty list of model targets")
        }
        fn visit_seq<A: SeqAccess<'de>>(mut self, mut seq: A) -> Result<Self::Value, A::Error> {
            let mut count = 0;
            while let Some(target) = seq.next_element::<Record>()? {
                count += 1;
                if count > self.0 || (self.1)(target).is_none() {
                    return Ok(None);
                }
            }
            Ok((count != 0).then_some(()))
        }
    }
    serde_json::Deserializer::from_str(raw.get())
        .deserialize_seq(Targets(limit, visit))
        .ok()?
}

fn unique_vertices(vertices: Vec<u64>) -> bool {
    let count = vertices.len();
    // Bound memory by the pick count even for sparse, 53-bit legacy IDs.
    if vertices.iter().all(|&v| v < count as u64) {
        let mut seen = vec![false; count];
        vertices
            .iter()
            .all(|&v| !std::mem::replace(&mut seen[v as usize], true))
    } else {
        vertices.into_iter().collect::<HashSet<_>>().len() == count
    }
}

fn viewport_targets(raw: &RawValue, absolute: bool) -> Option<()> {
    let mut used = HashSet::new();
    visit_targets(raw, 4096, |target| {
        let vertices = target_vertices(&target, absolute)?;
        if let Some(id) = target.get("id") {
            if absolute || target.len() != 1 || !used.insert((true, safe_id(id)?)) {
                return None;
            }
        } else {
            let fields = if absolute { 3 } else { 2 };
            let mesh = safe_id(target.get("mesh")?)?;
            let vertices = vertices?;
            if target.len() != fields || !used.insert((false, mesh)) || !unique_vertices(vertices) {
                return None;
            }
        }
        Some(())
    })
}

fn native_targets(raw: &RawValue, absolute: bool) -> Option<()> {
    visit_targets(raw, 4096, |target| {
        let label: Cow<'_, str> = parse(target.get("object")?)?;
        if label.is_empty() || label.encode_utf16().count() > 256 {
            return None;
        }
        target_vertices(&target, absolute)?;
        Some(())
    })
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
    #[serde(default)]
    reuse: bool,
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
    fn target(&self, target: Record<'_>, absolute: bool) -> Option<()> {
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
        visit_targets(step.get("targets")?, usize::MAX, |target| {
            self.target(target, absolute)
        })
    }
}

// An opt-in null reply lets the viewport parse its original string only when
// every step survived validation. Old callers still receive the full array.
pub(super) fn recover<'a>(binding: &[u8], draft: &'a [u8]) -> Option<Vec<&'a RawValue>> {
    let Ok(binding) = serde_json::from_slice::<RecoveryBinding>(binding) else {
        return Some(Vec::new());
    };
    let Ok(mut steps) = serde_json::from_slice::<Vec<&RawValue>>(draft) else {
        return Some(Vec::new());
    };
    let count = steps.len();
    steps.retain(|step| binding.step(step).is_some());
    (!binding.reuse || count != steps.len()).then_some(steps)
}
