//! Validation shared between the desktop profile store and the browser.

use serde_json::{json, Map, Value};
use std::collections::HashSet;

#[cfg(target_arch = "wasm32")]
#[path = "workspace_layout.rs"]
mod workspace_layout;

const WORKSPACES: [(&str, &str); 3] = [
    ("modeling", "建模"),
    ("material", "材质"),
    ("drawing", "绘制"),
];
const EDITORS: [(&str, &str); 13] = [
    ("viewport", "三维视口"),
    ("image", "二维图像编辑器"),
    ("uv", "UV 编辑器"),
    ("renderResult", "渲染结果"),
    ("shader", "材质节点编辑器"),
    ("scene", "大纲视图"),
    ("properties", "材质属性"),
    ("layers", "材质图层"),
    ("imageProperties", "图像属性"),
    ("imageLayers", "图像图层"),
    ("library", "资源库"),
    ("renderSettings", "属性编辑器"),
    ("console", "AI 控制台"),
];

type Result<T> = std::result::Result<T, String>;

fn merge(
    input: &Value,
    mut defaults: Value,
    invalid: &str,
    unknown: impl Fn(&str) -> String,
) -> Result<Value> {
    let input = input.as_object().ok_or_else(|| invalid.to_owned())?;
    for (key, value) in input {
        let target = defaults.get_mut(key).ok_or_else(|| unknown(key))?;
        *target = value.clone();
    }
    Ok(defaults)
}

fn in_range(value: &Value, min: f64, max: f64, integer: bool) -> bool {
    value
        .as_f64()
        .is_some_and(|value| (min..=max).contains(&value) && (!integer || value.fract() == 0.))
}

fn choices(input: &Value, key: &str, options: &[&str], message: &str) -> Result<()> {
    if input[key]
        .as_str()
        .is_some_and(|value| options.contains(&value))
    {
        Ok(())
    } else {
        Err(format!("{message}{key}"))
    }
}

fn preferences(input: &Value) -> Result<Value> {
    const UNKNOWN: &str = "设置包含未知选项";
    let value = merge(
        input,
        json!({"density":"compact","motion":"system","startupArea":"last",
        "autoDetail":true,"detailDelay":900}),
        UNKNOWN,
        |_| UNKNOWN.into(),
    )?;
    let invalid = "设置选项无效：";
    choices(&value, "density", &["compact", "comfortable"], invalid)?;
    choices(&value, "motion", &["system", "full", "reduced"], invalid)?;
    choices(
        &value,
        "startupArea",
        &["last", "modeling", "material", "drawing"],
        invalid,
    )?;
    if !value["autoDetail"].is_boolean() {
        return Err("4K 预览开关无效".into());
    }
    if !in_range(&value["detailDelay"], 300., 5000., true) {
        return Err("设置数值超出范围".into());
    }
    Ok(value)
}

fn brush(input: &Value) -> Result<Value> {
    const UNKNOWN: &str = "设置包含未知选项";
    let value = merge(
        input,
        json!({"worldRadius":0.22,"uvRadius":48,"hardness":0.75,"opacity":1,
        "pressure":true,"mirror":false}),
        UNKNOWN,
        |_| UNKNOWN.into(),
    )?;
    for (key, min, max, integer) in [
        ("worldRadius", 0.02, 0.65, false),
        ("uvRadius", 2., 256., true),
        ("hardness", 0., 1., false),
        ("opacity", 0.05, 1., false),
    ] {
        if !in_range(&value[key], min, max, integer) {
            return Err("设置数值超出范围".into());
        }
    }
    if !value["pressure"].is_boolean() || !value["mirror"].is_boolean() {
        return Err("画笔开关无效".into());
    }
    Ok(value)
}

