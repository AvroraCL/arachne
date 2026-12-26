//! Edit drawing-document metadata. The caller relocates layer payloads by index.
use super::document::{resize_document_frame, valid_document_dimensions};
use super::document_dimensions::{default_frame, GRID};
use super::layer_batch::{copy_name, embedding_members, identifier};
use super::material_graph::working_space_label;
use super::pen_path::PenPath;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;

const COMMAND: &str = "图像文档命令无效";
const MISSING: &str = "图像文档不存在";
pub(super) const LIMIT: usize = 16;

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Request {
    action: String,
    document_id: String,
    new_document_id: Value,
    new_layer_id: Value,
    patch: Value,
    patch_keys: Option<Vec<String>>,
    command_keys: Vec<String>,
    saved_selections: Vec<String>,
    saved_paths: Vec<String>,
    document: Value,
    target: Value,
    documents: Vec<(String, String)>,
    document_references: Vec<String>,
    material_references: Vec<String>,
    working_color_space: Option<String>,
    layer: Value,
    layers: Value,
}

fn object(
    value: &Value,
    fields: &[&str],
    error: &'static str,
) -> Result<Map<String, Value>, &'static str> {
    value
        .as_object()
        .filter(|map| map.keys().all(|key| fields.contains(&key.as_str())))
        .cloned()
        .ok_or(error)
}

fn new_slot<'a>(
    request: &'a Request,
    invalid: &'static str,
    full: &'static str,
) -> Result<&'a str, &'static str> {
    let target = request
        .new_document_id
        .as_str()
        .filter(|id| identifier(id) && !request.documents.iter().any(|(used, _)| used == id))
        .ok_or(invalid)?;
    if request.documents.len() >= LIMIT {
        return Err(full);
    }
    Ok(target)
}

fn size(doc: &Value) -> [f64; 2] {
    [number(&doc["width"]), number(&doc["height"])]
}

fn frame(doc: &Value, [width, height]: [f64; 2]) -> [f64; 4] {
    doc["frame"]
        .as_array()
        .and_then(|values| <&[Value; 4]>::try_from(values.as_slice()).ok())
        .map_or_else(
            || default_frame(width, height),
            |values| std::array::from_fn(|i| number(&values[i])),
        )
}

fn number(value: &Value) -> f64 {
    value.as_f64().unwrap_or(f64::NAN)
}

fn create(request: &Request) -> Result<Value, &'static str> {
    const INVALID: &str = "图像文档已存在或参数无效";
    if !request.document.is_null() {
        return Err(INVALID);
    }
    let fields = ["name", "colorSpace", "width", "height", "bitDepth"];
    let patch = if request.patch.is_null() {
        Map::new()
    } else {
        object(&request.patch, &fields, INVALID)?
    };
    if patch.get("bitDepth").is_some_and(|v|!matches!(v.as_u64(),Some(8|16))){return Err(INVALID)}
    let dimension = |key| {
        patch
            .get(key)
            .filter(|value| !value.is_null())
            .map_or(GRID, number)
    };
    if !valid_document_dimensions(dimension("width"), dimension("height")) {
        return Err(INVALID);
    }
    let mut document = json!({
        "name": "未命名图像", "width": GRID as u32, "height": GRID as u32,
        "colorSpace": request.working_color_space.as_deref().unwrap_or("srgb"), "layers": []
    });
    document.as_object_mut().unwrap().extend(patch);
    if request.working_color_space.as_ref().is_some_and(|working| {
        document["colorSpace"] != working.as_str() && document["colorSpace"] != "linear"
    }) {
        return Err("彩色文档必须使用工程工作色彩空间");
    }
    Ok(document)
}

