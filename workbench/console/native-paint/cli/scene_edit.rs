//! Small revision-checked edits use the workbench transaction and validation path.
use super::{project_history, registered_scene};
use serde_json::{json, Value};
use std::{fs, path::PathBuf};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(clap::Args)]
pub struct Edit {
    /// JSON 文件。使用 - 从标准输入读取
    #[arg(long)]
    from: PathBuf,
    /// 必须与 inspect 返回的工程修订一致
    #[arg(long)]
    if_revision: u64,
}
#[derive(clap::Args)]
pub struct Inspect {
    /// camera、object、bone、light 等。省略只返回计数
    #[arg(long)]
    kind: Option<String>,
    /// 轨道名，如 view 或 *
    #[arg(long, requires = "kind")]
    target: Option<String>,
    /// 只返回指定位置的原始关键帧。插值请用 animation --frame
    #[arg(long, requires = "target")]
    frame: Option<u32>,
}
pub fn inspect(
    project: Option<&str>,
    configured: Option<PathBuf>,
    args: Option<Inspect>,
) -> Result<Value> {
    let (service, id, _) = registered_scene::desktop_workbench(project, configured)?;
    let mut route = format!("/api/projects/{id}/paint/scene-summary?");
    let animation = args.is_some();
    if !animation { route.push_str("section=environment"); }
    if let Some(opts) = args {
        for (name, val) in [
            ("kind", opts.kind),
            ("target", opts.target),
            ("frame", opts.frame.map(|n| n.to_string())),
        ] {
            if let Some(v) = val {
                route.push_str(&format!("{name}="));
                for b in v.bytes() {
                    route.push_str(&format!("%{b:02X}"));
                }
                route.push('&');
            }
        }
    }
    let mut result = service.request(&route, None)?;
    if let Some(map) = result.as_object_mut() {
        map.remove(if animation { "lighting" } else { "animation" });
    }
    Ok(result)
}

pub fn edit(
    project: Option<&str>,
    configured: Option<PathBuf>,
    args: Edit,
    op: &str,
) -> Result<Value> {
    let (service, id, data) = registered_scene::desktop_workbench(project, configured)?;
    let revision = registered_scene::desktop_revision(&service, &id)?;
    if revision != args.if_revision {
        return Err(project_history::conflict(revision).into());
    }
    let ext = args
        .from
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let input: Value = if op == "environmentPatch" && matches!(ext.as_str(), "hdr" | "exr") {
        registered_scene::piped(
            registered_scene::console_command(&data, "cli-panorama.mjs")?,
            &json!({"source":std::path::absolute(&args.from)?}),
        )?
    } else if args.from.as_os_str() == "-" {
        serde_json::from_reader(std::io::stdin().lock())?
    } else {
        serde_json::from_slice(&fs::read(args.from)?)?
    };
    let operations = if op == "sourceMaterial" {
        let rows = input.as_array().ok_or("需要材质数组 [{name,patch}]")?;
        if rows.iter().any(|row| {
            row.as_object().is_none_or(|m| m.len() != 2)
                || !row["name"].is_string()
                || !row["patch"].is_object()
        }) {
            return Err("每项必须含 name 和 patch".into());
        }
        rows.iter()
            .map(|row| json!({"op":op,"name":row["name"],"patch":row["patch"]}))
            .collect::<Vec<_>>()
    } else {
        vec![json!({"op":op,"patch":input})]
    };
    let count = operations.len();
    let body = json!({"revision":revision,"operations":operations});
    let result = service.post(
        &format!("/api/projects/{id}/paint/commands?receipt=1"),
        body.as_object().unwrap().clone(),
    )?;
    Ok(json!({"project":id,"revision":result["revision"],"operation":op,"commands":count}))
}

