//! Validate lighting settings and resolve workbench light positions.

use crate::render_light_rig::{profile, rotate};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

const LIMIT: usize = 8;
const POSITION: [f64; 2] = [-12.0, 12.0];
const INTENSITY: [f64; 2] = [0.0, 20.0];
const SIZE: [f64; 2] = [0.03, 8.0];
const GAIN: [f64; 2] = [0.0, 4.0];
const ROTATION: [f64; 2] = [0.0, 360.0];

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Light {
    id: String,
    name: String,
    enabled: bool,
    position: [f64; 3],
    intensity: f64,
    width: f64,
    height: f64,
    color: String,
}

fn preset_lights(preset: &str) -> [Light; 3] {
    let rig = profile(preset).unwrap_or_else(|| profile("studio").unwrap());
    std::array::from_fn(|i| Light {
        id: ["key", "fill", "rim"][i].into(),
        name: ["主光", "补光", "轮廓光"][i].into(),
        enabled: true,
        position: rig.positions[i],
        intensity: rig.intensities[0][i],
        width: rig.sizes[i],
        height: rig.sizes[i],
        color: "#ffffff".into(),
    })
}

fn hex(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(u8::is_ascii_hexdigit)
}

fn range(value: f64, [low, high]: [f64; 2]) -> bool {
    (low..=high).contains(&value)
}

fn js_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

fn check_lights(value: Value) -> Result<Vec<Light>, &'static str> {
    const FIELDS: [&str; 8] = [
        "id",
        "name",
        "enabled",
        "position",
        "intensity",
        "width",
        "height",
        "color",
    ];
    let Value::Array(values) = value else {
        return Err("最多可添加 8 盏区域灯");
    };
    if values.len() > LIMIT {
        return Err("最多可添加 8 盏区域灯");
    }
    let mut ids = HashSet::new();
    values
        .into_iter()
        .map(|value| {
            if value
                .as_object()
                .is_none_or(|map| map.keys().any(|key| !FIELDS.contains(&key.as_str())))
            {
                return Err("区域灯设置无效");
            }
            let error = "区域灯名称、位置或强度无效";
            let mut light: Light = serde_json::from_value(value).map_err(|_| error)?;
            let name = light.name.trim_matches(js_space);
            if light.id.is_empty()
                || light.id.len() > 100
                || !light
                    .id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                || !ids.insert(light.id.clone())
                || name.is_empty()
                || name.encode_utf16().count() > 60
                || light.name.chars().any(|c| c <= '\u{1f}' || c == '\u{7f}')
                || !hex(&light.color)
                || !light.position.iter().all(|&n| range(n, POSITION))
                || light.position.iter().map(|n| n * n).sum::<f64>().sqrt() < 0.01
                || !range(light.intensity, INTENSITY)
                || !range(light.width, SIZE)
                || !range(light.height, SIZE)
            {
                return Err(error);
            }
            light.name = name.to_owned();
            light.color.make_ascii_lowercase();
            Ok(light)
        })
        .collect()
}

pub(super) fn check(mut value: Value) -> Result<Value, &'static str> {
    const FIELDS: [&str; 7] = [
        "preset",
        "lightStrength",
        "environmentStrength",
        "rotation",
        "environmentColor",
        "ground",
        "lights",
    ];
    let map = value.as_object_mut().ok_or("渲染布光设置无效")?;
    if map.keys().any(|key| !FIELDS.contains(&key.as_str())) {
        return Err("渲染布光设置无效");
    }
    let preset = map
        .get("preset")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let custom = preset == "custom";
    let environment = map
        .get("environmentColor")
        .and_then(Value::as_str)
        .filter(|color| hex(color))
        .ok_or("布光预设或环境颜色无效")?;
    if preset != "source" && !custom && profile(preset).is_none() {
        return Err("布光预设或环境颜色无效");
    }
    for (key, bounds) in [
        ("lightStrength", GAIN),
        ("environmentStrength", GAIN),
        ("rotation", ROTATION),
    ] {
        if !map
            .get(key)
            .and_then(Value::as_f64)
            .is_some_and(|n| range(n, bounds))
        {
            return Err("布光参数超出范围");
        }
    }
    map.insert(
        "environmentColor".into(),
        json!(environment.to_ascii_lowercase()),
    );
    if let Some(ground) = map.get_mut("ground") {
        let error = "摄影棚地面设置无效";
        let properties = ground.as_object().ok_or(error)?;
        let color = properties
            .get("color")
            .and_then(Value::as_str)
            .filter(|color| hex(color))
            .ok_or(error)?;
        let enabled = properties
            .get("enabled")
            .and_then(Value::as_bool)
            .ok_or(error)?;
        if properties.len() != 2 {
            return Err(error);
        }
        *ground = json!({"enabled": enabled, "color": color.to_ascii_lowercase()});
    }
    if custom || map.contains_key("lights") {
        let lights = check_lights(map.remove("lights").unwrap_or(Value::Null))?;
        map.insert("lights".into(), json!(lights));
    }
    // Snapshot comparisons in the UI use JSON strings.
    Ok(Value::Object(
        FIELDS
            .into_iter()
            .filter_map(|key| map.shift_remove(key).map(|value| (key.into(), value)))
            .collect(),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Lighting {
    preset: String,
    light_strength: f64,
    rotation: f64,
    lights: Option<Vec<Light>>,
}

fn plan(lighting: Lighting, center: [f64; 3], radius: f64) -> Result<Vec<Light>, &'static str> {
    let lights = if lighting.preset == "custom" {
        lighting.lights.ok_or("区域灯设置无效")?
    } else {
        preset_lights(&lighting.preset).into()
    };
    let angle = lighting.rotation.to_radians().sin_cos();
    Ok(lights
        .into_iter()
        .filter(|light| light.enabled && light.intensity > 0.0 && lighting.light_strength > 0.0)
        .map(|mut light| {
            let [x, y, z] = rotate(light.position, angle);
            // Convert the rig's Z-up project positions to the Y-up viewport.
            light.position = std::array::from_fn(|i| center[i] + [x, z, -y][i] * radius);
            light.intensity *= lighting.light_strength;
            light.width *= radius;
            light.height *= radius;
            light
        })
        .collect())
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
enum Request {
    Limits,
    Preset {
        preset: Option<String>,
    },
    Check {
        value: Option<Value>,
    },
    Plan {
        lighting: Lighting,
        center: [f64; 3],
        radius: f64,
    },
}

pub(crate) fn process(bytes: &[u8]) -> Result<Value, &'static str> {
    Ok(
        match serde_json::from_slice(bytes).map_err(|_| "渲染布光设置无效")? {
            Request::Limits => json!({
                "lighting": {"lightStrength": GAIN, "environmentStrength": GAIN, "rotation": ROTATION},
                "count": LIMIT,
                "light": {"position": POSITION, "intensity": INTENSITY, "size": SIZE},
            }),
            Request::Preset { preset } => {
                json!(preset_lights(preset.as_deref().unwrap_or("studio")))
            }
            Request::Check { value } => check(value.unwrap_or(Value::Null))?,
            Request::Plan {
                lighting,
                center,
                radius,
            } => json!(plan(lighting, center, radius)?),
        },
    )
}
