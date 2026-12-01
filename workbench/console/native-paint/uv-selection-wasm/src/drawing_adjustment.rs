//! Shared adjustment controls, defaults, and project validation.

use super::adjustment_hue::{hue_center, hue_weight, HUES, HUE_FALLOFF, HUE_WIDTH};
use super::drawing_style::{integer, rgb};
use serde_json::{json, Map, Value};
use std::fmt::Write;
use std::sync::LazyLock;

const INVALID: &str = "图像调整参数无效";
pub(super) const MAX_CURVE_POINTS: usize = 16;
pub(super) const CHANNELS: &[(&str, &str)] = &[
    ("rgb", "RGB"),
    ("red", "红色"),
    ("green", "绿色"),
    ("blue", "蓝色"),
];
static SCHEMA: LazyLock<Value> = LazyLock::new(schema);

fn number(label: &str, initial: f64, min: f64, max: f64, step: f64) -> Value {
    json!({"label": label, "initial": initial, "min": min, "max": max, "step": step})
}

fn whole(label: &str, initial: i32, min: i32, max: i32) -> Value {
    number(label, initial.into(), min.into(), max.into(), 1.0)
}

fn choice(label: &str, initial: &str, values: &[(&str, &str)]) -> Value {
    json!({"label": label, "initial": initial, "choices": values})
}

fn color(label: &str, initial: &str) -> Value {
    json!({"label": label, "initial": initial, "type": "color"})
}

fn checkbox(label: &str, initial: bool) -> Value {
    json!({"label": label, "initial": initial, "type": "checkbox"})
}

fn options(mut field: Value, options: Value) -> Value {
    field
        .as_object_mut()
        .unwrap()
        .extend(options.as_object().unwrap().clone());
    field
}

fn bank_control(bank: &Value) -> Value {
    let values: Map<_, _> = bank["fields"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(name, field)| (name.clone(), field["initial"].clone()))
        .collect();
    let banks: Map<_, _> = bank["ranges"]
        .as_array()
        .unwrap()
        .iter()
        .map(|range| {
            (
                range[0].as_str().unwrap().to_owned(),
                Value::Object(values.clone()),
            )
        })
        .collect();
    json!({"label": "分区参数", "initial": banks})
}

