//! Stable identities for pinned node and property editors.

use super::layer_batch::identifier;
use serde::Deserialize;
use serde_json::{json, Map, Value};

const RECENT_PROJECTS: usize = 32;

fn nonempty(value: &Value) -> bool {
    value.as_str().is_some_and(|text| !text.is_empty())
}

fn pin(value: &Value) -> Option<Value> {
    if value.is_null() {
        return Some(Value::Null);
    }
    let (library, id) = (value["library"].as_str()?, value["id"].as_str()?);
    match library {
        "output" if id == "output" => {}
        "slots" if !id.is_empty() => {}
        "materials" | "brushes" if identifier(id) => {}
        _ => return None,
    }
    let mut result = json!({"library":library,"id":id});
    if let Some(name) = value["name"]
        .as_str()
        .filter(|name| name.encode_utf16().count() <= 100)
    {
        result["name"] = json!(name);
    }
    Some(result)
}

#[derive(Default)]
pub struct ShaderTargets {
    by_project: Map<String, Value>,
    legacy: Option<Value>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum ShaderRequest {
    Initialize {
        saved: Value,
    },
    Current {
        project: Option<String>,
    },
    Set {
        project: Option<String>,
        value: Value,
    },
    Name {
        project: String,
        name: String,
    },
    Snapshot,
}

impl ShaderTargets {
    fn get(&mut self, project: &str) -> Value {
        if !self.by_project.contains_key(project) {
            if let Some(legacy) = self.legacy.take() {
                self.by_project.insert(project.into(), legacy);
            }
        }
        self.by_project.get(project).cloned().unwrap_or_default()
    }

