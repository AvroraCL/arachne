//! Validate persistent material layer properties and provide the matching control schema.
use super::{
    material_graph::{color, paint_channel_type, valid_paint_channel},
    source_materials::check_projector,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::{collections::HashSet, sync::LazyLock};

const ATTRIBUTES: &str = "不支持的属性";
const LAYER: &str = "图层属性无效";
const STACK: &str = "底层或图层数量无效";
const LEGACY: &[&str] = &["color", "metallic", "roughness"];
pub(crate) const EFFECT_LIMIT: usize = 12;

pub(super) const MASK_FIELDS: &[&str] = &[
    "mask",
    "maskBase",
    "maskEnabled",
    "maskEffects",
    "maskStrokes",
    "maskStrokeOrder",
];
pub(super) const FOLDER_FIELDS: &[&str] = &[
    "geometryMask",
    "name",
    "visible",
    "locked",
    "opacity",
    "mask",
    "maskBase",
    "maskEnabled",
    "maskEffects",
    "maskStrokeOrder",
];
const EDITABLE_LAYER_FIELDS: &[&str] = &[
    "anchorPoint",
    "materialControls",
    "layerEffects",
    "channelOpacity",
    "channelBlend",
    "channels",
    "values",
    "x",
    "y",
    "scale",
    "rotation",
    "image",
    "blend",
    "maps",
    "tiling",
    "fillProjection",
    "projector",
    "space",
    "uvScale",
    "materialId",
    "documentMaps",
];

pub(super) fn material_edit_field(field: &str, is_group: bool) -> bool {
    FOLDER_FIELDS.contains(&field) || !is_group && EDITABLE_LAYER_FIELDS.contains(&field)
}

pub const LAYER_LIMIT: usize = crate::capacity::MATERIAL_LAYERS;

pub(super) fn identifier(id: &str) -> bool {
    (1..=100).contains(&id.len())
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

pub(super) fn initial_layer(
    new_id: &Value,
    kind: &str,
    parent: &Value,
) -> Result<Value, &'static str> {
    let id = new_id
        .as_str()
        .filter(|id| identifier(id))
        .ok_or("图层编号无效")?;
    let title = match kind {
        "group" => "文件夹",
        "fill" => "填充层",
        "decal" => "贴花层",
        "paint" => "绘制层",
        _ => return Err(LAYER),
    };
    if kind == "group" {
        return Ok(json!({"id":id,"kind":kind,"name":title,"visible":true,"parentId":parent}));
    }
    let paint = kind == "paint";
    Ok(json!({
        "name":title,"visible":true,"opacity":1,"blend":"normal",
        "channels":{"color":true,"metallic":paint,"roughness":paint},
        "values":default_values(),"x":0.5,"y":0.5,"scale":1,"rotation":0,"mask":null,
        "kind":kind,"id":id
    }))
}

#[cfg(not(target_arch = "wasm32"))]
#[path = "../../material_fill.rs"]
pub(crate) mod fill;

pub(super) fn default_values() -> Value {
    json!({"color":"#262a30","metallic":0,"roughness":0.46})
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn material_mask_present(
    image: bool,
    base: f64,
    strokes: usize,
    effects: usize,
    explicit: bool,
) -> bool {
    // Unset is NaN. White is the renderer's neutral default, but every
    // lower base attenuates the layer even without an explicit mask flag.
    image || (0.0..1.0).contains(&base) || strokes != 0 || effects != 0 || explicit
}

static SCHEMA: LazyLock<Value> = LazyLock::new(|| {
    let mut schema = json!({
        "maskFields": MASK_FIELDS,
        "folderFields": FOLDER_FIELDS,
        "layerFields": FOLDER_FIELDS.iter().chain(EDITABLE_LAYER_FIELDS).collect::<Vec<_>>(),
        "defaultValues": default_values(),
        "maskLimit": EFFECT_LIMIT,
        "maskLabels": {
            "texture":"纹理填充","colorId":"颜色 ID","compare":"通道比较",
            "fill":"填充效果", "paint":"绘制效果",
            "invert":"反相", "levels":"色阶", "height":"位置渐变", "facing":"表面朝向",
            "edgeWear":"边缘磨损", "microRelief":"微表面曲率", "surfaceNoise":"表面噪声", "anchor":"引用锚点",
            "hsl":"色相 / 饱和度（HSL）", "gradientMap":"渐变映射", "replaceColor":"颜色替换",
            "directionalBlur":"方向模糊", "blur":"模糊", "sharpen":"锐化", "dilate":"膨胀", "erode":"腐蚀", "outline":"提取轮廓",
            "chipping":"斑驳掉漆", "rust":"锈蚀", "oil":"油污", "dust":"积灰"
        },
        "maskBlends":[["replace","替换"],["multiply","相乘"],["add","相加"],["subtract","相减"],["max","取大"],["min","取小"]],
        "maskGenerators":{
            "edgeWear":[
                {"key":"edge","label":"边缘类型","value":"convex","choices":[["convex","凸边"],["concave","凹边"],["both","凹凸边"]]},
                {"key":"angle","label":"最小折角 (°)","value":20,"min":1,"max":170,"step":1,"dragSpeed":1},
                {"key":"width","label":"磨损宽度 (%)","value":2,"min":0.05,"max":20,"step":"any","dragSpeed":0.05},
                {"key":"softness","label":"边缘柔和度","value":0.65,"min":0.01,"max":1,"step":"any"}
            ],
            "surfaceNoise":[
                {"key":"scale","label":"噪声密度","value":36,"min":1,"max":256,"step":"any","dragSpeed":0.5},
                {"key":"threshold","label":"噪声阈值","value":0.48,"min":0,"max":1,"step":"any"},
                {"key":"softness","label":"噪声过渡","value":0.35,"min":0.01,"max":1,"step":"any"},
                {"key":"seed","label":"随机种子","value":1,"min":0,"max":65535,"step":1,"integer":true,"dragSpeed":1}
            ]
        },
        "maskDefaults":{
            "texture":{"pattern":"checker","projection":"uv","scale":6,"rotation":0,"offsetX":0,"offsetY":0,"blend":"replace"},
            "compare":{"input":"roughness","against":"value","test":"greater","threshold":0.5,"tolerance":0,"softness":0.1,"blend":"replace"},
            "gradientMap":{"shadows":"#122039","midtones":"#bf7157","highlights":"#fff3cd","midpoint":0.5,"blend":"replace"},
            "replaceColor":{"from":"#ff8000","to":"#3789da","tolerance":10,"softness":5,"blend":"replace"},
            "fill":{"value":1,"color":"#ffffff","blend":"replace"},
            "paint":{"brushes":[],"blend":"replace"},
            "levels":{"black":0.15,"white":0.85,"gamma":1,"outBlack":0,"outWhite":1,"blend":"replace"},
            "height":{"axis":"z","center":0.38,"feather":0.25,"blend":"multiply"},
            "facing":{"axis":"z","center":0.7,"feather":0.25,"blend":"multiply"}
        },
        "channelBlends":[
            ["normal","正常"],["passthrough","穿透"],["multiply","正片叠底"],["screen","滤色"],["overlay","叠加"],
            ["add","相加"],["subtract","相减"],["darken","取较小值"],["lighten","取较大值"],["difference","差值"]
        ],
        "normalBlends":[["normal","替换"],["normalCombine","叠加法线细节"]]
    });
    let radius = json!({"key":"radius","label":"半径 (1K 像素)","value":3,"min":1,"max":12,"step":1,"integer":true,"dragSpeed":0.2});
    let generators = &mut schema["maskGenerators"];
    for kind in ["blur","dilate","erode","outline"] {
        generators[kind] = json!([radius]);
    }
    generators["microRelief"] = json!([radius, generators["edgeWear"][0],
        {"key":"height","label":"下层高度权重","value":4,"min":0,"max":32,"step":"any"},
        {"key":"normal","label":"下层法线权重","value":1,"min":0,"max":32,"step":"any"}]);
    generators["directionalBlur"] = json!([radius,
        {"key":"angle","label":"角度 (°)","value":0,"min":-180,"max":180,"step":"any","dragSpeed":1}]);
    generators["hsl"] = json!([
        {"key":"hue","label":"色相 (°)","value":0,"min":-180,"max":180,"step":"any","dragSpeed":1},
        {"key":"saturation","label":"饱和度 (%)","value":0,"min":-100,"max":100,"step":"any","dragSpeed":0.5},
        {"key":"lightness","label":"明度 (%)","value":0,"min":-100,"max":100,"step":"any","dragSpeed":0.5}
    ]);
    generators["sharpen"] = json!([radius,
        {"key":"amount","label":"锐化强度","value":1,"min":0,"max":4,"step":"any"}]);
    let seed = generators["surfaceNoise"][3].clone();
    let angle = generators["edgeWear"][1].clone();
    let width = generators["edgeWear"][2].clone();
    for (kind, scale, threshold, bias, label) in [
        ("chipping", 80, 0.57, 0.72, "凸边偏好"),
        ("rust", 32, 0.52, 0.65, "缝隙偏好"),
        ("oil", 16, 0.58, 0.8, "垂直流痕"),
        ("dust", 24, 0.4, 0.9, "朝向影响"),
    ] {
        let mut fields = vec![
            json!({"key":"scale","label":"纹理密度","value":scale,"min":1,"max":256,"step":"any","dragSpeed":0.5}),
            json!({"key":"threshold","label":"分布阈值","value":threshold,"min":0,"max":1,"step":"any"}),
            json!({"key":"softness","label":"过渡宽度","value":0.28,"min":0.01,"max":1,"step":"any"}),
            json!({"key":"bias","label":label,"value":bias,"min":0,"max":1,"step":"any"}),
        ];
        if matches!(kind, "chipping" | "rust") {
            fields.extend([angle.clone(), width.clone()]);
        }
        if matches!(kind, "dust" | "oil") {
            fields.push(json!({"key":"axis","label":"向上方向","value":"z","choices":[["z","+Z"],["-z","−Z"],["y","+Y"],["-y","−Y"],["x","+X"],["-x","−X"]]}));
        }
        fields.push(seed.clone());
        generators[kind] = Value::Array(fields);
    }
    schema
});

pub(super) fn schema() -> &'static Value {
    &SCHEMA
}

fn fields(
    value: &Value,
    accept: impl Fn(&str) -> bool,
) -> Result<&Map<String, Value>, &'static str> {
    value
        .as_object()
        .filter(|map| map.keys().all(|key| accept(key)))
        .ok_or(ATTRIBUTES)
}

