//! Validate lighting settings and resolve workbench light positions.

use crate::mesh_vectors::{difference, dot, Point};
use crate::render_light_rig::{profile, rotate};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

const LIMIT: usize = crate::capacity::LIGHTS;
const POSITION: [f64; 2] = [-12.0, 12.0];
const INTENSITY: [f64; 2] = [0.0, 20.0];
const SIZE: [f64; 2] = [0.03, 8.0];
const SPOT_ANGLE: [f64; 2] = [1.0, 175.0];
const SPOT_BLEND: [f64; 2] = [0.0, 1.0];
const GAIN: [f64; 2] = [0.0, 4.0];
const ROTATION: [f64; 2] = [0.0, 360.0];

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Light {
    id: String,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    enabled: bool,
    position: [f64; 3],
    intensity: f64,
    width: f64,
    height: f64,
    color: String,
    #[serde(default, rename = "spotAngle", skip_serializing_if = "Option::is_none")]
    spot_angle: Option<f64>,
    #[serde(default, rename = "spotBlend", skip_serializing_if = "Option::is_none")]
    spot_blend: Option<f64>,
}

fn preset_lights(preset: &str) -> [Light; 3] {
    let rig = profile(preset).unwrap_or_else(|| profile("studio").unwrap());
    std::array::from_fn(|i| Light {
        id: ["key", "fill", "rim"][i].into(),
        name: ["主光", "补光", "轮廓光"][i].into(),
        kind: None,
        enabled: true,
        position: rig.positions[i],
        intensity: rig.intensities[i],
        width: rig.sizes[i],
        height: rig.sizes[i],
        color: "#ffffff".into(),
        spot_angle: None,
        spot_blend: None,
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
    const FIELDS: [&str; 11] = [
        "id",
        "name",
        "kind",
        "enabled",
        "position",
        "intensity",
        "width",
        "height",
        "color",
        "spotAngle",
        "spotBlend",
    ];
    let Value::Array(values) = value else {
        return Err("灯光列表无效或超过 256 盏");
    };
    if values.len() > LIMIT {
        return Err("灯光列表无效或超过 256 盏");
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
            let valid_kind = light.kind.as_deref().is_none_or(|k| {
                matches!(k.to_ascii_lowercase().as_str(), "point" | "sun" | "spot" | "area")
            });
            let valid_spot = light.spot_angle.is_none_or(|n| range(n, SPOT_ANGLE))
                && light.spot_blend.is_none_or(|n| range(n, SPOT_BLEND));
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
                || !valid_kind
                || !valid_spot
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
            if let Some(kind) = light.kind.as_mut() {
                kind.make_ascii_lowercase();
            }
            light.color.make_ascii_lowercase();
            Ok(light)
        })
        .collect()
}

pub(super) fn check(value: Value) -> Result<Value, &'static str> {
    check_settings(value, false)
}

// Only a local, already validated panorama may be held outside an edit.
// Full documents, archive restore and replacements always verify the bytes.
pub(super) fn check_settings(mut value: Value, retained_panorama: bool) -> Result<Value, &'static str> {
    const FIELDS: [&str; 8] = [
        "preset",
        "lightStrength",
        "environmentStrength",
        "rotation",
        "environmentColor",
        "world",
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
    if let Some(world) = map.get("world") {
        if world.is_null() { map.remove("world"); } else { crate::world::check(world, retained_panorama)?; }
    }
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

fn light_position(position: Point, angle: (f64, f64), center: Point, radius: f64) -> Point {
    let [x, y, z] = rotate(position, angle);
    // Convert the rig's Z-up project positions to the Y-up viewport.
    std::array::from_fn(|i| center[i] + [x, z, -y][i] * radius)
}

fn resolve_lights(
    lighting: Lighting,
    center: [f64; 3],
    radius: f64,
    include_disabled: bool,
) -> Result<Vec<Light>, &'static str> {
    let lights = if lighting.preset == "custom" {
        lighting.lights.ok_or("区域灯设置无效")?
    } else {
        preset_lights(&lighting.preset).into()
    };
    let angle = lighting.rotation.to_radians().sin_cos();
    Ok(lights
        .into_iter()
        .filter(|light| {
            include_disabled
                || (light.enabled && light.intensity > 0.0 && lighting.light_strength > 0.0)
        })
        .map(|mut light| {
            light.position = light_position(light.position, angle, center, radius);
            light.intensity *= lighting.light_strength;
            light.width *= radius;
            light.height *= radius;
            light
        })
        .collect())
}

fn plan(lighting: Lighting, center: [f64; 3], radius: f64) -> Result<Vec<Light>, &'static str> {
    resolve_lights(lighting, center, radius, false)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ViewportLighting {
    environment: String,
    environment_strength: f64,
    light_strength: f64,
    exposure: f64,
    rotation: f64,
    ground_height: f64,
}

fn center_radius([low, high]: [Point; 2], minimum_radius: f64) -> (Point, f64) {
    let size = difference(high, low);
    let center = std::array::from_fn(|axis| (low[axis] + high[axis]) * 0.5);
    (center, (dot(size, size).sqrt() * 0.5).max(minimum_radius))
}

