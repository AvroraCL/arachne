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