fn in_range(value: &Value, min: f64, max: f64) -> bool {
    value.as_f64().is_some_and(|n| (min..=max).contains(&n))
}

fn unit(value: &Value) -> bool {
    in_range(value, 0.0, 1.0)
}

fn includes_value(choices: &Value, value: &Value) -> bool {
    choices
        .as_array()
        .is_some_and(|choices| choices.iter().any(|choice| &choice[0] == value))
}

pub(super) fn layer_values(value: &Value) -> bool {
    value.as_object().is_some_and(|map| {
        LEGACY.iter().all(|key| map.contains_key(*key))
            && map
                .iter()
                .all(|(key, value)| match paint_channel_type(key) {
                    Some("color") => color(value),
                    Some(_) => unit(value),
                    None => false,
                })
    })
}

pub(super) fn layer_channels(value: &Value) -> bool {
    value.as_object().is_some_and(|map| {
        LEGACY.iter().all(|key| map.contains_key(*key))
            && map
                .iter()
                .all(|(key, value)| valid_paint_channel(key) && value.is_boolean())
    })
}

fn blend(channel: &str, value: &Value) -> bool {
    if value=="passthrough" && matches!(channel,"normal"|"emission"){return false;}
    includes_value(
        &SCHEMA[if channel == "normal" {
            "normalBlends"
        } else {
            "channelBlends"
        }],
        value,
    )
}