fn display(input: &Value) -> Result<Value> {
    let value = merge(
        input,
        json!({
            "background":"gradient","backgroundColor":"#292929","backgroundTop":"#484848",
            "environment":"studio","environmentStrength":0.35,"lightStrength":1,"rotation":0,
            "exposure":0,"ground":false,"groundColor":"#4a4a4a","groundHeight":0,"groundRoughness":0.7,
            "grid":true,"samples":32,"resolution":0.65,"denoise":true,"bounces":6
        }),
        "空间设置无效",
        |key| format!("未知空间设置：{key}"),
    )?;
    choices(
        &value,
        "background",
        &["solid", "gradient", "transparent"],
        "空间选项无效：",
    )?;
    choices(
        &value,
        "environment",
        &["studio", "soft", "daylight"],
        "空间选项无效：",
    )?;
    for key in ["backgroundColor", "backgroundTop", "groundColor"] {
        if !value[key]
            .as_str()
            .and_then(|color| color.strip_prefix('#'))
            .is_some_and(|color| {
                color.len() == 6 && color.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
        {
            return Err("颜色格式无效".into());
        }
    }
    for (key, min, max) in [
        ("environmentStrength", 0., 3.),
        ("lightStrength", 0., 4.),
        ("rotation", 0., 360.),
        ("exposure", -4., 4.),
        ("groundHeight", -0.5, 0.5),
        ("groundRoughness", 0., 1.),
        ("samples", 4., 128.),
        ("resolution", 0.25, 1.),
        ("bounces", 2., 12.),
    ] {
        if !in_range(&value[key], min, max, false) {
            return Err(format!("空间数值超出范围：{key}"));
        }
    }
    if ["samples", "bounces"]
        .iter()
        .any(|&key| value[key].as_f64().unwrap().fract() != 0.)
    {
        return Err("采样和反弹次数必须为整数".into());
    }
    for key in ["ground", "grid", "denoise"] {
        if !value[key].is_boolean() {
            return Err(format!("空间开关无效：{key}"));
        }
    }
    Ok(value)
}

fn settings(raw: &Value) -> Result<Value> {
    let invalid = || "请选择有效的阿拉克涅设置文件".to_owned();
    let object = raw.as_object().ok_or_else(invalid)?;
    if raw["version"].as_f64() != Some(1.)
        || object
            .keys()
            .any(|key| !["version", "preferences", "brush", "display"].contains(&key.as_str()))
        || ["preferences", "brush", "display"]
            .iter()
            .any(|&key| !raw[key].is_object())
    {
        return Err(invalid());
    }
    Ok(
        json!({"version":1,"preferences":preferences(&raw["preferences"])?,
        "brush":brush(&raw["brush"])?,"display":display(&raw["display"])?}),
    )
}

fn tree(tree: &Value) -> Result<()> {
    fn visit<'a>(
        node: &'a Value,
        depth: usize,
        ids: &mut HashSet<&'a str>,
        count: &mut usize,
    ) -> Result<()> {
        let id = node["id"].as_str().filter(|id| {
            (1..=100).contains(&id.len())
                && id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
        });
        if depth > 16 || !id.is_some_and(|id| ids.insert(id)) {
            return Err("区域布局编号无效".into());
        }
        if node["kind"] == "area" {
            *count += 1;
            if *count > 24
                || !node["states"].is_object()
                || !node["editor"]
                    .as_str()
                    .is_some_and(|editor| EDITORS.iter().any(|(id, _)| *id == editor))
            {
                return Err("编辑器类型或区域数量无效".into());
            }
            return Ok(());
        }
        if node["kind"] != "split"
            || !matches!(node["axis"].as_str(), Some("x" | "y"))
            || !in_range(&node["ratio"], 0.05, 0.95, false)
        {
            return Err("区域分割比例无效".into());
        }
        visit(&node["first"], depth + 1, ids, count)?;
        visit(&node["second"], depth + 1, ids, count)
    }
    visit(tree, 0, &mut HashSet::new(), &mut 0)?;
    let json = serde_json::to_string(tree).map_err(|error| error.to_string())?;
    if json.encode_utf16().count() > 1024 * 1024 {
        return Err("布局视图状态过大".into());
    }
    Ok(())
}

fn layout(raw: &Value) -> Result<Value> {
    let active = raw["activeWorkspace"]
        .as_str()
        .filter(|name| WORKSPACES.iter().any(|(id, _)| id == name));
    if raw["layerEditorVersion"].as_f64() != Some(2.) || active.is_none() {
        return Err("本机工作区布局格式无效".into());
    }
    let mut value = Map::new();
    for (name, _) in WORKSPACES {
        tree(&raw[name])?;
        value.insert(name.into(), raw[name].clone());
    }
    value.insert("activeWorkspace".into(), json!(active));
    value.insert("layerEditorVersion".into(), json!(2));
    Ok(Value::Object(value))
}

pub(crate) fn normalize(operation: &str, value: &Value) -> Result<Value> {
    match operation {
        "preferences" => preferences(value),
        "brush" => brush(value),
        "display" => display(value),
        "settings" => settings(value),
        "catalog" => {
            let labels = |entries: &[(&str, &str)]| {
                entries
                    .iter()
                    .map(|&(id, label)| (id.to_owned(), json!(label)))
                    .collect::<Map<_, _>>()
            };
            Ok(json!({"workspaces":labels(&WORKSPACES),"editors":labels(&EDITORS)}))
        }
        "layout" => layout(value),
        "tree" => tree(value).map(|()| Value::Null),
        #[cfg(target_arch = "wasm32")]
        "workspace-file" | "workspace-import" | "workspace-preset" | "workspace-migrate" | "workspace-adopt" => {
            workspace_layout::normalize(operation, value)
        }
        _ => Err("本机工作区设置请求无效".into()),
    }
}