fn resize(request: &Request) -> Result<Value, &'static str> {
    let mut fields = vec!["width", "height"];
    let mode = match request.action.as_str() {
        "resizeImage" => 0,
        "cropCanvas" => {
            fields.extend(["left", "top"]);
            1
        }
        _ => {
            fields.push("anchor");
            2
        }
    };
    object(&request.patch, &fields, "图像尺寸参数无效")?;
    let previous = size(&request.document);
    let [width, height] = size(&request.patch);
    let mut frame = frame(&request.document, previous);
    match resize_document_frame(
        &mut frame,
        mode,
        previous[0],
        previous[1],
        width,
        height,
        number(&request.patch["anchor"]),
        number(&request.patch["left"]),
        number(&request.patch["top"]),
    ) {
        0 => Ok(json!({"width": width, "height": height, "frame": frame})),
        1 => Err("宽高须为 1 至 8192 的整数像素"),
        2 => Err("裁切框应位于画布内"),
        3 => Err("请选择画布锚点"),
        _ => Err("此方向超出可绘制范围，请调整锚点或扩边尺寸"),
    }
}

fn prefix(name: &str, max_units: usize) -> &str {
    let mut units = 0;
    for (offset, ch) in name.char_indices() {
        units += ch.len_utf16();
        if units > max_units {
            return &name[..offset];
        }
    }
    name
}

fn placement([x, y, w, h]: [f64; 4], [width, height]: [f64; 2], source: &str) -> Value {
    json!({
        "x": (x + w / 2.0) / GRID, "y": (y + h / 2.0) / GRID,
        "scale": width.max(height) / GRID, "stretch": [w / width, h / height],
        "rotation": 0, "kind": "image", "locked": false, "maskEnabled": false, "maskBase": 1,
        "embedded": {"documentId": source, "width": width, "height": height}
    })
}

fn copy(request: &Request) -> Result<Value, &'static str> {
    new_slot(request, "图像副本编号无效", "工程最多包含 16 个图像文档")?;
    let source = &request.document;
    let name = source["name"].as_str().ok_or(COMMAND)?;
    let mut names: BTreeSet<_> = request
        .documents
        .iter()
        .map(|(_, name)| name.encode_utf16().collect())
        .collect();
    let unique_copy = |name: &str, names: &mut BTreeSet<Vec<u16>>| {
        String::from_utf16_lossy(&copy_name(&name.encode_utf16().collect::<Vec<_>>(), names))
    };
    if request.action == "duplicate" {
        return Ok(json!({"name": unique_copy(name, &mut names)}));
    }
    if request.action == "straightenCopy" {
        object(&request.patch, &["rotation"], COMMAND)?;
        let rotation = number(&request.patch["rotation"]);
        if !(-45.01..=45.01).contains(&rotation) { return Err(COMMAND); }
        let id = request.new_layer_id.as_str().filter(|id| identifier(id)).ok_or(COMMAND)?;
        let dimensions = size(source);
        let mut instance = placement(default_frame(dimensions[0], dimensions[1]), dimensions, &request.document_id);
        instance.as_object_mut().unwrap().extend([
            ("id".into(), json!(id)), ("name".into(), json!(name)),
            ("rotation".into(), json!(rotation)), ("visible".into(), json!(true)),
            ("opacity".into(), json!(1)), ("blend".into(), json!("normal")),
        ]);
        let mut copy = source.clone();
        copy.as_object_mut().ok_or(COMMAND)?.remove("frame");
        copy["name"] = json!(unique_copy(name, &mut names));
        copy["layers"] = json!([instance]);
        return Ok(copy);
    }
    if request.working_color_space.is_some() {
        return Err("请在导出时选择目标色彩空间");
    }
    const INVALID: &str = "请选择与原稿不同的颜色空间";
    object(&request.patch, &["colorSpace"], INVALID)?;
    let target = request.patch["colorSpace"].as_str().ok_or(INVALID)?;
    let label = working_space_label(target).ok_or(INVALID)?;
    let layer_id = request
        .new_layer_id
        .as_str()
        .filter(|id| identifier(id))
        .ok_or(INVALID)?;
    if target == "linear" || source["colorSpace"] == "linear" || source["colorSpace"] == target {
        return Err(INVALID);
    }
    let suffix = format!(" · {label}");
    let mut output_name = format!(
        "{}{suffix}",
        prefix(name, 100 - suffix.encode_utf16().count()).trim_end_matches(|ch: char| {
            (ch.is_whitespace() && ch != '\u{85}') || ch == '\u{feff}'
        })
    );
    if names.contains(&output_name.encode_utf16().collect::<Vec<_>>()) {
        output_name = unique_copy(&output_name, &mut names);
    }
    let [width, height] = size(source);
    let mut instance = placement(
        default_frame(width, height),
        [width, height],
        &request.document_id,
    );
    instance.as_object_mut().unwrap().extend([
        ("id".into(), json!(layer_id)),
        ("name".into(), json!(name)),
        ("visible".into(), json!(true)),
        ("opacity".into(), json!(1)),
        ("blend".into(), json!("normal")),
    ]);
    Ok(
        json!({"name": output_name, "width": width, "height": height, "colorSpace": target, "layers": [instance]}),
    )
}