fn check_mask_effects(effects: &Value) -> Result<(), &'static str> {
    let effects = effects
        .as_array()
        .filter(|effects| effects.len() <= EFFECT_LIMIT)
        .ok_or("蒙版效果栈最多包含 12 项")?;
    let mut ids = HashSet::new();
    for effect in effects {
        if !effect["enabled"].is_boolean() || !unit(&effect["opacity"]) {
            return Err("蒙版效果参数无效");
        }
        if effect.get("id").is_some_and(|id| {
            !id.as_str()
                .is_some_and(|id| identifier(id) && ids.insert(id))
        }) {
            return Err("蒙版效果编号无效或重复");
        }
        let mode = effect.get("blend");
        if mode.is_some_and(|mode| !includes_value(&SCHEMA["maskBlends"], mode)) {
            return Err("蒙版效果合成方式无效");
        }
        let common = |key: &str| matches!(key, "kind" | "id" | "enabled" | "opacity" | "blend");
        let kind = effect["kind"].as_str().unwrap_or_default();
        let scalar=|v:&Value| matches!(v.as_str(),Some("roughness"|"metallic"|"height"|"ao"|"alpha"));
        match kind {
            "texture" => {
                fields(effect,|k|common(k)||matches!(k,"asset"|"pattern"|"projection"|"rotation"|"scale"|"offsetX"|"offsetY"))?;
                if !matches!(effect["pattern"].as_str(),Some("image"|"checker"|"dots"|"stripes"))
                    || !matches!(effect["projection"].as_str(),Some("uv"|"xy"|"xz"|"yz"))
                    || (effect["pattern"]=="image")!=effect["asset"].is_string()
                    || !in_range(&effect["rotation"],-360.,360.) || !in_range(&effect["scale"],0.01,256.)
                    || !["offsetX","offsetY"].iter().all(|k|in_range(&effect[k],-10.,10.)) {
                    return Err("蒙版纹理或投影参数无效");
                }
            }
            "colorId" => {
                fields(effect,|k|common(k)||matches!(k,"asset"|"colors"|"tolerance"))?;
                if !effect["asset"].is_string() || !effect["tolerance"].as_u64().is_some_and(|n|n<=255)
                    || !effect["colors"].as_array().is_some_and(|a|(1..=32).contains(&a.len()) && a.iter().all(color)){
                    return Err("ID 蒙版参数无效");
                }
            }
            "compare" => {
                fields(effect,|k|common(k)||matches!(k,"input"|"against"|"test"|"threshold"|"softness"|"tolerance"))?;
                if !scalar(&effect["input"]) || !(scalar(&effect["against"]) || matches!(effect["against"].as_str(),Some("value"|"mask")))
                    || !matches!(effect["test"].as_str(),Some("greater"|"less"|"near"))
                    || !["threshold","softness","tolerance"].iter().all(|k|unit(&effect[k])){
                    return Err("通道比较参数无效");
                }
            }
            "gradientMap" => {
                fields(effect, |key| common(key) || matches!(key,"shadows"|"midtones"|"highlights"|"midpoint"))?;
                if !["shadows","midtones","highlights"].iter().all(|k|color(&effect[k]))
                    || !in_range(&effect["midpoint"],0.01,0.99) {
                    return Err("渐变颜色或中点无效");
                }
            }
            "replaceColor" => {
                fields(effect, |key| common(key) || matches!(key,"from"|"to"|"tolerance"|"softness"))?;
                if !color(&effect["from"]) || !color(&effect["to"])
                    || !in_range(&effect["tolerance"],0.,100.) || !in_range(&effect["softness"],0.,100.) {
                    return Err("替换颜色或容差无效");
                }
            }
            "fill" => {
                fields(effect, |key| common(key) || matches!(key,"value"|"color"))?;
                if !unit(&effect["value"]) || !color(&effect["color"]) {
                    return Err("填充效果颜色或灰度无效");
                }
            }
            "paint" => {
                fields(effect, |key| common(key) || key=="brushes")?;
                let brushes = effect["brushes"].as_array().filter(|v| v.len()<=1024)
                    .ok_or("绘制效果最多支持 1024 笔")?;
                let mut count = 0;
                for stroke in brushes {
                    fields(stroke, |k| matches!(k, "radius"|"value"|"color"|"erase"|"points"|"opacity"))?;
                    let points = stroke["points"].as_array().filter(|v| !v.is_empty())
                        .ok_or("绘制效果缺少笔触坐标")?;
                    count += points.len();
                    if count>65536 || !in_range(&stroke["radius"],1./4096.,0.25)
                        || !unit(&stroke["opacity"]) || !unit(&stroke["value"])
                        || !color(&stroke["color"]) || !stroke["erase"].is_boolean()
                        || !points.iter().all(|xy| xy.as_array().is_some_and(|p| p.len()==2 && p.iter().all(unit))) {
                        return Err("绘制效果笔触无效或超过 65536 个采样点");
                    }
                }
            }
            "invert" => {
                fields(effect, common)?;
            }
            "anchor" => {
                fields(effect, |key| {
                    common(key) || matches!(key, "source" | "channel")
                })?;
                if !effect["source"].is_string()
                    || !matches!(effect["channel"].as_str(), Some("coverage" | "luminance" | "mask" | "metallic" | "roughness" | "height" | "alpha" | "ao"))
                {
                    return Err("请选择锚点及其取样通道");
                }
            }
            "levels" => {
                fields(effect, |key| {
                    common(key) || matches!(key, "black" | "white" | "gamma" | "outBlack" | "outWhite" | "channel")
                })?;
                let (black, white) = (&effect["black"], &effect["white"]);
                if ["outBlack","outWhite"].iter().any(|k| effect.get(k).is_some_and(|v| !unit(v)))
                    || effect.get("channel").is_some_and(|c| !matches!(c.as_str(),
                        Some("color" | "red" | "green" | "blue" | "emission" | "roughness" | "metallic" | "height" | "alpha" | "ao")))
                    || !unit(black)
                    || !unit(white)
                    || white.as_f64().unwrap() - black.as_f64().unwrap() < 0.0001
                    || !in_range(&effect["gamma"], 0.1, 5.0)
                {
                    return Err("色阶需要有效的黑点、白点和中间调");
                }
            }
            "height" | "facing" => {
                fields(effect, |key| {
                    common(key) || matches!(key, "axis" | "center" | "feather")
                })?;
                if !matches!(
                    effect["axis"].as_str(),
                    Some("x" | "-x" | "y" | "-y" | "z" | "-z")
                ) || !unit(&effect["center"])
                    || !in_range(&effect["feather"], 0.01, 1.0)
                    || mode.is_none()
                {
                    return Err("几何蒙版参数无效");
                }
            }
            _ => {
                let specs = SCHEMA["maskGenerators"][kind]
                    .as_array()
                    .ok_or("不支持的蒙版效果")?;
                fields(effect, |key| {
                    common(key) || (key=="channel" && matches!(kind,"blur"|"sharpen"|"erode"|"dilate"|"directionalBlur")
                        && (effect[key]=="color" || scalar(&effect[key]))) || specs.iter().any(|spec| spec["key"] == key)
                })?;
                let valid = specs.iter().all(|spec| {
                    let value = &effect[spec["key"].as_str().unwrap()];
                    if let Some(choices) = spec.get("choices") {
                        includes_value(choices, value)
                    } else {
                        value.as_f64().is_some_and(|n| {
                            (spec["min"].as_f64().unwrap()..=spec["max"].as_f64().unwrap())
                                .contains(&n)
                                && (spec["integer"] != true || n.fract() == 0.0)
                        })
                    }
                });
                if mode.is_none() || !valid {
                    return Err("几何蒙版生成器参数无效");
                }
            }
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stack {
    base: Value,
    #[serde(default)]
    base_channels: Map<String, Value>,
    layers: Vec<Value>,
    assets: HashSet<String>,
    materials: HashSet<String>,
}

fn has_asset(assets: &HashSet<String>, value: &Value) -> bool {
    value.as_str().is_some_and(|id| assets.contains(id))
}

fn validate_layer(stack: &Stack, layer: &Value, invalid_anchor: bool) -> Result<(), String> {
    let kind = layer["kind"].as_str().ok_or(LAYER)?;
    // Layer names are stored in UTF-16 on the JS side, including names clipped at the limit.
    let name = layer["name"]
        .as_array()
        .filter(|name| name.len() <= 100)
        .ok_or(LAYER)?;
    let name = name
        .iter()
        .map(|character| character.as_u64().and_then(|n| u16::try_from(n).ok()))
        .collect::<Option<Vec<_>>>()
        .ok_or(LAYER)?;
    let name = String::from_utf16_lossy(&name);
    if name
        .trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
        .is_empty()
    {
        return Err(LAYER.into());
    }
    if !layer["visible"].is_boolean()
        || layer
            .get("locked")
            .is_some_and(|locked| !locked.is_boolean())
    {
        return Err(LAYER.into());
    }
    if !layer["mask"].is_null() && !has_asset(&stack.assets, &layer["mask"]) {
        return Err("蒙版素材不存在".into());
    }
    if layer.get("maskBase").is_some_and(|v| !unit(v))
        || layer.get("maskEnabled").is_some_and(|v| !v.is_boolean())
        || layer
            .get("maskStrokeOrder")
            .is_some_and(|v| !matches!(v.as_str(), Some("before" | "after")))
    {
        return Err("蒙版底色、顺序或启用状态无效".into());
    }
    if layer
        .get("anchorPoint")
        .is_some_and(|anchor| !matches!(kind, "paint" | "decal" | "fill") || !anchor.is_boolean())
    {
        return Err("只有绘制层、贴花层和填充层可发布涂装锚点".into());
    }
    // Store controls next to their targets. Copying a group or instantiating a
    // shelf preset needs no extra layer-ID remapping. No executable expressions.
    if let Some(controls) = layer.get("materialControls") {
        let valid = kind != "group" && controls.as_object().is_some_and(|map| {
            map.iter().all(|(k, name)| {
                matches!(k.as_str(), "color" | "roughness" | "metallic" | "height" | "opacity" | "rust" | "chipping")
                    && name.as_str().is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= 40
                        && !s.chars().any(char::is_control))
            })
        });
        if !valid {
            return Err("智能材质参数无效".into());
        }
    }
    if let Some(id) = layer.get("instanceId") {
        if !id.as_str().is_some_and(identifier) {
            return Err("图层实例编号无效".into());
        }
    }
    if let Some(mask)=layer.get("geometryMask").filter(|v|!v.is_null()) {
        fields(mask, |key| matches!(key,"objects"|"exclude"|"enabled"))?;
        if !mask["exclude"].is_boolean() || !mask["enabled"].is_boolean()
            || !mask["objects"].as_array().is_some_and(|v| v.len()<=65536 &&
                v.iter().all(|id| id.as_u64().is_some_and(|n| n<=i32::MAX as u64))) {
            return Err("几何蒙版的物体列表无效".into());
        }
    }
    if let Some(effects) = layer.get("layerEffects") {
        check_mask_effects(effects)?;
        if kind == "group" || effects.as_array().unwrap().iter().any(|e| {
            !matches!(e["kind"].as_str(), Some("hsl" | "gradientMap" | "replaceColor" | "directionalBlur" | "blur" | "sharpen" | "dilate" | "erode" | "fill" | "paint" | "levels"))
                || e["blend"] != "replace"
        }) {
            return Err("不支持的图层颜色效果或合成方式".into());
        }
    }
    if let Some(effects) = layer.get("maskEffects") {
        check_mask_effects(effects)?;
        if effects.as_array().unwrap().iter().any(|e| matches!(e["kind"].as_str(),Some("hsl"|"gradientMap"|"replaceColor"))) {
            return Err("颜色调整仅限图层效果".into());
        }
        for effect in effects.as_array().unwrap() {
            if let Some(id)=effect.get("asset").filter(|id|!id.is_null()) {
                if !has_asset(&stack.assets,id){return Err("蒙版效果引用的图片不存在".into());}
            }
        }
        if effects.as_array().unwrap().iter().any(|e| e["kind"]!="anchor" && e.get("channel").is_some()) {
            return Err("蒙版色阶只能调节灰度".into());
        }
        if invalid_anchor {
            return Err(format!(
                "「{name}」的蒙版引用了下层锚点。请保留来源在同一文件夹的下方，或先移除引用。"
            ));
        }
    }
    if layer.get("opacity").is_some_and(|opacity| !unit(opacity)) {
        return Err("图层不透明度须为 0 至 1".into());
    }
    if !layer["materialId"].is_null()
        && (kind != "fill"
            || !layer["materialId"]
                .as_str()
                .is_some_and(|id| stack.materials.contains(id)))
    {
        return Err("填充层引用的材质不存在".into());
    }
    if kind == "group" {
        return Ok(());
    }
    if !matches!(kind, "fill" | "decal" | "paint")
        || layer.get("blend").is_some_and(|mode| !blend("color", mode))
        || !unit(&layer["opacity"])
        || !layer_values(&layer["values"])
        || !layer_channels(&layer["channels"])
    {
        return Err(LAYER.into());
    }
    if kind == "decal"
        && (!has_asset(&stack.assets, &layer["image"])
            || !unit(&layer["x"])
            || !unit(&layer["y"])
            || !in_range(&layer["scale"], 0.01, 4.0)
            || !layer["rotation"].is_number())
    {
        return Err("贴花素材或变换无效".into());
    }
    let space = &layer["space"];
    if layer.get("space").is_some()
        && (kind != "decal" || space != "uv" || !layer["projector"].is_null())
    {
        return Err("画布图片须使用 UV 坐标".into());
    }
    if layer.get("uvScale").is_some_and(|scale| {
        space != "uv"
            || !scale.as_array().is_some_and(|scale| {
                scale.len() == 2
                    && scale.iter().all(|axis| {
                        axis.as_f64()
                            .is_some_and(|axis| (0.05..=8.0).contains(&axis.abs()))
                    })
            })
    }) {
        return Err("画布图片缩放无效".into());
    }
    if let Some(projector) = layer
        .get("projector")
        .filter(|projector| !projector.is_null())
    {
        if kind != "decal" {
            return Err("三维投影仅适用于贴花".into());
        }
        check_projector(Some(projector))?;
    }
    if let Some(opacity) = layer.get("channelOpacity") {
        if fields(opacity, valid_paint_channel)?
            .values()
            .any(|value| !unit(value))
        {
            return Err("通道不透明度须为 0 至 1".into());
        }
    }
    if let Some(blends) = layer.get("channelBlend") {
        if fields(blends, |key| key != "color" && valid_paint_channel(key))?
            .iter()
            .any(|(channel, mode)| !blend(channel, mode))
        {
            return Err("所选通道不支持该混合模式".into());
        }
    }
    if let Some(maps) = layer.get("maps") {
        if kind == "paint" {
            return Err("绘制层的通道由笔触写入".into());
        }
        if fields(maps, |key| {
            (key != "color" || kind == "fill") && valid_paint_channel(key)
        })?
        .values()
        .any(|id| !has_asset(&stack.assets, id))
        {
            return Err("属性贴图素材不存在".into());
        }
    }
    if let Some(projection) = layer.get("fillProjection").filter(|value| !value.is_null()) {
        fields(projection, |key| {
            matches!(key, "mode" | "scale" | "rotation" | "blend" | "offset" | "corners" | "bend")
        })?;
        if kind != "fill"
            || !matches!(projection["mode"].as_str(), Some("uv" | "triplanar" | "cylindrical" | "spherical" | "warp"))
            || projection.get("offset").is_some_and(|v| !v.as_array().is_some_and(|a|
                a.len() == 3 && a.iter().all(|x| in_range(x, -5., 5.))))
            || projection.get("bend").is_some_and(|v| !in_range(v, -1., 1.))
            || projection.get("corners").is_some_and(|v| !v.as_array().is_some_and(|a|
                a.len() == 4 && a.iter().all(|p| p.as_array().is_some_and(|xy|
                    xy.len() == 2 && xy.iter().all(|x| in_range(x, -1., 1.))))))
            || !in_range(&projection["scale"], 0.03125, 20.0)
            || !unit(&projection["blend"])
            || !projection["rotation"].as_array().is_some_and(|rotation| {
                rotation.len() == 3 && rotation.iter().all(|angle| in_range(angle, -360.0, 360.0))
            })
        {
            return Err("填充层投影参数无效".into());
        }
    }
    if let Some(tiling) = layer.get("tiling").filter(|value| !value.is_null()) {
        if kind != "fill" {
            return Err("平铺仅适用于填充层".into());
        }
        fields(tiling, |key| {
            matches!(
                key,
                "repeat" | "repeatY" | "rotation" | "offsetX" | "offsetY"
            )
        })?;
        if !in_range(&tiling["repeat"], 0.05, 32.0)
            || !in_range(
                tiling.get("repeatY").unwrap_or(&tiling["repeat"]),
                0.05,
                32.0,
            )
            || !in_range(&tiling["rotation"], -360.0, 360.0)
            || !in_range(&tiling["offsetX"], -1.0, 1.0)
            || !in_range(&tiling["offsetY"], -1.0, 1.0)
        {
            return Err("平铺参数无效".into());
        }
    }
    Ok(())
}

fn validate(
    stack: Stack,
    topology: impl FnOnce(&[Value]) -> Result<(Vec<usize>, Vec<bool>), &'static str>,
) -> Result<Vec<usize>, String> {
    if !stack
        .base_channels
        .keys()
        .all(|key| valid_paint_channel(key))
    {
        return Err(ATTRIBUTES.into());
    }
    if stack
        .base_channels
        .values()
        .any(|value| !value.is_boolean())
    {
        return Err("底层通道开关无效".into());
    }
    if stack.layers.len() > LAYER_LIMIT || !layer_values(&stack.base) {
        return Err(STACK.into());
    }
    let (order, invalid_anchors) = topology(&stack.layers)?;
    for (layer, invalid_anchor) in stack.layers.iter().zip(invalid_anchors) {
        validate_layer(&stack, layer, invalid_anchor)?;
    }
    Ok(order)
}

#[cfg(target_arch = "wasm32")]
pub(super) fn process(bytes: &[u8]) -> Value {
    match serde_json::from_slice(bytes)
        .map_err(|_| ATTRIBUTES.to_owned())
        .and_then(|stack| validate(stack, crate::layer_batch::material_topology))
    {
        Ok(order) => json!(order),
        Err(error) => json!({"error":error}),
    }
}

// Ignore gutters and empty UV space. RGB and emission are transported as
// sRGB bytes but their levels controls work in linear light.
pub(super) fn histogram(bytes: &[u8], offset: usize, width: usize, linearize: bool) -> Option<Vec<u32>> {
    if !matches!(width, 1 | 3) || offset > 15 - width || bytes.len() % 15 != 0 {
        return None;
    }
    let lut: [usize; 256] = std::array::from_fn(|byte| {
        if !linearize { return byte; }
        let v = byte as f64 / 255.;
        let value = if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) };
        (value * 255.).round() as usize
    });
    let mut bins = vec![0; 256];
    for pixel in bytes.chunks_exact(15).filter(|p| p[5] & 4 != 0) {
        for &byte in &pixel[offset..offset+width] {
            bins[lut[byte as usize]] += 1;
        }
    }
    Some(bins)
}