fn schema() -> Value {
    let hues = HUES.iter().map(|&(id, label, _)| (id, label));
    let hue_range: Vec<_> = [("all", "全图")]
        .into_iter()
        .chain(hues.clone())
        .chain([("custom", "自定义")])
        .collect();
    let selective_range: Vec<_> = hues
        .chain([("white", "白色"), ("neutral", "中性色"), ("black", "黑色")])
        .collect();
    let bank_value = |label| whole(label, 0, -100, 100);
    let banks = json!({
        "colorBalance": {"label": "色调范围", "initial": "midtones",
            "ranges": [("shadows", "阴影"), ("midtones", "中间调"), ("highlights", "高光")],
            "fields": {"red": bank_value("青色／红色"), "green": bank_value("洋红／绿色"), "blue": bank_value("黄色／蓝色")}},
        "selectiveColor": {"label": "颜色族", "initial": "red", "ranges": selective_range,
            "fields": {"cyan": bank_value("青色"), "magenta": bank_value("洋红"), "yellow": bank_value("黄色"), "black": bank_value("黑色")}}
    });
    let curves: Map<_, _> = CHANNELS
        .iter()
        .map(|&(id, _)| (id.into(), json!([[0, 0], [255, 255]])))
        .collect();
    let adjustments = json!({
        "brightnessContrast": {"label": "亮度／对比度", "fields": {
            "brightness": whole("亮度", 0, -100, 100), "contrast": whole("对比度", 0, -100, 100)}},
        "levels": {"label": "色阶", "fields": {
            "channel": choice("通道", "rgb", CHANNELS), "inputBlack": whole("输入黑场", 0, 0, 254),
            "gamma": number("中间调", 1.0, 0.1, 5.0, 0.01), "inputWhite": whole("输入白场", 255, 1, 255),
            "outputBlack": whole("输出黑场", 0, 0, 255), "outputWhite": whole("输出白场", 255, 0, 255)}},
        "curves": {"label": "曲线", "fields": {"points": {"label": "控制点", "initial": curves}}},
        "hueSaturation": {"label": "色相／饱和度", "fields": {
            "range": options(choice("颜色范围", "all", &hue_range), json!({"optional": true})),
            "center": options(whole("色相中心", 0, 0, 360), json!({"optional": true, "show": "custom", "suffix": "°"})),
            "width": options(number("范围半宽", HUE_WIDTH, 1.0, 180.0, 1.0), json!({"optional": true, "show": "range", "suffix": "°"})),
            "falloff": options(number("过渡宽度", HUE_FALLOFF, 0.0, 180.0, 1.0), json!({"optional": true, "show": "range", "suffix": "°"})),
            "hue": whole("色相", 0, -180, 180), "saturation": whole("饱和度", 0, -100, 100), "lightness": whole("明度", 0, -100, 100)}},
        "colorBalance": {"label": "色彩平衡", "fields": {
            "preserve": checkbox("保持亮度", true), "tones": bank_control(&banks["colorBalance"])}},
        "selectiveColor": {"label": "可选颜色", "fields": {
            "method": choice("调整方式", "relative", &[("relative", "相对"), ("absolute", "绝对")]),
            "tones": bank_control(&banks["selectiveColor"])}},
        "gradientMap": {"label": "渐变映射", "fields": {
            "shadow": color("阴影颜色", "#000000"), "middle": color("中间色", "#808080"), "highlight": color("高光颜色", "#ffffff"),
            "midpoint": options(whole("中间色位置", 50, 1, 99), json!({"suffix": "%"})), "reverse": checkbox("反向", false)}},
        "exposure": {"label": "曝光度", "fields": {
            "exposure": number("曝光补偿", 0.0, -10.0, 10.0, 0.1), "offset": number("偏移量", 0.0, -0.5, 0.5, 0.01),
            "gamma": number("伽马", 1.0, 0.1, 5.0, 0.01)}},
        "blackWhite": {"label": "黑白", "fields": {
            "red": whole("红色", 21, -100, 200), "green": whole("绿色", 72, -100, 200), "blue": whole("蓝色", 7, -100, 200)}},
        "invert": {"label": "反相", "fields": {}},
        "posterize": {"label": "色调分离", "fields": {"steps": whole("色阶数", 4, 2, 256)}},
        "gaussianBlur": {"label": "高斯模糊", "filter": true, "fields": {
            "radius": options(number("半径（像素）", 12.0, 0.0, 256.0, 0.1), json!({"scrubSpeed": 0.5}))}},
        "unsharpMask": {"label": "USM 锐化", "filter": true, "fields": {
            "amount": options(whole("锐化数量", 100, 0, 500), json!({"suffix": "%"})),
            "radius": options(number("半径（像素）", 2.0, 0.1, 250.0, 0.1), json!({"scrubSpeed": 0.5})),
            "threshold": whole("阈值", 0, 0, 255)}}
    });
    let blend_groups = json!([
        ["", [["normal", "正常"]]],
        [
            "变暗",
            [
                ["darken", "变暗"],
                ["multiply", "正片叠底"],
                ["colorBurn", "颜色加深"],
                ["linearBurn", "线性加深"]
            ]
        ],
        [
            "变亮",
            [
                ["lighten", "变亮"],
                ["screen", "滤色"],
                ["colorDodge", "颜色减淡"],
                ["linearDodge", "线性减淡"]
            ]
        ],
        [
            "对比",
            [
                ["overlay", "叠加"],
                ["softLight", "柔光"],
                ["hardLight", "强光"]
            ]
        ],
        [
            "差值",
            [
                ["difference", "差值"],
                ["exclusion", "排除"],
                ["subtract", "减去"],
                ["divide", "划分"]
            ]
        ],
        [
            "颜色分量",
            [
                ["hue", "色相"],
                ["saturation", "饱和度"],
                ["color", "颜色"],
                ["luminosity", "明度"]
            ]
        ]
    ]);
    json!({"adjustments": adjustments, "banks": banks, "curveChannels": CHANNELS, "hueFamilies": HUES,
        "maxCurvePoints": MAX_CURVE_POINTS, "blendGroups": blend_groups})
}

pub(super) fn valid_curve(value: &Value) -> bool {
    value.as_array().is_some_and(|points| {
        (2..=MAX_CURVE_POINTS).contains(&points.len())
            && points[0][0].as_f64() == Some(0.0)
            && points[points.len() - 1][0].as_f64() == Some(255.0)
            && points.iter().all(|point| {
                point
                    .as_array()
                    .is_some_and(|xy| xy.len() == 2 && xy.iter().all(|v| integer(v, 0, 255)))
            })
            && points
                .windows(2)
                .all(|pair| pair[0][0].as_f64() < pair[1][0].as_f64())
    })
}

fn valid_bank(value: &Value, spec: &Value) -> bool {
    let expected = spec.as_object().unwrap();
    value.as_object().is_some_and(|bank| {
        bank.len() == expected.len()
            && expected.iter().all(|(key, value)| {
                let fields = value.as_object().unwrap();
                bank.get(key)
                    .and_then(Value::as_object)
                    .is_some_and(|actual| {
                        actual.len() == fields.len()
                            && fields.keys().all(|field| {
                                actual.get(field).is_some_and(|v| integer(v, -100, 100))
                            })
                    })
            })
    })
}

