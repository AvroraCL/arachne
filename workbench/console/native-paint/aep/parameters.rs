//! Old manifests use a type string. Expanded parameters must keep that same ABI.
use super::{color, Command, Manifest, Result};
use serde::Deserialize;
use serde_json::{Map, Value};

#[derive(Deserialize)]
#[serde(untagged)]
pub(super) enum Parameter {
    Type(String),
    Field(Field),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Field {
    #[serde(rename = "type")]
    kind: String,
    description: Option<String>,
    minimum: Option<f64>,
    maximum: Option<f64>,
    #[serde(rename = "enum")]
    choices: Option<Vec<Value>>,
    default: Option<Value>,
    selector: Option<String>,
}

impl Parameter {
    pub(super) fn kind(&self) -> &str {
        match self {
            Self::Type(s) => s,
            Self::Field(f) => &f.kind,
        }
    }
    fn accepts(&self, v: &Value) -> bool {
        let correct = match self.kind() {
            "string" => v.is_string(),
            "color" => v.as_str().is_some_and(color),
            "number" => v.is_number(),
            "array" => v.is_array(),
            "file" => {
                use base64::{engine::general_purpose::STANDARD, Engine};
                v.as_object().is_some_and(|o| o.len() == 2)
                    && v["name"].as_str().is_some_and(|s| {
                        !s.is_empty() && s.len() <= 255 && !matches!(s, "." | "..")
                            && !s.contains(['/', '\\', ':']) && !s.chars().any(char::is_control)
                    })
                    && v["data"].as_str().is_some_and(|s| !s.is_empty() && s.len() <= 5592408
                        && STANDARD.decode(s).is_ok_and(|bytes| bytes.len() <= 4 * 1024 * 1024))
            },
            "boolean" => v.is_boolean(),
            _ => false,
        };
        if !correct {
            return false;
        }
        let Self::Field(f) = self else { return true };
        if let Some(n) = v.as_f64() {
            if f.minimum.is_some_and(|x| n < x) || f.maximum.is_some_and(|x| n > x) {
                return false;
            }
        }
        f.choices.as_ref().is_none_or(|items| items.contains(v))
    }
    pub(super) fn valid(&self, m: &Manifest) -> bool {
        let ty = self.kind();
        if ty == "file" {
            return m.permissions.contains("file.input") && match self {
                Self::Type(_) => true,
                Self::Field(f) => f.minimum.is_none() && f.maximum.is_none() && f.selector.is_none()
                    && f.default.is_none() && f.choices.is_none() && f.description.as_ref().is_none_or(|v|v.len()<=1024)
            };
        }
        if !matches!(ty, "string" | "number" | "boolean" | "array" | "color") {
            return false;
        }
        let Self::Field(f) = self else { return true };
        if f.description.as_ref().is_some_and(|v| v.len() > 1024)
            || (ty != "number" && (f.minimum.is_some() || f.maximum.is_some()))
            || f.minimum.zip(f.maximum).is_some_and(|(a, b)| a > b)
            || f.default
                .as_ref()
                .is_some_and(|v| ty == "array" || !self.accepts(v))
        {
            return false;
        }
        if let Some(items) = &f.choices {
            if ty == "array"
                || !(1..=128).contains(&items.len())
                || items
                    .iter()
                    .enumerate()
                    .any(|(i, v)| !self.accepts(v) || items[..i].contains(v))
            {
                return false;
            }
        }
        if let Some(s) = f.selector.as_deref() {
            let required = match (s, ty) {
                ("object", "number" | "string") => "model.read",
                ("bone", "string") => "animation.read",
                ("slot" | "document", "string") => "paint.read",
                ("brush" | "image", "string") => "brush.read",
                _ => return false,
            };
            return f.choices.is_none() && m.permissions.contains(required);
        }
        true
    }
}

pub(super) fn normalize(c: &Command, args: &mut Map<String, Value>) -> Result<bool> {
    let mut changed = false;
    for (key, param) in &c.parameters {
        if !args.contains_key(key) {
            if let Parameter::Field(Field {
                default: Some(v), ..
            }) = param
            {
                args.insert(key.clone(), v.clone());
                changed = true;
            }
        }
        if !args.get(key).is_some_and(|v| param.accepts(v)) {
            return Err(
                format!("插件参数 {key} 不符合命令声明，请用 plugin inspect 查看参数").into(),
            );
        }
    }
    if args.len() != c.parameters.len() {
        return Err("插件参数包含未声明的字段".into());
    }
    Ok(changed)
}