fn embed(request: Request) -> Result<Value, &'static str> {
    let new_id = new_slot(&request, "内嵌源稿编号无效或重复", "工程图像文档已满")?;
    let layer = &request.layer;
    if layer["kind"] == "adjustment" {
        return Err("请先将调整图层与受影响的图层编组");
    }
    let doc = &request.document;
    let frame = frame(doc, size(doc));
    let [width, height] = [frame[2].round().max(1.0), frame[3].round().max(1.0)];
    let name = layer["name"].as_str().ok_or(COMMAND)?;
    let source = json!({
        "name": format!("{} · 源稿", prefix(name, 94)),
        "width": width, "height": height, "frame": frame, "colorSpace": doc["colorSpace"]
    });
    let mut instance = placement(frame, [width, height], new_id);
    let count = request.layers.as_array().map_or(0, Vec::len);
    let (root, members) = embedding_members(request.layers, layer["id"].as_str().ok_or(COMMAND)?)?;
    let fields = instance.as_object_mut().unwrap();
    for key in ["id", "name", "visible", "opacity", "parentId", "blendIf"] {
        if let Some(value) = layer.get(key).filter(|value| !value.is_null()) {
            fields.insert(key.into(), value.clone());
        }
    }
    if layer["clipped"] == true {
        fields.insert("clipped".into(), json!(true));
    }
    fields.insert(
        "blend".into(),
        if layer["blend"] == "passThrough" {
            json!("normal")
        } else {
            layer["blend"].clone()
        },
    );
    let root_blend = if layer["kind"] == "group" {
        "passThrough"
    } else {
        "normal"
    };
    let order = (0..count)
        .filter_map(|index| {
            if index == root {
                Some(None)
            } else if members.contains(&index) {
                None
            } else {
                Some(Some(index))
            }
        })
        .collect::<Vec<_>>();
    Ok(json!({
        "source": source, "instance": instance, "members": members, "order": order, "root": root,
        "rootClear": ["parentId", "clipped", "blendIf"],
        "rootPatch": {"visible": true, "opacity": 1, "blend": root_blend}
    }))
}

pub(super) fn is_editor_space(ch: char) -> bool {
    (ch.is_whitespace() && ch != '\u{85}') || ch == '\u{feff}'
}

pub(super) fn valid_name(value: &Value) -> Option<&str> {
    value.as_str().filter(|name| {
        name.encode_utf16().count() <= 100 && !name.trim_matches(is_editor_space).is_empty()
    })
}

fn selection_edit(request: &Request) -> Result<Value, &'static str> {
    let save = request.action == "saveSelection";
    let allowed = if save {
        super::selection_command::SAVED_SELECTION_FIELDS
    } else {
        &["name"]
    };
    if request
        .command_keys
        .iter()
        .any(|key| !["op", "action", "documentId", "patch"].contains(&key.as_str()))
        || !request
            .patch_keys
            .as_ref()
            .is_some_and(|keys| keys.iter().all(|key| allowed.contains(&key.as_str())))
    {
        return Err("请输入选区名称");
    }
    let name = valid_name(&request.patch["name"])
        .ok_or("请输入选区名称")?
        .trim_matches(is_editor_space);
    let keys = &request.saved_selections;
    let index = keys.iter().position(|existing| existing == name);
    match (save, index) {
        (true, Some(_)) => Err("已有同名选区，请使用其他名称"),
        (false, None) => Err("选区不存在"),
        (true, None) => Ok(
            json!({"field": "selections", "index": keys.len(), "deleteCount": 0, "insert": true, "patch": {"name": name}}),
        ),
        (false, Some(index)) => Ok(delete_item("selections", keys.len(), index)),
    }
}