    pub(super) fn process(&mut self, bytes: &[u8]) -> Value {
        match serde_json::from_slice(bytes) {
            Ok(ShaderRequest::Initialize { saved }) => {
                if let Some(pins) = saved["pinsByProject"].as_object() {
                    self.by_project = pins
                        .iter()
                        .skip(pins.len().saturating_sub(RECENT_PROJECTS))
                        .filter(|(id, _)| identifier(id))
                        .filter_map(|(id, value)| Some((id.clone(), pin(value)?)))
                        .collect();
                }
                self.legacy = pin(&saved["pin"]).filter(Value::is_object);
                Value::Null
            }
            Ok(ShaderRequest::Current { project }) => project
                .filter(|id| !id.is_empty())
                .map(|id| self.get(&id))
                .unwrap_or_default(),
            Ok(ShaderRequest::Set { project, value }) => {
                let Some(project) = project.filter(|id| !id.is_empty()) else {
                    return json!({"error":"节点目标无效"});
                };
                self.get(&project);
                let Some(target) = pin(&value) else {
                    return json!({"error":"节点目标无效"});
                };
                self.by_project.insert(project, target.clone());
                if self.by_project.len() > RECENT_PROJECTS {
                    let oldest = self.by_project.keys().next().unwrap().clone();
                    self.by_project.shift_remove(&oldest);
                }
                target
            }
            Ok(ShaderRequest::Name { project, name }) => {
                let Some(target) = self
                    .by_project
                    .get_mut(&project)
                    .filter(|pin| pin.is_object())
                else {
                    return Value::Null;
                };
                if name.encode_utf16().count() <= 100 {
                    target["name"] = json!(name);
                }
                target.clone()
            }
            Ok(ShaderRequest::Snapshot) => {
                let mut snapshot = json!({"pinsByProject":self.by_project});
                if let Some(legacy) = &self.legacy {
                    snapshot["pin"] = legacy.clone();
                }
                snapshot
            }
            Err(_) => json!({"error":"节点目标无效"}),
        }
    }
}

#[no_mangle]
pub extern "C" fn new_shader_targets() -> *mut ShaderTargets {
    Box::into_raw(Box::new(ShaderTargets::default()))
}

/// # Safety
/// The host owns the handle and releases it once when the editor closes.
#[no_mangle]
pub unsafe extern "C" fn free_shader_targets(targets: *mut ShaderTargets) {
    drop(unsafe { Box::from_raw(targets) });
}

fn valid(category: &str, target: &Value) -> bool {
    if !nonempty(&target["projectId"]) {
        return false;
    }
    let layer = target
        .get("layerId")
        .is_some_and(|layer| layer.is_null() || nonempty(layer));
    match category {
        "render" | "output" => true,
        "object" => {
            (target["id"].is_number() || nonempty(&target["id"])) && nonempty(&target["binding"])
        }
        "light" | "camera" => nonempty(&target["id"]),
        "material" if target["kind"] == "source" => {
            nonempty(&target["name"]) && nonempty(&target["binding"])
        }
        "material" if target["kind"] == "resource" => nonempty(&target["resourceId"]),
        "material" => layer && matches!(target["target"].as_str(), Some("material" | "mask")),
        "drawing" => {
            layer
                && nonempty(&target["documentId"])
                && matches!(target["target"].as_str(), Some("pixels" | "mask"))
        }
        _ => false,
    }
}

fn capture(category: &str, id: &str, selection: &Value) -> Value {
    let mask = selection["target"] == "mask";
    match category {
        "render" | "output" => json!({"projectId":id}),
        "object" if selection.is_object() => json!({"projectId":id,"id":selection["id"],
            "binding":selection["binding"],"name":selection["label"]}),
        "light" if nonempty(&selection["id"]) => {
            json!({"projectId":id,"id":selection["id"],"name":selection["name"]})
        }
        "camera" if nonempty(&selection["id"]) => {
            json!({"projectId":id,"id":selection["id"],"name":selection["name"]})
        }
        "material" if selection["kind"] == "source" => json!({"kind":"source","projectId":id,
            "binding":selection["binding"],"name":selection["name"],"objectName":selection["objectName"]}),
        "material" if selection["kind"] == "resource" && nonempty(&selection["resourceId"]) => {
            json!({"kind":"resource","projectId":id,"resourceId":selection["resourceId"]})
        }
        "material" if !selection["layerId"].is_null() => {
            json!({"projectId":id,"layerId":selection["layerId"],
            "target":if mask {"mask"} else {"material"}})
        }
        "drawing" if nonempty(&selection["documentId"]) => json!({"projectId":id,
            "documentId":selection["documentId"],"layerId":selection["layerId"],"target":if mask {"mask"} else {"pixels"}}),
        _ => Value::Null,
    }
}

fn unavailable(reason: &str) -> Value {
    json!({"available":false,"reason":reason})
}

fn lookup(lookup: &str, kind: &str, missing: &str) -> Value {
    json!({"lookup":lookup,"type":kind,"missing":missing})
}

fn status(category: &str, project: &Value, target: &Value, scene: &Value) -> Value {
    if project.is_null() {
        return unavailable("请先打开工程");
    }
    if target.is_null() {
        return unavailable(match category {
            "object" => "请在物体模式中选择物体",
            "light" => "请在场景大纲或 3D 视口中选择灯光",
            "camera" => "请在场景大纲或 3D 视口中选择摄像机",
            "drawing" => "请选择图像文档或绘制图层",
            "material" => "请选择材质图层",
            _ => "没有可用的属性目标",
        });
    }
    if !valid(category, target) {
        return unavailable("属性目标无效，请取消固定后重新选择");
    }
    if target["projectId"] != project["id"] {
        return unavailable("固定的属性属于其他工程");
    }
    let mask = target["target"] == "mask";
    match category {
        "render" | "output" => json!({"available":true,"type":"场景","name":project["name"]}),
        "object" if scene["projectId"] != project["id"] => {
            unavailable("请打开建模三维视口以查看物体")
        }
        "object" if scene["binding"] != target["binding"] => {
            unavailable("模型绑定已变化，请取消固定后重新选择")
        }
        "object" => lookup("object", "物体", "固定的物体已不存在"),
        "light" => lookup("light", "灯光", "固定的灯光已不存在"),
        "camera" => lookup("camera", "摄像机", "固定的摄像机已不存在"),
        "material" if target["kind"] == "source" => {
            if project["sourceBinding"] != target["binding"] {
                unavailable("原模型已更新，请重新选择材质")
            } else {
                lookup("source", "原模型材质", "请在就绪的三维视口中查看原模型材质")
            }
        }
        "material" if target["kind"] == "resource" => {
            lookup("resource", "材质资源", "固定的材质资源已不存在")
        }
        "material" if target["layerId"].is_null() => unavailable("请选择材质图层"),
        "material" => lookup(
            "material",
            if mask { "材质蒙版" } else { "材质图层" },
            "固定的材质图层已不存在",
        ),
        "drawing" => lookup(
            "drawing",
            if mask { "图层蒙版" } else { "绘制图层" },
            "固定的图像文档或绘制图层已不存在",
        ),
        _ => unavailable("未知属性类型"),
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum PropertyRequest {
    Validate {
        category: String,
        target: Value,
    },
    Capture {
        category: String,
        project_id: String,
        selection: Value,
    },
    Status {
        category: String,
        project: Value,
        target: Value,
        scene: Value,
    },
}

pub(super) fn property(bytes: &[u8]) -> Value {
    match serde_json::from_slice(bytes) {
        Ok(PropertyRequest::Validate { category, target }) => json!(valid(&category, &target)),
        Ok(PropertyRequest::Capture {
            category,
            project_id,
            selection,
        }) => capture(&category, &project_id, &selection),
        Ok(PropertyRequest::Status {
            category,
            project,
            target,
            scene,
        }) => status(&category, &project, &target, &scene),
        Err(_) => unavailable("属性目标无效，请取消固定后重新选择"),
    }
}
