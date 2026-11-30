//! Shared controls for the editor, request validation and Blender RNA.

use serde_json::{Map, Value};

enum Control {
    Number {
        #[cfg_attr(not(any(target_arch = "wasm32", test)), allow(dead_code))]
        default: f64,
        max: f64,
        step: f64,
    },
    Toggle,
}

pub(crate) struct Field {
    pub key: &'static str,
    #[cfg_attr(target_arch = "wasm32", allow(dead_code))]
    pub property: &'static str,
    label: &'static str,
    control: Control,
}

impl Field {
    const fn number(
        key: &'static str,
        property: &'static str,
        label: &'static str,
        default: f64,
        max: f64,
        step: f64,
    ) -> Self {
        Self {
            key,
            property,
            label,
            control: Control::Number { default, max, step },
        }
    }

    const fn bounce(
        key: &'static str,
        property: &'static str,
        label: &'static str,
        default: f64,
    ) -> Self {
        Self::number(key, property, label, default, 64.0, 1.0)
    }

    const fn toggle(key: &'static str, property: &'static str, label: &'static str) -> Self {
        Self {
            key,
            property,
            label,
            control: Control::Toggle,
        }
    }

    fn allows(&self, value: &Value) -> bool {
        match self.control {
            Control::Toggle => value.is_boolean(),
            Control::Number { max, step, .. } => value
                .as_f64()
                .is_some_and(|n| (0.0..=max).contains(&n) && (step != 1.0 || n.fract() == 0.0)),
        }
    }
}

pub(crate) static FIELDS: [Field; 10] = [
    Field::bounce("diffuseBounces", "diffuse_bounces", "漫反射", 4.0),
    Field::bounce("glossyBounces", "glossy_bounces", "光泽", 4.0),
    Field::bounce("transmissionBounces", "transmission_bounces", "透射", 12.0),
    Field::bounce("volumeBounces", "volume_bounces", "体积", 0.0),
    Field::bounce("transparentBounces", "transparent_max_bounces", "透明", 8.0),
    Field::number(
        "directClamp",
        "sample_clamp_direct",
        "直接光",
        0.0,
        10_000.0,
        0.01,
    ),
    Field::number(
        "indirectClamp",
        "sample_clamp_indirect",
        "间接光",
        10.0,
        10_000.0,
        0.01,
    ),
    Field::number("glossyFilter", "blur_glossy", "光泽过滤", 1.0, 10.0, 0.01),
    Field::toggle("reflectiveCaustics", "caustics_reflective", "反射焦散"),
    Field::toggle("refractiveCaustics", "caustics_refractive", "折射焦散"),
];

pub(crate) fn checked(raw: &Value) -> Result<Map<String, Value>, String> {
    let input = raw
        .as_object()
        .filter(|input| input.len() == FIELDS.len())
        .ok_or("Cycles 光线路径设置无效")?;
    FIELDS
        .iter()
        .map(|field| {
            input
                .get(field.key)
                .filter(|value| field.allows(value))
                .map(|value| (field.key.to_owned(), value.clone()))
                .ok_or_else(|| format!("Cycles 光线路径的{}设置无效", field.label))
        })
        .collect()
}

#[cfg(any(target_arch = "wasm32", test))]
pub(crate) fn schema() -> Value {
    use serde_json::json;
    let mut fields = Map::new();
    let mut defaults = Map::new();
    for field in &FIELDS {
        let data = match field.control {
            Control::Toggle => json!({"label": field.label, "default": true}),
            Control::Number { default, max, step } => {
                json!({"label": field.label, "default": default, "min": 0, "max": max, "step": step})
            }
        };
        defaults.insert(field.key.into(), data["default"].clone());
        fields.insert(field.key.into(), data);
    }
    json!({"fields": fields, "defaults": defaults})
}