fn delete_item(field: &str, count: usize, index: usize) -> Value {
    if count == 1 {
        json!({"field": field, "removeField": true})
    } else {
        json!({"field": field, "index": index, "deleteCount": 1})
    }
}

fn path_edit(request: Request) -> Result<Value, &'static str> {
    const INVALID: &str = "路径参数无效";
    let save = request.action == "savePath";
    let fields = if save {
        &["id", "name", "geometry"][..]
    } else {
        &["id"][..]
    };
    let mut patch = request.patch;
    if !patch
        .as_object()
        .is_some_and(|map| map.keys().all(|key| fields.contains(&key.as_str())))
    {
        return Err(INVALID);
    }
    if save
        && (valid_name(&patch["name"]).is_none()
            || !serde_json::from_value::<PenPath>(patch["geometry"].take())
                .is_ok_and(|path| path.valid()))
    {
        return Err(INVALID);
    }
    let id = patch["id"]
        .as_str()
        .filter(|id| identifier(id))
        .ok_or(INVALID)?;
    let keys = &request.saved_paths;
    let index = keys.iter().position(|existing| existing == id);
    if save {
        Ok(
            json!({"field": "paths", "index": index.unwrap_or(keys.len()), "deleteCount": usize::from(index.is_some()), "insert": true}),
        )
    } else {
        Ok(delete_item("paths", keys.len(), index.ok_or("路径不存在")?))
    }
}

fn edit(request: Request) -> Result<Value, &'static str> {
    if !identifier(&request.document_id) {
        return Err(COMMAND);
    }
    if request.action == "create" {
        return create(&request);
    }
    if request.document.is_null() {
        return Err(MISSING);
    }
    match request.action.as_str() {
        "update" => {
            let patch = object(&request.patch, &["name", "colorSpace"], "图像文档参数无效")?;
            if request.working_color_space.is_some()
                && patch.get("colorSpace").is_some_and(|space| *space != request.document["colorSpace"])
            {
                return Err("此文档的色彩空间由工程设定");
            }
            Ok(Value::Object(patch))
        }
        "resizeCanvas" | "cropCanvas" | "resizeImage" => resize(&request),
        "duplicate" | "linkedColorCopy" | "straightenCopy" => copy(&request),
        "embedLayer" => embed(request),
        "placeDocument" => {
            let source = &request.document;
            let target = &request.target;
            let id = request.new_layer_id.as_str().filter(|id| identifier(id)).ok_or(COMMAND)?;
            let [width, height] = size(source);
            let [x, y, w, h] = frame(target, size(target));
            let factor = (w / width).min(h / height);
            if !factor.is_finite() || factor <= 0.0 {
                return Err(COMMAND);
            }
            let (dw, dh) = (factor * width, factor * height);
            let rect = [x + (w - dw) / 2.0, y + (h - dh) / 2.0, dw, dh];
            let mut instance = placement(rect, [width, height], &request.document_id);
            instance.as_object_mut().unwrap().extend([
                ("id".into(), json!(id)), ("name".into(), source["name"].clone()),
                ("visible".into(), json!(true)), ("opacity".into(), json!(1)),
                ("blend".into(), json!("normal")),
            ]);
            Ok(instance)
        }
        "saveSelection" | "deleteSelection" => selection_edit(&request),
        "savePath" | "deletePath" => path_edit(request),
        "remove" => {
            if request.document_references.contains(&request.document_id) {
                Err("源稿仍被内嵌实例引用")
            } else if request.material_references.contains(&request.document_id) {
                Err("图像文档仍被材质引用，请先解除绑定")
            } else {
                Ok(Value::Null)
            }
        }
        _ => Err(COMMAND),
    }
}

pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| COMMAND)
        .and_then(edit)
        .unwrap_or_else(|error| json!({"error": error}))
}
