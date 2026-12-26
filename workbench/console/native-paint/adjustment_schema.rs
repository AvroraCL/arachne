//! One adjustment catalog for drawing controls and native history labels.
use super::adjustment_hue::{HUES, HUE_FALLOFF, HUE_WIDTH};
use serde_json::{json, Map, Value};
use std::sync::LazyLock;

pub(super) const MAX_CURVE_POINTS: usize = 16;
pub(super) const CHANNELS: &[(&str, &str)] = &[
    ("rgb", "RGB"),
    ("red", "红色"),
    ("green", "绿色"),
    ("blue", "蓝色"),
];
pub(super) static SCHEMA: LazyLock<Value> = LazyLock::new(schema);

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
        "halftone": {"label": "印刷网点", "filter": true, "fields": {
            "pattern": choice("网点形状", "circle", &[("circle", "圆点"), ("diamond", "菱形"), ("line", "线条")]),
            "period": whole("间距（像素）", 12, 2, 256),
            "angle": options(whole("角度", 45, -180, 180), json!({"suffix": "°"})),
            "ink": color("油墨", "#161619"), "paper": color("纸张", "#ffffff")}},
        "linearArray": {"label": "线性阵列", "filter": true, "fields": {
            "count": whole("总数（含原件）", 3, 1, 64),
            "offsetX": whole("水平间距（像素）", 128, -4096, 4096),
            "offsetY": whole("垂直间距（像素）", 0, -4096, 4096)}},
        "motionBlur": {"label": "动感模糊", "filter": true, "fields": {
            "direction": choice("方向", "horizontal", &[("horizontal", "水平"), ("vertical", "垂直"),
                ("descending", "左上至右下"), ("ascending", "左下至右上")]),
            "radius": whole("半径（像素）", 16, 0, 256)}},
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