pub fn schema() -> Value {
    json!({
        "hdr":"environment patch --from studio.hdr --if-revision N",
        "render":"animation render --frames 1:120 --samples 8 --denoise oidn --resume --output film.mp4",
        "proof":"animation render --frames 1,60,120 --resolution 640x360 --output views.png",
        "transaction":"animation edit --project ID --camera view --frame N --fov DEGREES",
        "channels":super::animation_edit::field_help(),
        "batch":[{"kind":"camera","target":"view","frame":1,"field":"fov","value":50}],
        "inspect":"animation inspect --kind camera --target view --frame 301",
        "edit":"--project ID --if-revision N --from file.json (or - for stdin)",
        "animation patch":[{"kind":"camera","target":"view","keys":[{"frame":1,"values":[2,1,3,0,0,0,0,1,0,40,4,0],"interpolation":"linear"}],"remove":[20]}],
        "camera":"eye xyz, target xyz, up xyz, fov, orthoHeight, orthographic (0/1)",
        "object":"position xyz, rotation degrees xyz, scale xyz",
        "environment patch":{"world":{"fog":0.12,"rotation":120,"ocean":{"foam":0.8}}},
        "material-batch":[{"name":"Steel","patch":{"metallic":0.8,"roughness":0.32}}],
        "notes":"先 inspect。补丁只覆盖给出的字段，数组整体替换。删除可选参数用 null。一次提交一次撤销。"
    })
}

#[derive(clap::Args)]
pub struct Channel {
    #[arg(long)]
    kind: String,
    #[arg(long)]
    target: String,
    #[arg(long)]
    frame: u32,
    /// 名称或从 0 开始的 values 下标。省略返回单个原帧
    #[arg(long, visible_alias = "field")]
    channel: Option<String>,
    /// 省略只查一个数值。写入后自动复核
    #[arg(long, requires = "if_revision", allow_hyphen_values = true)]
    set: Option<f64>,
    #[arg(long, requires = "set")]
    if_revision: Option<u64>,
}

pub fn channel(project: Option<&str>, configured: Option<PathBuf>, args: Channel) -> Result<Value> {
    let channel = args
        .channel
        .as_deref()
        .map(|f| super::animation_edit::channel_index(&args.kind, f))
        .transpose()?;
    if args.set.is_some() && channel.is_none() {
        return Err(super::Error::new("usage","请指定 --channel FIELD，或用 animation edit --kind KIND --target NAME --frame N --field FIELD --set VALUE").into());
    }
    let (service, id, data) = registered_scene::desktop_workbench(project, configured)?;
    let lookup = || -> Result<(u64, Value)> {
        let query = Inspect {
            kind: Some(args.kind.clone()),
            target: Some(args.target.clone()),
            frame: Some(args.frame),
        };
        let response = inspect(Some(&id), Some(data.clone()), Some(query))?;
        let rev = response["revision"].as_u64().ok_or("未返回修订号")?;
        let key = &response["animation"]["rows"]
            .as_array()
            .and_then(|rows| rows.first())
            .ok_or("未找到目标轨道")?["key"];
        if !key.is_object() || channel.is_some_and(|i| !key["values"][i].is_number()) {
            return Err("未找到关键帧或通道".into());
        }
        Ok((rev, key.clone()))
    };
    let (rev, mut key) = lookup()?;
    let Some(channel) = channel else {
        return Ok(json!({"revision":rev,"key":key}));
    };
    let mut values = key["values"].take();
    let before = values[channel].take();
    let Some(v) = args.set else {
        return Ok(json!({"revision":rev,"value":before}));
    };
    if !v.is_finite() {
        return Err("请输入有限数值".into());
    }
    if Some(rev) != args.if_revision {
        return Err(project_history::conflict(rev).into());
    }
    values[channel] = json!(v);
    let body = json!({"revision":rev,"operations":[{"op":"animationPatch","patch":[{
        "kind":args.kind,"target":args.target,"keys":[{"frame":args.frame,"values":values}]
    }]}]});
    let result = service.post(
        &format!("/api/projects/{id}/paint/commands?receipt=1"),
        body.as_object().unwrap().clone(),
    )?;
    let saved = &result["revision"];
    let (current, readback) = lookup().map_err(|e| format!("已提交修订 {saved}，复核失败：{e}"))?;
    if saved.as_u64() != Some(current) || readback["values"][channel].as_f64() != Some(v) {
        return Err(format!("已提交修订 {saved}，读回结果不同，请核对修订 {current}").into());
    }
    Ok(
        json!({"revision":current,"before":before,"value":readback["values"][channel],"verified":true}),
    )
}
