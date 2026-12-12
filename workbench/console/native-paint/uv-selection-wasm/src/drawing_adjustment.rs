//! Shared adjustment controls, defaults, and project validation.

use super::adjustment_hue::{hue_center, hue_weight, HUE_FALLOFF, HUE_WIDTH};
use super::drawing_style::{integer, rgb};
use serde_json::{json, Map, Value};
use std::fmt::Write;
pub(super) use super::adjustment_schema::{MAX_CURVE_POINTS, CHANNELS};
use super::adjustment_schema::SCHEMA;

const INVALID: &str = "图像调整参数无效";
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
