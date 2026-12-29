//! Material operations shared by the standalone CLI and the owning workbench.
use arachne_project_transaction::{storage_reply, storage_value};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Projects,
    Inspect {
        name: Option<String>,
        object: Option<String>,
        slot: Option<String>,
        layer: Option<String>,
    },
    Slots,
    Layers {
        slot: String,
    },
    Set {
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        draft: bool,
        name: Option<String>,
        slot: Option<String>,
        #[serde(rename = "expectRoughness")]
        expect_roughness: Option<f64>,
        layer: Option<String>,
        #[serde(rename = "layerId")]
        layer_id: Option<String>,
        color: Option<String>,
        metallic: Option<f64>,
        roughness: Option<f64>,
        #[serde(default, rename = "verifySlots")]
        verify_slots: Vec<String>,
        #[serde(rename = "ifRevision")]
        if_revision: Option<u64>,
    },
}

impl Request {
    pub fn project_name(&self) -> Option<&str> {
        match self {
            Self::Inspect { name, .. } | Self::Set { name, .. } => name.as_deref(),
            _ => None,
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Error {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Error {}
impl Error {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            details: None,
        }
    }
    fn with(mut self, details: Value) -> Self {
        self.details = Some(details);
        self
    }
    pub fn io(error: impl std::fmt::Display) -> Self {
        Self::new("storage", error.to_string())
    }
}

fn describe(layer: &Value, layers: &[Value], paintable: bool, assets:&Value) -> Value {
    let mut item = json!({});
    for key in [
        "id",
        "name",
        "kind",
        "locked",
        "visible",
        "parentId",
        "channels",
        "values",
        "maps",
        "documentMaps",
        "materialId",
    ] {
        if let Some(value) = layer.get(key) {
            item[key] = value.clone();
        }
    }
    item["type"]=layer["kind"].clone();
    if layer["kind"]=="fill" && layer["maskStrokes"][0]["marking"].is_object(){
        item["type"]=json!("mark");
        item["marking"]=layer["maskStrokes"][0]["marking"].clone();
    }
    if layer["kind"]=="decal" {
        for key in ["x","y","scale","rotation","space"] {
            if let Some(v)=layer.get(key){item[key]=v.clone();}
        }
    }
    if let Some(rect)=crate::layer_geometry::bounds(layer,assets){item["bounds"]=json!(rect);}
    if layer["text"].is_object(){
        item["type"]=json!("text");
        item["text"]=layer["text"].clone();
        item["values"]["color"]=layer["text"]["color"].clone();
    }
    if let Some(color)=item["values"]["color"].as_str(){item["color"]=json!(color);}
    for field in ["color", "metallic", "roughness"] {
        item["editability"][field] = match verify_edit(layers, layer, field, paintable) {
            Ok(()) => json!({"editable":true}),
            Err(err) => json!({"editable":false,"code":err.code,"reason":err.message}),
        };
    }
    item["mask"] = describe_mask(layer);
    item
}

fn describe_mask(layer: &Value) -> Value {
    let count = |key: &str| layer[key].as_array().map_or(0, Vec::len);
    let strokes = count("maskStrokes");
    let effects = count("maskEffects");
    if crate::material_rules::material_stack::material_mask_present(
        layer["mask"].is_string(),
        layer["maskBase"].as_f64().unwrap_or(f64::NAN),
        strokes,
        effects,
        layer["maskEnabled"].is_boolean(),
    ) {
        json!({"enabled":layer["maskEnabled"] != false, "base":layer["maskBase"], "image":layer["mask"], "strokes":strokes, "effects":effects})
    } else {
        Value::Null
    }
}

// Hash stored mask settings, brush data and asset references without copying their arrays.
fn mask_evidence(layer: &Value) -> Result<Value, Error> {
    let fields: BTreeMap<_, _> = layer
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(key, _)| key.starts_with("mask"))
        .collect();
    let mut hash = crate::file_hash::HashWriter::new(std::io::sink());
    serde_json::to_writer(&mut hash, &fields).map_err(Error::io)?;
    Ok(json!({"summary":describe_mask(layer),"sha256":hash.finish().map_err(Error::io)?}))
}

fn verify_edit(
    layers: &[Value],
    target: &Value,
    field: &str,
    paintable: bool,
) -> Result<(), Error> {
    if !paintable {
        return Err(Error::new("inactive_slot", "该槽没有可绘制 UV"));
    }
    let mut ancestor = target;
    let mut visited = BTreeSet::new();
    loop {
        if ancestor["locked"] == true {
            return Err(Error::new(
                "locked",
                format!("图层或组已锁定：{}", ancestor["name"]),
            ));
        }
        let Some(parent) = ancestor["parentId"].as_str() else {
            break;
        };
        if !visited.insert(parent) {
            return Err(Error::new("invalid_project", "图层组引用成环"));
        }
        ancestor = layers
            .iter()
            .find(|layer| layer["id"] == parent)
            .ok_or_else(|| Error::new("invalid_project", "图层所属的组缺失"))?;
    }
    if target["kind"] != "fill" {
        return Err(Error::new(
            "inactive_channel",
            "只有填充层支持直接修改 PBR 参数",
        ));
    }
    // Direct assignment verifies that every other slot stays untouched. A
    // linked instance needs a different operation that updates its peers.
    if !target["instanceId"].is_null() {
        return Err(Error::new(
            "linked_instance",
            "此填充层与其他图层联动。请在材质面板同步修改，或先选择「解除实例关联」",
        ));
    }
    if target["channels"][field] != true {
        return Err(Error::new(
            "inactive_channel",
            format!("{field} 通道未启用"),
        ));
    }
    for (key, reason) in [("documentMaps", "图像文档"), ("maps", "贴图")] {
        if !target[key][field].is_null() {
            return Err(Error::new(
                "driven_channel",
                format!("{field} 由{reason}驱动"),
            ));
        }
    }
    if !target["materialId"].is_null() {
        return Err(Error::new(
            "driven_channel",
            format!("{field} 由节点材质驱动"),
        ));
    }
    Ok(())
}

pub fn execute(
    data: &Path,
    id: &str,
    layout: &Value,
    request: Request,
    updated: &str,
) -> Result<Value, Error> {
    let projects = data.join("projects");
    let catalog = || -> Result<Value, Error> {
        if !projects.try_exists().map_err(Error::io)? {
            return Ok(json!([]));
        }
        // Name resolution must not walk every project directory.
        let action = if matches!(request, Request::Projects) { "catalog-sized" } else { "catalog" };
        storage_value(&projects, action, false).map_err(Error::io)
    };
    if matches!(request, Request::Projects) {
        return Ok(json!({"projects":catalog()?}));
    }
    let resolved;
    let id = if let Some(name) = request.project_name() {
        if !id.is_empty() {
            return Err(Error::new("usage", "工程名称与工程 ID 只能指定一个"));
        }
        let candidates: Vec<_> = catalog()?
            .as_array()
            .into_iter()
            .flatten()
            .filter(|p| p["name"].as_str() == Some(name))
            .cloned()
            .collect();
        match candidates.as_slice() {
            [] => return Err(Error::new("not_found", format!("未找到工程 {name}"))),
            [project] => {
                resolved = project["id"]
                    .as_str()
                    .ok_or_else(|| Error::new("invalid_project", "工程 ID 无效"))?
                    .to_owned();
                &resolved
            }
            _ => {
                return Err(
                    Error::new("ambiguous", "同名工程不唯一，请用 --project 指定 ID")
                        .with(json!({"projects":candidates})),
                )
            }
        }
    } else {
        id
    };
    #[derive(Deserialize)]
    struct Reply {
        document: Option<Box<serde_json::value::RawValue>>,
        error: Option<String>,
    }
    let read = || storage_reply::<Reply>(&projects, "read", (id, layout)).map_err(Error::io);
    let reply = read()?;
    let source_doc = reply.document.ok_or_else(|| {
        let reason = reply.error.as_deref().unwrap_or("document");
        Error::new(
            if reason == "missing" {
                "not_found"
            } else {
                "invalid_project"
            },
            format!("无法打开工程 {id}（{reason}）"),
        )
    })?;
    let mut doc: Value = serde_json::from_str(source_doc.get()).map_err(Error::io)?;
    if doc["workflowType"] != "pbr_paint" || doc["source"]["format"] != "glb" {
        return Err(Error::new("unsupported_project", "请选择原生 GLB 涂装工程"));
    }
    let revision = doc["revision"]
        .as_u64()
        .ok_or_else(|| Error::new("invalid_project", "工程修订号无效"))?;
    let folder = projects.join(id);
    let write_blocker = folder
        .join("project-draft.json")
        .try_exists()
        .map_err(Error::io)?
        .then(|| {
            Error::new(
                "unsaved_draft",
                "有未保存草稿。继续编辑请使用 material set --draft --if-revision N 并指定当前修订号，写入正式工程请先在工作台保存。",
            ).with(json!({"command":"material set","revision":revision}))
        });
    let source = &doc["source"];
    let primary = source["material"]
        .as_str()
        .ok_or_else(|| Error::new("invalid_project", "缺少主材质名称"))?;
    let file = source["reviewSource"]
        .as_str()
        .ok_or_else(|| Error::new("invalid_project", "缺少登记模型"))?;
    let sha = source["files"][file]
        .as_str()
        .ok_or_else(|| Error::new("invalid_project", "缺少登记模型摘要"))?;
    let mut bytes = Vec::new();
    crate::write_render_scene_info(
        Path::new(file).with_file_name("model.glb").as_path(),
        sha,
        &mut bytes,
    )
    .map_err(Error::io)?;
    let scene: Value = serde_json::from_slice(&bytes).map_err(Error::io)?;
    let mut names = BTreeSet::from([primary]);
    for object in scene["objectSlots"].as_array().into_iter().flatten() {
        names.extend(
            object["slots"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str),
        );
    }
    let stack = |name: &str| {
        if name == primary {
            &doc["paint"]
        } else {
            &doc["paint"]["textureSets"][name]
        }
    };
    let paintable = |name: &str| name == primary || scene["textureSlots"].get(name).is_some();
    let slot_layers = |name: &str| {
        stack(name)["layers"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default()
    };
    if matches!(request, Request::Slots | Request::Inspect { .. }) {
        // Inventory is a read of the working copy. Only material set writes the checkpoint.
        let draft = write_blocker.is_some();
        let blocker = if matches!(request, Request::Slots) { None } else { write_blocker };
        let (object_filter, slot_filter, layer_filter) = match &request {
            Request::Inspect {
                object,
                slot,
                layer,
                ..
            } => (object.as_deref(), slot.as_deref(), layer.as_deref()),
            _ => (None, None, None),
        };
        let objects: Vec<_> = scene["objectSlots"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|o| object_filter.is_none() || o["name"].as_str() == object_filter)
            .collect();
        if object_filter.is_some() && objects.is_empty() {
            return Err(Error::new("not_found", "未找到指定物体"));
        }
        let object_slots: BTreeSet<_> = objects
            .iter()
            .flat_map(|o| {
                o["slots"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
            })
            .collect();
        let mut slots = Vec::new();
        let mut included = BTreeSet::new();
        for &name in &names {
            if slot_filter.is_some_and(|s| s != name)
                || (object_filter.is_some() && !object_slots.contains(name))
            {
                continue;
            }
            let layers = slot_layers(name);
            let mut entry = json!({"name":name,"primary":name==primary,"paintable":paintable(name),"layerCount":layers.len(),"remainingLayers":crate::material_layer_budget().saturating_sub(layers.len())});
            if matches!(request, Request::Inspect { .. }) {
                let selected: Vec<_> = layers
                    .iter()
                    .filter(|l| layer_filter.is_none() || l["name"].as_str() == layer_filter)
                    .map(|l| describe(l, layers, paintable(name), &doc["paint"]["assets"]))
                    .collect();
                if selected.is_empty() && layer_filter.is_some() {
                    continue;
                }
                entry["layers"] = Value::Array(selected);
            }
            included.insert(name);
            slots.push(entry);
        }
        if slots.is_empty() && (slot_filter.is_some() || layer_filter.is_some()) {
            return Err(Error::new("not_found", "当前查询范围内没有匹配的槽或图层"));
        }
        let objects: Vec<_> = objects
            .into_iter()
            .filter_map(|obj| {
                let mut obj = obj.clone();
                if slot_filter.is_some() || layer_filter.is_some() {
                    let slots = obj["slots"].as_array_mut()?;
                    slots.retain(|s| s.as_str().is_some_and(|n| included.contains(n)));
                    if slots.is_empty() {
                        return None;
                    }
                }
                Some(obj)
            })
            .collect();
        return Ok(
            json!({"project":id,"projectName":doc["name"],"revision":revision,"objects":objects,"slots":slots,"draft":draft,"writeBlocker":blocker}),
        );
    }
    let requested_slot = match &request {
        Request::Layers { slot } => Some(slot.as_str()),
        Request::Set { slot, .. } => slot.as_deref(),
        _ => unreachable!(),
    };
    if requested_slot.is_some_and(|name| !names.contains(name)) {
        return Err(Error::new("not_found", "未找到指定材质槽").with(json!({"slots":names})));
    }
    if let Request::Layers { slot } = &request {
        return Ok(
            json!({"project":id,"revision":revision,"slot":slot,"writeBlocker":write_blocker,"layerCount":slot_layers(slot).len(),"remainingLayers":crate::material_layer_budget().saturating_sub(slot_layers(slot).len()),"layers":slot_layers(slot).iter().map(|l|describe(l,slot_layers(slot),paintable(slot),&doc["paint"]["assets"])).collect::<Vec<_>>()}),
        );
    }
    let Request::Set {
        draft,
        layer,
        layer_id,
        color,
        metallic,
        roughness,
        verify_slots,
        expect_roughness,
        if_revision,
        ..
    } = &request
    else {
        unreachable!()
    };
    let mut patch = BTreeMap::new();
    if let Some(hex) = color {
        if hex.len() != 7
            || !hex.starts_with('#')
            || !hex.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
        {
            return Err(Error::new("usage", "颜色须使用 #RRGGBB"));
        }
        patch.insert("color", json!(hex.to_ascii_lowercase()));
    }
    for (field, value) in [("metallic", metallic), ("roughness", roughness)] {
        if let Some(value) = value {
            if !(0.0..=1.0).contains(value) {
                return Err(Error::new("usage", format!("{field} 须在 0 到 1 之间")));
            }
            patch.insert(field, json!(value));
        }
    }
    if patch.is_empty() {
        return Err(Error::new("usage", "请指定颜色、金属度或粗糙度"));
    }
    if expect_roughness.is_some_and(|v| !(0.0..=1.0).contains(&v))
        || layer.is_some() == layer_id.is_some()
    {
        return Err(Error::new(
            "usage",
            "预期粗糙度须在 0 到 1 之间，并按名称或 ID 指定一个图层",
        ));
    }
    for name in verify_slots {
        if !names.contains(name.as_str()) {
            return Err(Error::new("not_found", format!("未找到要核对的槽 {name}")));
        }
    }
    if if_revision.is_some_and(|expected| expected != revision) {
        return Err(Error::new("conflict", "工程修订已变化").with(json!({"revision":revision})));
    }
    if *draft {
        if if_revision.is_none() {
            return Err(Error::new("usage", "写入草稿请用 --if-revision 指定当前修订号"));
        }
    } else if let Some(blocker) = write_blocker {
        return Err(blocker);
    }
    let mut matches = Vec::new();
    for &name in &names {
        if requested_slot.is_some_and(|requested| requested != name) {
            continue;
        }
        for (index, item) in slot_layers(name).iter().enumerate() {
            let found = match layer_id {
                Some(id) => item["id"] == id.as_str(),
                None => item["name"].as_str() == layer.as_deref(),
            };
            if found {
                matches.push((name, index, item));
            }
        }
    }
    let [(name, index, target)] = matches.as_slice() else {
        let (code, message) = if matches.is_empty() {
            (
                "not_found",
                "未找到指定图层，请用 material inspect 查询实际图层名",
            )
        } else {
            ("ambiguous", "有多个匹配图层，请指定 --slot 或 --layer-id")
        };
        return Err(Error::new(code,message).with(json!({
            "slot":requested_slot, "candidates":matches.iter().map(|(_,_,l)|&l["id"]).collect::<Vec<_>>(),
            "matches":matches.iter().map(|(s,_,l)|json!({"slot":s,"id":l["id"],"name":l["name"]})).collect::<Vec<_>>()
        })));
    };
    let slot = (*name).to_owned();
    let primary_slot = slot == primary;
    for field in patch.keys() {
        verify_edit(slot_layers(&slot), target, field, paintable(&slot))?;
    }
    let old = &target["values"]["roughness"];
    if expect_roughness.is_some() && old.as_f64() != *expect_roughness {
        return Err(Error::new("conflict","当前粗糙度与预期旧值不同，未写入")
            .with(json!({"project":id,"slot":slot,"layerId":target["id"],"layer":target["name"],"field":"values.roughness",
                "expected":expect_roughness,"actual":old,"revision":revision})));
    }
    let changes:Vec<_>=patch.iter().filter(|(k,v)|target["values"][**k]!=**v).map(|(k,v)|
        json!({"slot":slot,"layerId":target["id"],"layer":target["name"],"field":format!("values.{k}"),"before":target["values"][*k],"after":v})).collect();
    let mut receipt = json!({"project":id,"slot":slot,"layerId":target["id"],"layer":target["name"],"changed":false,"revision":revision,"previousRevision":revision,"changes":changes});
    if *draft {
        receipt["draft"] = json!(true);
    }
    if patch.len() == 1 {
        let (&field, value) = patch.first_key_value().unwrap();
        receipt["field"] = json!(format!("values.{field}"));
        receipt["before"] = target["values"][field].clone();
        receipt["after"] = value.clone();
    }
    let index = *index;
    let mask_before = mask_evidence(target)?;
    let verified_slot_count = names.len();
    let primary_name = primary.to_owned();
    let verification = |saved: &Value, source: &str| -> Result<Value, Error> {
        let stack = |name: &str| {
            if name == primary_name {
                &saved["paint"]
            } else {
                &saved["paint"]["textureSets"][name]
            }
        };
        let layer = &stack(&slot)["layers"][index];
        let slot_details: Vec<_> = verify_slots
            .iter()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .map(|name| {
                let layers: Vec<_> = stack(name)["layers"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|l| json!({"id":l["id"],"name":l["name"],"values":l["values"]}))
                    .collect();
                json!({"slot":name,"layers":layers})
            })
            .collect();
        Ok(json!({
            "source":source,"revision":saved["revision"],"projectName":saved["name"],
            "savedValues":layer["values"],"verifiedSlotCount":verified_slot_count,"slotDetails":slot_details,
            "mask":{"before":mask_before,"after":mask_evidence(layer)?},
            "otherPaintUnchanged":true,"maskUnchanged":true,"otherSlotsUnchanged":true
        }))
    };
    if changes.is_empty() {
        let source = if *draft { "currentWorkingCopy" } else { "currentFormalProject" };
        receipt["verification"] = verification(&doc, source)?;
        return Ok(receipt);
    }
    let paint = &mut doc["paint"];
    let stack = if primary_slot {
        paint
    } else {
        &mut paint["textureSets"][&slot]
    };
    for (field, value) in &patch {
        stack["layers"][index]["values"][*field] = value.clone();
    }
    let summary = format!(
        "修改 {slot} / {} 的 {}",
        receipt["layer"].as_str().unwrap_or(""),
        patch.keys().copied().collect::<Vec<_>>().join(", ")
    );
    let limit = arachne_project_transaction::history_limit(data).map_err(Error::io)?;
    let index_key = index.to_string();
    let mut path = vec!["paint"];
    if !primary_slot {
        path.extend(["textureSets", &slot]);
    }
    path.extend(["layers", &index_key, "values"]);
    let edited = crate::project_patch::assign(
        &source_doc, &path, patch.iter().map(|(&field, value)| (field, value)),
    ).map_err(Error::io)?;
    let options = json!({"layout":layout,"limit":limit,"draft":draft});
    let result = storage_value(&folder, "history", (
        4, (options, revision, edited, updated, json!({"summary":summary})),
    )).map_err(Error::io)?;
    if result.get("conflict").is_some() {
        return Err(Error::new("conflict", "工程修订已变化").with(result));
    }
    let next = result["revision"].as_u64().ok_or_else(|| {
        Error::new("save_failed", "工程与撤销记录未确认写入").with(result.clone())
    })?;
    // Compare the whole persisted paint tree with the pre-edit tree after its
    // requested assignments. This covers mask strokes, source maps and every slot.
    let persisted = read().and_then(|response| {
        let saved: Value = serde_json::from_str(
            response.document.ok_or_else(|| Error::new("verification_failed", "回读工程失败"))?.get(),
        ).map_err(Error::io)?;
        if saved["revision"] != next || saved["paint"] != doc["paint"] {
            return Err(Error::new(
                "verification_failed",
                "回读修订或涂装数据不一致",
            ));
        }
        let source = if *draft { "draftReadback" } else { "formalProjectReadback" };
        verification(&saved, source)
    });
    receipt["verification"] = persisted.map_err(|err| {
        Error::new(
            "verification_failed",
            "修订已写入，但回读核对失败，请先查询工程",
        )
        .with(json!({"revision":next,"reason":err.message}))
    })?;
    receipt["revision"] = json!(next);
    receipt["changed"] = json!(true);
    for key in ["logWarning", "pruneWarning", "cleanupWarning"] {
        if let Some(value) = result.get(key) {
            receipt[key] = value.clone()
        }
    }
    Ok(receipt)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fill_guards_apply_to_both_checkpoint_and_draft_edits() {
        let mut target = json!({"kind":"fill","channels":{"color":true}});
        verify_edit(&[], &target, "color", true).unwrap();
        target["instanceId"] = json!("linked");
        assert_eq!(verify_edit(&[], &target, "color", true).unwrap_err().code, "linked_instance");
        target["instanceId"] = Value::Null;
        target["maps"] = json!({"color":"image"});
        assert_eq!(verify_edit(&[], &target, "color", true).unwrap_err().code, "driven_channel");
        target["parentId"] = json!("group");
        let group = json!({"id":"group","locked":true});
        assert_eq!(verify_edit(&[group], &target, "color", true).unwrap_err().code, "locked");
    }

    #[test]
    fn implicit_fractional_mask_matches_the_rendered_layer() {
        assert_eq!(describe_mask(&json!({"maskBase": 0.75}))["base"], 0.75);
        assert_eq!(describe_mask(&json!({"maskBase": 0.0}))["enabled"], true);
        assert_eq!(describe_mask(&json!({"maskBase": 1.0, "maskEnabled": false}))["enabled"], false);
        assert!(describe_mask(&json!({"maskBase": 1.0})).is_null());
        assert!(describe_mask(&json!({})).is_null());
    }

    #[test]
    fn old_material_requests_stay_checkpoint_only() {
        let request: Request = serde_json::from_value(json!({"action":"set","color":"#112233"})).unwrap();
        assert!(matches!(request, Request::Set { draft:false, .. }));
        assert!(serde_json::to_value(request).unwrap().get("draft").is_none());
    }
}
