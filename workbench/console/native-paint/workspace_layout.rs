//! Browser layout preferences, portable files and the legacy editor migration.

use super::{tree, Result, WORKSPACES};
use serde_json::{json, Map, Value};

fn strip(node: &Value, depth: usize) -> Result<Value> {
    const INVALID: &str = "区域布局无效";
    if depth > 16 {
        return Err(INVALID.into());
    }
    let id = &node["id"];
    match node["kind"].as_str() {
        Some("area") => Ok(json!({
            "kind":"area","id":id,"editor":node["editor"],"states":{}
        })),
        Some("split") => Ok(json!({
            "kind":"split","id":id,"axis":node["axis"],"ratio":node["ratio"],
            "first":strip(&node["first"], depth + 1)?,"second":strip(&node["second"], depth + 1)?
        })),
        _ => Err(INVALID.into()),
    }
}

fn portable_layouts(layouts: &Value) -> Result<Value> {
    let mut output = Map::new();
    for (name, _) in WORKSPACES {
        let portable = strip(&layouts[name], 0)?;
        tree(&portable)?;
        output.insert(name.into(), portable);
    }
    Ok(Value::Object(output))
}

fn area(editor: &str, id: &str, state: Value) -> Value {
    json!({"kind":"area","id":id,"editor":editor,"states":{editor:state}})
}

fn split(id: &Value, axis: &str, ratio: f64, first: Value, second: Value) -> Value {
    json!({"kind":"split","id":id,"axis":axis,"ratio":ratio,"first":first,"second":second})
}

fn preset(value: &Value) -> Result<Value> {
    let [side_id, content_id, root_id] = value["splitIds"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[])
    else {
        return Err("区域布局编号无效".into());
    };
    let (main, side_top, side_bottom, lower, ratio) = match value["name"].as_str() {
        Some("modeling") => (
            area("viewport", "main", json!({"mode":"object"})),
            area("scene", "side-top", json!({})),
            area(
                "renderSettings",
                "side-bottom",
                json!({"category":"object"}),
            ),
            area("shader", "nodes", json!({})),
            0.80,
        ),
        Some("drawing") => (
            area("image", "main", json!({})),
            area("imageLayers", "side-top", json!({})),
            area("imageProperties", "side-bottom", json!({})),
            area("library", "assets", json!({"kind":"assets"})),
            0.85,
        ),
        _ => (
            area("viewport", "main", json!({"mode":"view"})),
            area("layers", "side-top", json!({})),
            area("properties", "side-bottom", json!({})),
            area("library", "assets", json!({"kind":"materials"})),
            0.79,
        ),
    };
    let side = split(side_id, "y", 0.43, side_top, side_bottom);
    let side = if value["name"] == "material" {
        split(&json!("texture-set-column"), "y", 0.28, area("textureSets", "texture-sets", json!({})), side)
    } else { side };
    let content = split(content_id, "y", ratio, main, lower);
    Ok(split(root_id, "x", 0.79, content, side))
}

fn visit_areas(node: &mut Value, visit: &mut impl FnMut(&mut Value)) {
    if node["kind"] == "area" {
        visit(node);
    } else if node["kind"] == "split" {
        for side in ["first", "second"] {
            if let Some(child) = node.get_mut(side) {
                visit_areas(child, visit);
            }
        }
    }
}

fn migrate_layer_editors(value: &Value) -> Result<Value> {
    let mut layout = value["tree"].clone();
    let drawing = value["workspace"] == "drawing";
    visit_areas(&mut layout, &mut |node| {
        for (old, image_editor) in [("layers", "imageLayers"), ("properties", "imageProperties")] {
            let active = node["editor"] == old;
            let Some(states) = node["states"].as_object_mut() else {
                return;
            };
            let Some(state) = states.get_mut(old).and_then(Value::as_object_mut) else {
                continue;
            };
            let scope = state.remove("domainScope");
            let for_image = match scope.as_ref().and_then(Value::as_str) {
                Some("image") => true,
                Some("material") => false,
                _ => drawing,
            };
            if for_image {
                let fallback = Value::Object(state.clone());
                states.entry(image_editor).or_insert(fallback);
                if active {
                    node["editor"] = json!(image_editor);
                }
            }
        }
    });
    tree(&layout)?;
    Ok(layout)
}

fn matching_area<'a>(tree: &'a Value, id: &Value, editor: &Value) -> Option<&'a Value> {
    match tree["kind"].as_str() {
        Some("area") if tree["id"] == *id && tree["editor"] == *editor => Some(tree),
        Some("split") => matching_area(&tree["first"], id, editor)
            .or_else(|| matching_area(&tree["second"], id, editor)),
        _ => None,
    }
}

fn adopt(value: &Value) -> Result<Value> {
    let mut output = Map::new();
    for (name, _) in WORKSPACES {
        let mut incoming = value["layouts"][name].clone();
        let current = &value["current"][name];
        visit_areas(&mut incoming, &mut |pane| {
            if let Some(previous) = matching_area(current, &pane["id"], &pane["editor"]) {
                pane["states"] = previous["states"].clone();
            }
        });
        tree(&incoming)?;
        output.insert(name.into(), incoming);
    }
    Ok(Value::Object(output))
}

pub(super) fn normalize(operation: &str, value: &Value) -> Result<Value> {
    match operation {
        "workspace-file" => Ok(json!({
            "format":"arachne-workspaces","version":1,"layouts":portable_layouts(value)?
        })),
        "workspace-import"
            if value["format"] == "arachne-workspaces" && value["version"].as_f64() == Some(1.) =>
        {
            portable_layouts(&value["layouts"])
        }
        "workspace-import" => Err("请选择受支持的阿拉克涅工作区布局文件".into()),
        "workspace-preset" => preset(value),
        "workspace-migrate" => migrate_layer_editors(value),
        "workspace-adopt" => adopt(value),
        _ => unreachable!(),
    }
}
