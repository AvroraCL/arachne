//! Named, selective views of one drawing. Never serialize the layer content,
//! source files, masks or stroke history into a comp.
use super::document_command::valid_name;
use super::drawing_blend_mode::drawing_blend_mode;
use super::layer_batch::{identifier, LAYER_LIMIT};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

const BAD: &str = "图层复合数据无效";
const APPEARANCE: [&str; 4] = ["blend", "opacity", "styles", "blendIf"];
const POSITION: [&str; 4] = ["x", "y", "gradientTransform", "maskTransform"];
fn flags(view: &Value) -> Result<[bool; 3], &'static str> {
    let mut f = [false; 3];
    for (i, key) in ["visibility", "position", "appearance"].iter().enumerate() {
        f[i] = view[key].as_bool().ok_or(BAD)?;
    }
    if !f.contains(&true) {
        return Err("请至少选择一项图层属性");
    }
    Ok(f)
}
fn numbers(v: &Value, n: usize) -> bool {
    v.as_array()
        .is_some_and(|a| a.len() == n && a.iter().all(|x| x.as_f64().is_some_and(f64::is_finite)))
}
pub(super) fn validate(views: &[Value]) -> Result<(), &'static str> {
    let mut seen = HashSet::new();
    for view in views {
        let name = valid_name(&view["name"]).ok_or(BAD)?;
        if !seen.insert(name) || view.as_object().ok_or(BAD)?.len() != 5 {
            return Err(BAD);
        }
        let [visible, pos, style] = flags(view)?;
        let rows = view["layers"]
            .as_array()
            .filter(|l| l.len() <= LAYER_LIMIT)
            .ok_or(BAD)?;
        let mut ids = HashSet::new();
        for row in rows {
            let id = row["id"].as_str().filter(|s| identifier(s)).ok_or(BAD)?;
            let kind = row["kind"].as_str().ok_or(BAD)?;
            if !ids.insert(id)
                || !matches!(
                    kind,
                    "image" | "pixel" | "gradient" | "shape" | "group" | "adjustment"
                )
            {
                return Err(BAD);
            }
            for (k, v) in row.as_object().ok_or(BAD)? {
                let valid = match k.as_str() {
                    "id" | "kind" => true,
                    "visible" => visible && v.is_boolean(),
                    "x" | "y" => pos && matches!(kind, "image" | "shape") && v.is_number(),
                    "maskTransform" => pos && numbers(v, 6),
                    "gradientTransform" => pos && kind == "gradient" && numbers(v, 6),
                    "shift" => pos && kind == "pixel" && numbers(v, 2),
                    "opacity" => style && v.as_f64().is_some_and(|n| (0.0..=1.0).contains(&n)),
                    "blend" => {
                        style
                            && v.as_str().is_some_and(|s| {
                                drawing_blend_mode(s).is_ok()
                                    && (s != "passThrough" || kind == "group")
                            })
                    }
                    "styles" | "blendIf" => style,
                    _ => false,
                };
                if !valid {
                    return Err(BAD);
                }
            }
            if visible != row["visible"].is_boolean()
                || style != row["opacity"].is_number()
                || style != row["blend"].is_string()
            {
                return Err(BAD);
            }
            super::drawing_style::validate_layer(row, kind, &Map::new())?;
        }
    }
    Ok(())
}

pub(super) fn plan(
    mut views: Vec<Value>,
    layers: Vec<Value>,
    command: &str,
    mut options: Value,
) -> Result<Value, &'static str> {
    let name = valid_name(&options["name"]).ok_or("请输入图层复合名称")?;
    let index = views.iter().position(|v| v["name"] == name);
    if command == "saveComp" || command == "updateComp" {
        if command == "saveComp" && index.is_some() {
            return Err("同名图层复合已存在，请使用更新");
        }
        if command == "updateComp" && index.is_none() {
            return Err("图层复合不存在");
        }
        let [visible, pos, style] = flags(&options)?;
        let mut rows = Vec::new();
        for layer in layers {
            let mut row = json!({"id":layer["id"],"kind":layer["kind"]});
            if visible {
                row["visible"] = layer["visible"].clone();
            }
            for key in POSITION
                .into_iter()
                .filter(|_| pos)
                .chain(APPEARANCE.into_iter().filter(|_| style))
            {
                if let Some(val) = layer.get(key) {
                    row[key] = val.clone();
                }
            }
            rows.push(row);
        }
        options["layers"] = Value::Array(rows);
        if let Some(i) = index {
            views[i] = options;
        } else {
            views.push(options);
        }
        validate(&views)?;
        return Ok(json!({"views":views}));
    }
    let i = index.ok_or("图层复合不存在")?;
    if command == "removeComp" {
        views.remove(i);
        return Ok(json!({"views":views}));
    }
    if command != "applyComp" {
        return Err(BAD);
    }
    let view = &views[i];
    let [visible, pos, style] = flags(view)?;
    let current: HashMap<_, _> = layers
        .iter()
        .map(|l| (l["id"].as_str().unwrap_or(""), l))
        .collect();
    let mut edits = vec![];
    for row in view["layers"].as_array().ok_or(BAD)? {
        let Some(layer) = current.get(row["id"].as_str().ok_or(BAD)?) else {
            continue;
        };
        if layer["kind"] != row["kind"] {
            continue;
        }
        let mut patch = json!({});
        if visible && row["visible"] != layer["visible"] {
            patch["visible"] = row["visible"].clone();
        }
        for k in APPEARANCE
            .into_iter()
            .filter(|_| style)
            .chain(POSITION.into_iter().filter(|_| pos))
        {
            if row[k] != layer[k] {
                patch[k] = row[k].clone();
            }
        }
        if row.get("shift").is_some() || patch != json!({}) {
            edits.push(json!({"id":row["id"],"patch":patch,"shift":row["shift"]}));
        }
    }
    Ok(json!({"edits":edits}))
}
