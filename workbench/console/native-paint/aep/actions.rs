//! Typed, allow-listed commands shared by declarative panels and RPC proposals.
use super::{Command, Manifest, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Proposal {
    pub kind: String,
    pub args: Value,
}

pub(super) fn permission(p: &str) -> bool {
    matches!(p, "model.read" | "model.write")
}
type Params = &'static [(&'static str, &'static str)];
pub(super) struct Spec {
    read: &'static str,
    write: Option<&'static str>,
    fields: Params,
}
pub(super) fn spec(kind: &str) -> Option<Spec> {
    let model = |fields: Params| Spec {
        read: "model.read",
        write: Some("model.write"),
        fields,
    };
    Some(match kind {
        "model.list" => Spec {
            read: "model.read",
            write: None,
            fields: &[],
        },
        "model.array" => model(&[
            ("node", "number"),
            ("axis", "string"),
            ("mm", "number"),
            ("count", "number"),
        ]),
        "model.mirror" => model(&[("node", "number"), ("axis", "string"), ("mm", "number")]),
        "model.extrude" | "model.inset" => model(&[
            ("node", "number"),
            ("primitive", "number"),
            ("triangles", "array"),
            ("mm", "number"),
        ]),
        _ => return None,
    })
}
impl Spec {
    fn authorize(&self, m: &Manifest) -> Result<()> {
        if !m.permissions.contains(self.read)
            || self.write.is_some_and(|p| !m.permissions.contains(p))
        {
            return Err("插件缺少操作所需权限".into());
        }
        Ok(())
    }
}
pub(super) fn declared(m: &Manifest, c: &Command) -> Result<bool> {
    let Some(s) = spec(&c.kind) else {
        return Ok(false);
    };
    s.authorize(m)?;
    if s.fields.len() != c.parameters.len()
        || s.fields
            .iter()
            .any(|(k, t)| c.parameters.get(*k).map(String::as_str) != Some(*t))
    {
        return Err(format!("{} 的参数声明与协议不符", c.kind).into());
    }
    Ok(true)
}
fn index(v: &Value) -> Result<u32> {
    v.as_u64()
        .and_then(|n| n.try_into().ok())
        .ok_or_else(|| "请输入非负整数索引".into())
}
fn range(v: &Value, lo: f64, hi: f64) -> Result<f64> {
    v.as_f64()
        .filter(|x| (lo..=hi).contains(x))
        .ok_or_else(|| "数值超出允许范围".into())
}
pub(super) fn plan(m: &Manifest, kind: &str, a: &Value) -> Result<Value> {
    let s = spec(kind).ok_or("插件操作未开放")?;
    s.authorize(m)?;
    let obj = a.as_object().ok_or("需要操作参数")?;
    if s.fields.len() != obj.len() || s.fields.iter().any(|(k, _)| !obj.contains_key(*k)) {
        return Err("操作参数不匹配".into());
    }
    let details = match kind {
        "model.list" => json!({}),
        "model.array" | "model.mirror" | "model.extrude" | "model.inset" => {
            let mm = range(&a["mm"], -100000., 100000.)?;
            let mut op = json!({"type":&kind[6..],"node":index(&a["node"])?,"mm":mm});
            if kind != "model.mirror" && mm == 0. {
                return Err("距离不能为零".into());
            }
            if matches!(kind, "model.array" | "model.mirror") {
                if !matches!(a["axis"].as_str(), Some("X" | "Y" | "Z")) {
                    return Err("轴应为 X、Y 或 Z".into());
                }
                op["axis"] = a["axis"].clone();
                if kind == "model.array" {
                    let count = index(&a["count"])?;
                    if !(2..=128).contains(&count) {
                        return Err("阵列数量应为 2 到 128".into());
                    }
                    op["count"] = json!(count);
                }
            } else {
                let ids = a["triangles"].as_array().ok_or("请选择面")?;
                let mut seen = BTreeSet::new();
                if !(1..=4096).contains(&ids.len())
                    || ids.iter().any(|v| !index(v).is_ok_and(|n| seen.insert(n)))
                    || kind == "model.inset" && mm <= 0.
                {
                    return Err("选面或内插宽度无效".into());
                }
                op["primitive"] = json!(index(&a["primitive"])?);
                op["triangles"] = a["triangles"].clone();
            }
            json!({"operation":op})
        }
        _ => return Err("插件操作未开放".into()),
    };
    Ok(json!({"kind":kind,"write":s.write.is_some(),"details":details}))
}
