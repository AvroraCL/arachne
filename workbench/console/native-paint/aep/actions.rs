//! Typed, allow-listed commands shared by declarative panels and RPC proposals.
mod mesh;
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
    matches!(
        p,
        "brush.read"
            | "brush.write"
            | "mesh.read"
            | "mesh.write"
            | "model.read"
            | "model.write"
            | "paint.read"
            | "paint.write"
            | "design.read"
            | "file.output"
            | "gpu.compute"
            | "file.input"
            | "animation.read"
            | "animation.write"
            | "render.read"
            | "render.run"
            | "render.external"
    )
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
    let paint = |fields: Params| Spec {
        read: "paint.read",
        write: Some("paint.write"),
        fields,
    };
    Some(match kind {
        "brush.list" => Spec {
            read: "brush.read",
            write: None,
            fields: &[],
        },
        "brush.create" => Spec {
            read: "brush.read",
            write: Some("brush.write"),
            fields: &[("id", "string"), ("name", "string"), ("settings", "array")],
        },
        "brush.stroke" => paint(&[
            ("brush", "string"),
            ("document", "string"),
            ("layer", "string"),
            ("points", "array"),
            ("color", "color"),
            ("seed", "number"),
        ]),
        "mesh.get" => Spec {
            read: "mesh.read",
            write: None,
            fields: &[("node", "number"), ("primitive", "number")],
        },
        "mesh.page" => Spec {
            read: "mesh.read",
            write: None,
            fields: &[
                ("node", "number"),
                ("primitive", "number"),
                ("offset", "number"),
                ("limit", "number"),
            ],
        },
        "mesh.patch" => Spec {
            read: "mesh.read",
            write: Some("mesh.write"),
            fields: &[
                ("node", "number"),
                ("primitive", "number"),
                ("offset", "number"),
                ("positions", "array"),
            ],
        },
        "mesh.move" => Spec {
            read: "mesh.read",
            write: Some("mesh.write"),
            fields: &[
                ("node", "number"),
                ("primitive", "number"),
                ("moves", "array"),
            ],
        },
        "mesh.replace" => Spec {
            read: "mesh.read",
            write: Some("mesh.write"),
            fields: &[
                ("node", "number"),
                ("primitive", "number"),
                ("positions", "array"),
                ("uv", "array"),
                ("triangles", "array"),
            ],
        },
        "render.info" => Spec {
            read: "render.read",
            write: None,
            fields: &[],
        },
        "render.status" => Spec {
            read: "render.read",
            write: None,
            fields: &[("job", "string")],
        },
        "render.external" => Spec {
            read: "render.read",
            write: Some("render.run"),
            fields: &[("width", "number"), ("height", "number")],
        },
        "render.submit" => Spec {
            read: "render.read",
            write: Some("render.run"),
            fields: &[
                ("width", "number"),
                ("height", "number"),
                ("samples", "number"),
                ("device", "string"),
            ],
        },
        "animation.list" => Spec {
            read: "animation.read",
            write: None,
            fields: &[],
        },
        "animation.clips" => Spec {
            read: "animation.read",
            write: Some("animation.write"),
            fields: &[("clips", "array")],
        },
        "animation.batch" => Spec {
            read: "animation.read",
            write: Some("animation.write"),
            fields: &[("tracks", "array")],
        },
        "animation.insert" => Spec {
            read: "animation.read",
            write: Some("animation.write"),
            fields: &[("track", "string"), ("target", "string"), ("keys", "array")],
        },
        "paint.list" => Spec {
            read: "paint.read",
            write: None,
            fields: &[],
        },
        "paint.layer" => paint(&[("slot", "string"), ("name", "string")]),
        "paint.stroke" => paint(&[
            ("slot", "string"),
            ("layer", "string"),
            ("points", "array"),
            ("radius", "number"),
            ("opacity", "number"),
            ("color", "color"),
        ]),
        "paint.mask" => paint(&[
            ("slot", "string"),
            ("layer", "string"),
            ("points", "array"),
            ("radius", "number"),
            ("opacity", "number"),
            ("value", "number"),
        ]),
        "paint.image" => paint(&[
            ("document", "string"),
            ("layer", "string"),
            ("points", "array"),
            ("radius", "number"),
            ("opacity", "number"),
            ("color", "color"),
        ]),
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
    authorize_kind(m, &c.kind, &s)?;
    if s.fields.len() != c.parameters.len()
        || s.fields
            .iter()
            .any(|(k, t)| c.parameters.get(*k).map(super::parameters::Parameter::kind) != Some(*t))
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
fn authorize_kind(m: &Manifest, kind: &str, s: &Spec) -> Result<()> {
    s.authorize(m)?;
    if kind == "render.external"
        && (m.executable.is_none()
            || ["render.external", "mesh.read", "texture.read", "process"]
                .iter()
                .any(|p| !m.permissions.contains(*p)))
    {
        return Err("外部渲染需要本机程序、网格、贴图和外部渲染权限".into());
    }
    if kind == "brush.stroke" && !m.permissions.contains("brush.read") {
        return Err("笔触需要读取笔刷权限".into());
    }
    Ok(())
}
fn preset(a: &Value) -> Result<Value> {
    // Keep numeric ranges in sync with the Rust graph evaluator and its WASM build.
    let catalog: Value = serde_json::from_str(include_str!(
        "../uv-selection-wasm/src/material_graph/catalog.json"
    ))?;
    let fields = a["settings"]
        .as_array()
        .filter(|s| !s.is_empty() && s.len() <= 20)
        .ok_or("请输入笔刷参数")?;
    let mut settings = json!({});
    for item in fields {
        let pair = item
            .as_array()
            .filter(|p| p.len() == 2)
            .ok_or("笔刷参数应为名称和值")?;
        let key = pair[0].as_str().ok_or("笔刷参数名无效")?;
        let value = &pair[1];
        if settings.get(key).is_some() {
            return Err("请勿重复设置笔刷参数".into());
        }
        if let Some(bounds) = catalog["brushParamRanges"][key].as_array() {
            range(
                value,
                bounds[0].as_f64().ok_or("笔刷范围错误")?,
                bounds[1].as_f64().ok_or("笔刷范围错误")?,
            )?;
        } else if !match key {
            "pressure" | "pressureSize" | "mirror" => value.is_boolean(),
            "tipAsset" | "textureAsset" => value.as_str().is_some_and(|s| {
                s.len() == 64
                    && s.bytes()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            }),
            _ => false,
        } {
            return Err("未知笔刷参数或类型错误".into());
        }
        settings[key] = value.clone();
    }
    Ok(json!({"id":a["id"],"name":a["name"],"settings":settings}))
}
fn brush(kind: &str, a: &Value) -> Result<Value> {
    let points = a["points"].as_array().ok_or("缺少笔触点")?;
    if !(1..=1024).contains(&points.len()) {
        return Err("每笔需要 1 至 1024 个点".into());
    }
    for point in points {
        let xy = point.as_array().ok_or("笔触点格式无效")?;
        if !(2..=3).contains(&xy.len()) {
            return Err("请用 [u,v] 或 [u,v,压力]".into());
        }
        for v in xy {
            range(v, 0., 1.)?;
        }
    }
    if kind == "brush.stroke" {
        index(&a["seed"])?;
        return Ok(a.clone());
    }
    let mut stroke = json!({"uv":true,"stamps":points,"radius":range(&a["radius"],1.0/4096.0,0.125)?,"hardness":0.8,"opacity":range(&a["opacity"],0.,1.)?});
    if kind == "paint.image" {
        stroke["color"] = a["color"].clone();
        stroke["erase"] = json!(false);
        return Ok(
            json!({"op":"image","action":"stroke","documentId":a["document"],"layerId":a["layer"],"target":"pixels","stroke":stroke}),
        );
    }
    let target = if kind == "paint.mask" {
        stroke["value"] = json!(range(&a["value"], 0., 1.)?);
        "mask"
    } else {
        stroke["channels"] = json!({"color":true,"metallic":false,"roughness":false});
        stroke["values"] = json!({"color":a["color"],"metallic":0,"roughness":0.5});
        stroke["erase"] = json!(false);
        "material"
    };
    Ok(
        json!({"op":"textureSet","name":a["slot"],"edit":{"op":"stroke","target":target,"id":a["layer"],"stroke":stroke}}),
    )
}
fn keyframes(a: &Value, limit: usize) -> Result<Value> {
    let width = match a["track"].as_str() {
        Some("bone") => 6,
        Some("object") => 9,
        Some("camera") if a["target"] == "view" => 12,
        Some("shape" | "opacity") => 1,
        _ => return Err("请选择骨骼、形态键、物体、活动摄像机或图层不透明度".into()),
    };
    let keys = a["keys"].as_array().ok_or("缺少关键帧")?;
    if !(1..=limit).contains(&keys.len()) {
        return Err(format!("一次可插入 1 至 {limit} 个关键帧").into());
    }
    let mut seen = BTreeSet::new();
    for key in keys {
        let frame = index(&key["frame"])?;
        if key.as_object().map(|o| o.len()) != Some(3)
            || !seen.insert(frame)
            || frame > 100000
            || !matches!(
                key["interpolation"].as_str(),
                Some("linear" | "smooth" | "step" | "in" | "out")
            )
            || !key["values"]
                .as_array()
                .is_some_and(|v| v.len() == width && v.iter().all(Value::is_number))
        {
            return Err("关键帧重复、插值或参数无效".into());
        }
        if width == 1 {
            range(&key["values"][0], 0., 1.)?;
        }
    }
    Ok(json!({"kind":a["track"],"target":a["target"],"keys":keys}))
}
pub(super) fn plan(m: &Manifest, kind: &str, a: &Value) -> Result<Value> {
    let s = spec(kind).ok_or("插件操作未开放")?;
    authorize_kind(m, kind, &s)?;
    let obj = a.as_object().ok_or("需要操作参数")?;
    if s.fields.len() != obj.len()
        || s.fields.iter().any(|(k, ty)| !match *ty {
            "string" => a[k]
                .as_str()
                .is_some_and(|v| !v.trim().is_empty() && v.len() <= 512),
            "color" => a[k].as_str().is_some_and(super::color),
            "number" => a[k].is_number(),
            "array" => a[k].is_array(),
            _ => false,
        })
    {
        return Err("操作参数不匹配".into());
    }
    let details = match kind {
        "brush.list" => json!({}),
        "brush.create" => preset(a)?,
        "brush.stroke" => brush(kind, a)?,
        "mesh.get" | "mesh.page" | "mesh.patch" | "mesh.move" | "mesh.replace" => {
            mesh::plan(kind, a)?
        }
        "render.info" => json!({}),
        "render.status" => {
            let job = a["job"].as_str().ok_or("缺少任务编号")?;
            if job.len() != 36 || uuid::Uuid::parse_str(job).is_err() {
                return Err("无效的渲染任务编号".into());
            }
            json!({"job":job})
        }
        "render.external" => {
            for key in ["width", "height"] {
                index(&a[key])?;
            }
            json!({"settings":{"width":a["width"],"height":a["height"]}})
        }
        "render.submit" => {
            // The shared render options kernel enforces the current device and image limits.
            for k in ["width", "height", "samples"] {
                index(&a[k])?;
            }
            if !matches!(a["device"].as_str(), Some("auto" | "cpu" | "gpu")) {
                return Err("无效的渲染设备".into());
            }
            json!({"settings":{"width":a["width"],"height":a["height"],"samples":a["samples"],"device":a["device"]}})
        }
        "model.list" | "paint.list" | "animation.list" => json!({}),
        "animation.clips" => {
            // Use the project reader for name normalization, duplicates and types.
            // The editor then validates the actual timeline before preview/commit.
            let clip = arachne_paint::animation::Clip::read(json!({
                "start":0, "end":100000, "fps":24, "tracks":[], "clips":a["clips"]
            }))?;
            let normalized = serde_json::to_value(clip)?;
            json!({"clips":normalized.get("clips").cloned().unwrap_or(json!([]))})
        }
        "animation.insert" => keyframes(a, 128)?,
        "animation.batch" => {
            let tracks = a["tracks"].as_array().ok_or("需要轨道列表")?;
            let mut seen = BTreeSet::new();
            let mut result = Vec::new();
            let mut count = 0;
            for track in tracks {
                let target = track["target"].as_str().ok_or("缺少轨道目标")?;
                if !track.as_object().is_some_and(|o| o.len() == 3)
                    || target.trim().is_empty() || target.len() > 512
                    || !seen.insert((track["track"].as_str(), target)) {
                    return Err("轨道重复或目标无效".into());
                }
                let row = keyframes(track, 16384)?;
                count += row["keys"].as_array().unwrap().len();
                if count > 16384 { return Err("单批最多 16384 帧".into()); }
                result.push(row);
            }
            if result.is_empty() { return Err("请选择动画轨道".into()); }
            json!({"tracks":result})
        },
        "paint.layer" => {
            json!({"operation":{"op":"textureSet","name":a["slot"],"edit":{"op":"add","kind":"paint","patch":{"name":a["name"]}}}})
        }
        "paint.image" | "paint.mask" | "paint.stroke" => json!({"operation":brush(kind,a)?}),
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