fn valid_field(key: &str, field: &Value, value: &Value) -> bool {
    match (key, field["type"].as_str()) {
        (_, Some("color")) => rgb(value),
        (_, Some("checkbox")) => value.is_boolean(),
        ("points", _) => value.as_object().is_some_and(|curves| {
            curves.len() == CHANNELS.len()
                && CHANNELS
                    .iter()
                    .all(|(channel, _)| valid_curve(&value[*channel]))
        }),
        ("tones", _) => valid_bank(value, &field["initial"]),
        _ => {
            if let Some(choices) = field["choices"].as_array() {
                return choices.iter().any(|choice| &choice[0] == value);
            }
            let min = field["min"].as_f64().unwrap();
            let max = field["max"].as_f64().unwrap();
            value.as_f64().is_some_and(|n| {
                (min..=max).contains(&n)
                    && (field["step"].as_f64() != Some(1.0) || n.fract() == 0.0)
            })
        }
    }
}

fn fields(kind: &str) -> Option<&'static Map<String, Value>> {
    SCHEMA["adjustments"][kind]["fields"].as_object()
}

pub(super) fn validate(value: &Value) -> Result<(), String> {
    let actual = value.as_object().ok_or(INVALID)?;
    let kind = value["type"].as_str().ok_or(INVALID)?;
    let fields = fields(kind).ok_or(INVALID)?;
    if actual
        .keys()
        .any(|key| key != "type" && !fields.contains_key(key))
    {
        return Err(INVALID.into());
    }
    for (key, field) in fields {
        match actual.get(key) {
            None if field["optional"] == true => (),
            Some(value) if valid_field(key, field, value) => (),
            _ => return Err(format!("{INVALID}：{}", field["label"].as_str().unwrap())),
        }
    }
    if kind == "levels" && value["inputBlack"].as_f64() >= value["inputWhite"].as_f64() {
        return Err("输入黑场必须低于白场".into());
    }
    Ok(())
}

fn ramp(adjustment: &Value) -> Option<String> {
    match adjustment["type"].as_str()? {
        "gradientMap" => {
            let mut colors = ["shadow", "middle", "highlight"].map(|key| &adjustment[key]);
            if !colors.iter().all(|value| rgb(value)) {
                return None;
            }
            let mut position = adjustment["midpoint"].as_f64()?;
            if adjustment["reverse"].as_bool()? {
                colors.reverse();
                position = 100.0 - position;
            }
            let [a, b, c] = colors.map(|value| value.as_str().unwrap());
            Some(format!("linear-gradient(90deg,{a},{b} {position}%,{c})"))
        }
        "hueSaturation" => {
            let center = hue_center(
                adjustment["range"].as_str().unwrap_or("all"),
                adjustment["center"].as_f64(),
            )? as f32;
            let width = adjustment["width"].as_f64().unwrap_or(HUE_WIDTH) as f32;
            let falloff = adjustment["falloff"].as_f64().unwrap_or(HUE_FALLOFF) as f32;
            let mut shading = String::from("linear-gradient(90deg");
            for i in 0..=72 {
                let shade =
                    0.78 * (1.0 - f64::from(hue_weight(i as f32 * 5.0, center, width, falloff)));
                let _ = write!(
                    shading,
                    ",rgb(0 0 0 / {shade:.3}) {}%",
                    f64::from(i) / 72.0 * 100.0
                );
            }
            shading.push(')');
            Some(shading)
        }
        _ => None,
    }
}

pub(super) fn process(bytes: &[u8]) -> Value {
    let Ok(request) = serde_json::from_slice::<Value>(bytes) else {
        return json!({"error": INVALID});
    };
    let kind = request["kind"].as_str().unwrap_or("");
    match request["operation"].as_str() {
        Some("schema") => SCHEMA.clone(),
        Some("ramp") => json!(ramp(&request["value"])),
        Some("new") => {
            let Some(fields) = fields(kind) else {
                return json!({"error": "请选择有效的图像调整"});
            };
            let mut value = Map::with_capacity(fields.len() + 1);
            value.insert("type".into(), json!(kind));
            value.extend(
                fields
                    .iter()
                    .map(|(key, val)| (key.clone(), val["initial"].clone())),
            );
            Value::Object(value)
        }
        Some("field") => {
            let key = request["key"].as_str().unwrap_or("");
            json!(fields(kind)
                .and_then(|fields| fields.get(key))
                .is_some_and(|field| valid_field(key, field, &request["value"])))
        }
        Some("check") => validate(&request["value"])
            .map_or_else(|error| json!({"error": error}), |()| Value::Null),
        _ => json!({"error": INVALID}),
    }
}
