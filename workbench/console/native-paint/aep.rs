//! AEP 1 policy boundary. A program proposes changes, never raw workbench requests.
mod actions;
pub mod frame;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::BTreeSet, io::Read};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Manifest {
    api: u32,
    id: String,
    name: String,
    version: String,
    permissions: BTreeSet<String>,
    commands: Vec<Command>,
    #[serde(default)]
    panel: Option<String>,
    #[serde(default)]
    shortcut: Option<String>,
    #[serde(default)]
    texture: bool,
    #[serde(default)]
    toolbar: bool,
    #[serde(default)]
    executable: Option<String>,
    #[serde(default)]
    description: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Command {
    id: String,
    label: String,
    kind: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    parameters: std::collections::BTreeMap<String, String>,
}
fn id(s: &str) -> bool {
    s.len() <= 64
        && s.starts_with(|c: char| c.is_ascii_lowercase())
        && s.bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}
fn check_tint(args: &Value) -> Result<()> {
    let slot = args["slot"].as_str().ok_or("缺少纹理集")?;
    let ids = args["layers"].as_array().ok_or("缺少图层列表")?;
    let mut seen = BTreeSet::new();
    if slot.trim().is_empty()
        || !(1..=MAX_EDITS).contains(&ids.len())
        || !ids.iter().all(|v| {
            v.as_str()
                .is_some_and(|id| !id.is_empty() && seen.insert(id))
        })
    {
        return Err("请选择同一纹理集的 1 到 128 个不同图层".into());
    }
    Ok(())
}
const MAX_EDITS: usize = 128;
fn version(s: &str) -> bool {
    s.split('.').count() == 3
        && s.split('.')
            .all(|p| p.parse::<u32>().is_ok_and(|v| v.to_string() == p))
}
impl Manifest {
    fn check(&self, official: bool) -> Result<()> {
        if self.api != 1
            || !id(&self.id)
            || self.name.trim().is_empty()
            || self.name.len() > 160
            || !version(&self.version)
            || self.description.len() > 2048
            || self.commands.is_empty()
            || self.commands.len() > 64
        {
            return Err("插件清单无效或协议版本不兼容".into());
        }
        // A plugin shortcut opens its panel. Never bind destructive commands
        // directly, or steal common editing, clipboard or system chords.
        if let Some(key) = &self.shortcut {
            if !key
                .strip_prefix("Mod+Alt+Shift+")
                .is_some_and(|k| k.len() == 1 && k.as_bytes()[0].is_ascii_uppercase())
            {
                return Err("插件快捷键使用 Mod+Alt+Shift+字母".into());
            }
        }
        if (self.texture
            || self.toolbar
                && !self
                    .permissions
                    .iter()
                    .any(|p| actions::permission(p) && p.ends_with(".read")))
            && !self.permissions.contains("material.read")
            && !self.permissions.contains("texture.read")
        {
            return Err("材质工具缺少读取权限".into());
        }
        for p in &self.permissions {
            if !actions::permission(p)
                && !matches!(
                    p.as_str(),
                    "material.read" | "material.write" | "texture.read" | "process" | "panel"
                )
            {
                return Err("未知插件权限".into());
            }
        }
        if self.panel.is_some() != self.permissions.contains("panel")
            || self.executable.is_some() != self.permissions.contains("process")
        {
            return Err("插件入口与授权声明不一致".into());
        }
        let mut seen = BTreeSet::new();
        for c in &self.commands {
            if !id(&c.id)
                || !seen.insert(&c.id)
                || c.label.trim().is_empty()
                || c.label.len() > 160
                || c.description.len() > 2048
                || c.parameters.iter().any(|(k, v)| {
                    !id(k)
                        || !matches!(
                            v.as_str(),
                            "string" | "number" | "boolean" | "array" | "color"
                        )
                })
            {
                return Err("命令名或参数声明无效".into());
            }
            // Built-in actions have a fixed ABI. RPC parameters belong to the author.
            if c.kind == "tint"
                && (c.parameters.len() != 3
                    || [("slot", "string"), ("layers", "array"), ("color", "color")]
                        .iter()
                        .any(|(key, ty)| c.parameters.get(*key).map(String::as_str) != Some(*ty)))
            {
                return Err("调色命令需要声明 slot、layers 和 color 参数".into());
            }
            let allowed = match c.kind.as_str() {
                "inspect" => self.permissions.contains("material.read"),
                "tint" => {
                    self.permissions.contains("material.write")
                        && self.permissions.contains("material.read")
                }
                "rpc" => self.executable.is_some(),
                "host" => official,
                _ => actions::declared(self, c)?,
            };
            if !allowed {
                return Err("命令缺少权限或要求保留的宿主接口".into());
            }
        }
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    slot: String,
    id: String,
    color: Option<String>,
    roughness: Option<f64>,
    metallic: Option<f64>,
    visible: Option<bool>,
    opacity: Option<f64>,
}
fn color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|c| c.is_ascii_hexdigit())
}
fn check(input: Value) -> Result<Value> {
    let m: Manifest = serde_json::from_value(input["manifest"].clone())?;
    m.check(input["official"] == true)?;
    let mut action = None;
    if let Some(name) = input["command"].as_str() {
        let c = m
            .commands
            .iter()
            .find(|c| c.id == name)
            .ok_or("插件命令不存在")?;
        let args = input["args"].as_object().ok_or("请输入 JSON 对象")?;
        if args.len() != c.parameters.len()
            || c.parameters.iter().any(|(k, t)| {
                let v = &input["args"][k];
                !match t.as_str() {
                    "string" => v.is_string(),
                    "array" => v.is_array(),
                    "number" => v.is_number(),
                    "boolean" => v.is_boolean(),
                    "color" => v.as_str().is_some_and(color),
                    _ => false,
                }
            })
        {
            return Err("插件参数不符合命令声明，请用 plugin inspect 查看参数".into());
        }
        if c.kind == "tint" {
            check_tint(&input["args"])?;
        }
        if let Some(proposal) = input.get("action") {
            if c.kind != "rpc" || input.get("edits").is_some() {
                return Err("每次只能提交一类插件操作".into());
            }
            let proposal: actions::Proposal = serde_json::from_value(proposal.clone())?;
            if proposal.kind == "render.external" {
                return Err("请直接声明外部渲染命令".into());
            }
            action = Some(actions::plan(&m, &proposal.kind, &proposal.args)?);
        } else if actions::spec(&c.kind).is_some() {
            action = Some(actions::plan(&m, &c.kind, &input["args"])?);
        }
    }
    let mut ops = vec![];
    if let Some(edits) = input.get("edits") {
        let list: Vec<Edit> = serde_json::from_value(edits.clone())?;
        if !m.permissions.contains("material.write") || list.is_empty() || list.len() > MAX_EDITS {
            return Err("未授权或图层修改数量无效".into());
        }
        let mut targets = BTreeSet::new();
        for e in &list {
            if e.slot.trim().is_empty() || e.id.is_empty() || !targets.insert((&e.slot, &e.id)) {
                return Err("同一批修改需要指定不同的图层，请合并同一图层的字段".into());
            }
        }
        for e in list {
            let mut values = json!({});
            let mut patch = json!({});
            if let Some(c) = e.color {
                if !color(&c) {
                    return Err("颜色必须为 #RRGGBB".into());
                }
                values["color"] = json!(c);
            }
            for (k, x) in [
                ("roughness", e.roughness),
                ("metallic", e.metallic),
                ("opacity", e.opacity),
            ] {
                if let Some(x) = x {
                    if !(0.0..=1.0).contains(&x) {
                        return Err("材质参数需要在 0 到 1 之间".into());
                    }
                    if k == "opacity" {
                        patch[k] = json!(x)
                    } else {
                        values[k] = json!(x)
                    }
                }
            }
            if let Some(v) = e.visible {
                patch["visible"] = json!(v)
            }
            if values != json!({}) {
                patch["values"] = values
            }
            if patch == json!({}) {
                return Err("空图层操作".into());
            }
            ops.push(json!({"op":"textureSet","name":e.slot,"edit":{"op":"update","id":e.id,"patch":patch}}))
        }
    }
    let mut result = json!({"operations":ops});
    if let Some(a) = action {
        result["action"] = a;
    }
    Ok(result)
}
pub fn run() -> Result<()> {
    const LIMIT: u64 = 8 * 1024 * 1024;
    let mut buf = Vec::new();
    std::io::stdin()
        .lock()
        .take(LIMIT + 1)
        .read_to_end(&mut buf)?;
    if buf.len() as u64 > LIMIT {
        return Err("插件请求超过 8 MiB".into());
    }
    let req = serde_json::from_slice(&buf)?;
    serde_json::to_writer(std::io::stdout().lock(), &check(req)?)?;
    Ok(())
}
