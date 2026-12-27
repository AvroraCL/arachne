//! Object indices belong to one GLB. Across files only a unique, original
//! object name in both material slots identifies the same drawing surface.
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    source: Vec<(u32, Option<String>)>,
    target: Vec<(u32, Option<String>)>,
    same_model: bool,
    objects: Vec<u32>,
}

const MISSING: &str = "几何蒙版所选部件不在对应材质中，请检查目标材质或先烘焙图层";
const UNCLEAR: &str = "几何蒙版无法匹配未命名或重名的部件，请先统一部件名称或烘焙图层";

pub(super) fn remap(input: &[u8]) -> Result<Vec<u32>, &'static str> {
    let request: Request = serde_json::from_slice(input).map_err(|_| "几何蒙版引用无效")?;
    let source: HashMap<_, _> = request.source.into_iter().collect();
    if request.same_model {
        let target: HashSet<_> = request.target.iter().map(|(index, _)| *index).collect();
        if request
            .objects
            .iter()
            .any(|id| !source.contains_key(id) || !target.contains(id))
        {
            return Err(MISSING);
        }
        return Ok(request.objects);
    }
    let mut names = HashSet::new();
    let mut ambiguous = HashSet::new();
    for name in source.values().flatten() {
        if !names.insert(name) {
            ambiguous.insert(name);
        }
    }
    let mut target = HashMap::new();
    for (index, name) in &request.target {
        if let Some(name) = name {
            if target.insert(name, *index).is_some() {
                ambiguous.insert(name);
            }
        }
    }
    request
        .objects
        .iter()
        .map(|id| {
            let name = source.get(id).ok_or(MISSING)?.as_ref().ok_or(UNCLEAR)?;
            if name.trim().is_empty() || ambiguous.contains(name) {
                return Err(UNCLEAR);
            }
            target.get(name).copied().ok_or(MISSING)
        })
        .collect()
}
