//! Compare small fingerprints, never forward full project documents to the agent.
use super::{local_workbench::Workbench, registered_scene};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs::File, path::PathBuf};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Serialize, Deserialize)]
pub struct State {
    project: String,
    pub revision: u64,
    pub sections: BTreeMap<String, String>,
    pub keys: Vec<Option<Key>>,
}
#[derive(Serialize, Deserialize)]
pub struct Key {
    pub key: Value,
    pub locked: bool,
}
pub fn read(service: &Workbench, id: &str, select: &[impl Serialize]) -> Result<State> {
    let raw = service.post(
        &format!("/api/projects/{id}/paint/scene-state"),
        serde_json::Map::from_iter([("select".into(), serde_json::to_value(select)?)]),
    )?;
    let state: State = serde_json::from_value(raw)?;
    if state.project != id || state.sections.is_empty() || state.keys.len() != select.len() {
        return Err("工作台返回的工程或关键帧不匹配".into());
    }
    Ok(state)
}
fn current(project: Option<&str>, configured: Option<PathBuf>) -> Result<State> {
    let (service, id, _) = registered_scene::desktop_workbench(project, configured)?;
    read(&service, &id, &[] as &[Value])
}
pub fn snapshot(
    project: Option<&str>,
    configured: Option<PathBuf>,
    output: PathBuf,
) -> Result<Value> {
    let state = current(project, configured)?;
    let bytes = serde_json::to_vec(&json!({"format":"arachne.scene/1","state":state}))?;
    use std::io::Write;
    File::create_new(&output)?.write_all(&bytes)?;
    Ok(json!({"revision":state.revision,"sections":state.sections.len(),"snapshot":output}))
}
pub fn diff(project: Option<&str>, configured: Option<PathBuf>, from: PathBuf) -> Result<Value> {
    let mut file: Value = serde_json::from_reader(std::io::BufReader::new(File::open(from)?))?;
    if file["format"] != "arachne.scene/1" {
        return Err("需要 project snapshot 生成的指纹文件".into());
    }
    let before: State = serde_json::from_value(file["state"].take())?;
    let after = current(project, configured)?;
    if before.project != after.project || !before.keys.is_empty() {
        return Err("快照与当前工程不匹配".into());
    }
    let a = &before.sections;
    let b = &after.sections;
    let added: Vec<_> = b.keys().filter(|k| !a.contains_key(*k)).collect();
    let removed: Vec<_> = a.keys().filter(|k| !b.contains_key(*k)).collect();
    let changed: Vec<_> = b
        .keys()
        .filter(|k| a.get(*k).is_some_and(|v| v != &b[*k]))
        .collect();
    Ok(
        json!({"from":before.revision,"revision":after.revision,"added":added,"removed":removed,"changed":changed}),
    )
}