fn viewport_plan(
    settings: ViewportLighting,
    bounds: Option<[Point; 2]>,
) -> Result<Value, &'static str> {
    let angle = settings.rotation * std::f64::consts::PI / 180.0;
    let rig = profile(&settings.environment).ok_or("视口环境预设无效")?;
    let model = bounds.map(|bounds| {
        let (center, radius) = center_radius(bounds, 1e-5);
        let floor = bounds[0][1] + settings.ground_height * radius - radius * 0.003;
        let angle = angle.sin_cos();
        let lights: [Value; 3] = std::array::from_fn(|index| {
            json!({
                "position": light_position(rig.positions[index], angle, center, radius),
                "intensity": rig.intensities[index] * settings.light_strength,
            })
        });
        json!({
            "center": center, "radius": radius, "lights": lights,
            "shadowExtent": radius * 1.5, "shadowNear": radius * 0.01,
            "shadowFar": radius * 8.0, "shadowNormalBias": radius * 0.0003,
            "floor": floor, "grid": floor + radius * 0.0001,
            "gridStep": 10_f64.powf((radius / 4.0).log10().floor())
        })
    });
    Ok(json!({
        "exposure": settings.exposure.exp2(), "rotation": angle,
        "environment": settings.environment_strength * 2.0,
        "ambient": settings.environment_strength * 0.25, "model": model,
    }))
}

#[no_mangle]
pub extern "C" fn viewport_grid_fade(radius: f64, eye_height: f64, plane_height: f64) -> f64 {
    (radius * 16.0).max((eye_height - plane_height).abs() * 8.0)
}

fn studio_ground(bounds: [Point; 2], height: f64) -> Value {
    let ([x, _, z], radius) = center_radius(bounds, 0.001);
    // Leave a flat, fully lit area around the subject. The background sweep
    // and the outer fade both finish strictly inside the receiver's edge.
    let half_extent = radius * 40.0;
    json!({
        "position":[x, bounds[0][1] + radius * height, z],
        "scale":half_extent * 2.0,
        "sweep":[radius * 2.5, half_extent * 0.45],
        "near":radius * 0.001
    })
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
enum Request {
    Trail { wake: crate::world::Wake, matrices: Vec<[f64;16]>, age: f64, stern: f64 },
    Waterline { wake: crate::world::Wake, edges: Vec<[f64;4]> },
    Wake { wake: crate::world::Wake, matrix: [f64;16] },
    Horizon { samples: Vec<[u8; 4]> },
    Waves { wind: f64, direction: f64, swell: Option<f64>, spectrum: Option<bool> },
    World { azimuth: f64, elevation: f64, haze: f64, sky: bool },
    Limits,
    Preset {
        preset: Option<String>,
    },
    Check {
        #[serde(default, rename = "retainedPanorama")]
        retained_panorama: bool,
        value: Option<Value>,
    },
    Plan {
        lighting: Lighting,
        center: [f64; 3],
        radius: f64,
    },
    SceneLights {
        lighting: Lighting,
        center: [f64; 3],
        radius: f64,
    },
    Viewport {
        settings: ViewportLighting,
        bounds: Option<[Point; 2]>,
    },
    StudioGround {
        bounds: [Point; 2],
        height: f64,
    },
}

pub(crate) fn process(bytes: &[u8]) -> Result<Value, &'static str> {
    Ok(
        match serde_json::from_slice(bytes).map_err(|_| "渲染布光设置无效")? {
            Request::Trail { wake, matrices, age, stern } => crate::world::trail(wake,matrices,age,stern)?,
            Request::Waterline { wake, edges } => crate::world::waterline(wake,edges)?,
            Request::Wake { wake, matrix } => crate::world::wake(wake,matrix)?,
            Request::Horizon { samples } => crate::world::horizon(samples)?,
            Request::Waves { wind, direction, swell, spectrum } => {
                crate::world::waves(wind, direction, swell.unwrap_or(1.), spectrum.unwrap_or(true))?
            }
            Request::World { azimuth, elevation, haze, sky } => crate::world::plan(azimuth, elevation, haze, sky)?,
            Request::Limits => json!({
                "lighting": {"lightStrength": GAIN, "environmentStrength": GAIN, "rotation": ROTATION},
                "count": crate::capacity::workbench_limit(8, 0),
                "light": {
                    "position": POSITION,
                    "intensity": INTENSITY,
                    "size": SIZE,
                    "spotAngle": SPOT_ANGLE,
                    "spotBlend": SPOT_BLEND,
                },
            }),
            Request::Preset { preset } => {
                json!(preset_lights(preset.as_deref().unwrap_or("studio")))
            }
            Request::Check { value, retained_panorama } => check_settings(value.unwrap_or(Value::Null), retained_panorama)?,
            Request::Plan {
                lighting,
                center,
                radius,
            } => json!(plan(lighting, center, radius)?),
            Request::SceneLights {
                lighting,
                center,
                radius,
            } => json!(resolve_lights(lighting, center, radius, true)?),
            Request::Viewport { settings, bounds } => viewport_plan(settings, bounds)?,
            Request::StudioGround { bounds, height } => studio_ground(bounds, height),
        },
    )
}
