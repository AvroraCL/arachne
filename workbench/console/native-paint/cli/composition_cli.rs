use super::registered_scene;
use serde_json::{json, Map, Value};
use std::{fs, path::PathBuf};

#[derive(clap::Args)]
pub struct Composition {
    /// 用 JSON 数组替换镜头轨（支持可选 transition: cut|dissolve|fade 与 transitionFrames）
    #[arg(long)]
    shots: Option<PathBuf>,
    /// 用 JSON 数组替换文字/图片叠加层（支持字号、字体、对齐、描边、阴影、底框等样式）
    #[arg(long)]
    layers: Option<PathBuf>,
    /// 合成画幅分辨率，如 1920x1080、1080x1920、3840x2160、1080x1080（偶数，256..=3840）
    #[arg(long)]
    resolution: Option<String>,
    /// 合成输出帧率（24 / 25 / 30 / 50 / 60）
    #[arg(long)]
    fps: Option<u64>,
    /// 合成名称
    #[arg(long)]
    name: Option<String>,
    /// 背景色，如 #161616
    #[arg(long)]
    background: Option<String>,
    /// 仅当工程修订号匹配时写入
    #[arg(long)]
    if_revision: Option<u64>,
}

const SUPPORTED_FPS: [u64; 5] = [24, 25, 30, 50, 60];
const SCENE_TRANSITIONS: [&str; 3] = ["cut", "dissolve", "fade"];

fn parse_resolution(raw: &str) -> Result<(u64, u64), String> {
    let (w, h) = raw
        .split_once(['x', 'X'])
        .ok_or_else(|| "分辨率格式应为 宽x高，例如 1920x1080 或 1080x1920".to_string())?;
    let w = w.parse::<u64>().map_err(|_| "宽度必须为整数")?;
    let h = h.parse::<u64>().map_err(|_| "高度必须为整数")?;
    if !(256..=3840).contains(&w) || !(256..=3840).contains(&h) || w % 2 != 0 || h % 2 != 0 {
        return Err("分辨率须为 256..=3840 之间的偶数".into());
    }
    Ok((w, h))
}

fn valid_hex(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

fn prepare(doc: &Value, mut shots: Vec<Value>, output_fps: u64) -> Result<Vec<Value>, String> {
    if !(1..=256).contains(&shots.len()) {
        return Err("请提供 1 到 256 个镜头".into());
    }
    let paint = &doc["paint"];
    let clip = &paint["animation"];
    let first = clip["start"].as_u64().unwrap_or(1);
    let last = clip["end"].as_u64().unwrap_or(120);
    let fps = clip["fps"].as_u64().unwrap_or(24);
    let mut total = 0;
    for (i, shot) in shots.iter_mut().enumerate() {
        let index = i + 1;
        let obj = shot
            .as_object_mut()
            .ok_or_else(|| format!("镜头 {index} 必须是对象"))?;
        let start = obj.entry("start").or_insert(json!(first)).as_u64();
        let end = obj.entry("end").or_insert(json!(last)).as_u64();
        let (Some(a), Some(b)) = (start, end) else {
            return Err(format!("镜头 {index} 需要整数帧"));
        };
        // The viewport holds the first/last pose outside the animated interval.
        if a > b || b > 100000 || fps == 0 {
            return Err(format!("镜头 {index} 的源帧超出动画范围"));
        }
        let natural = (((b - a + 1) * output_fps + fps / 2) / fps).max(1);
        let length = obj
            .entry("duration")
            .or_insert(json!(natural))
            .as_u64()
            .unwrap_or(0);
        if length == 0 || length > 100000 - total {
            return Err("合成总长应为 1 到 100000 帧".into());
        }
        total += length;
        let id = obj
            .entry("bookmark")
            .or_insert(json!(""))
            .as_str()
            .ok_or("机位必须是字符串")?;
        let valid = match id {
            "" | "fit" => true,
            "main" => !paint["renderCamera"].is_null(),
            _ => paint["renderBookmarks"]
                .as_array()
                .is_some_and(|list| list.iter().any(|v| v["id"] == id)),
        };
        if !valid {
            return Err(format!("镜头 {index} 的机位不存在"));
        }
        if let Some(trans) = obj.get("transition") {
            let t = trans
                .as_str()
                .ok_or_else(|| format!("镜头 {index} 的转场必须是字符串"))?;
            if !SCENE_TRANSITIONS.contains(&t) {
                return Err(format!("镜头 {index} 的转场仅支持 cut、dissolve、fade"));
            }
        }
        if let Some(tf) = obj.get("transitionFrames") {
            let n = tf
                .as_u64()
                .ok_or_else(|| format!("镜头 {index} 的转场帧数必须是整数"))?;
            if !(1..=120).contains(&n) {
                return Err(format!("镜头 {index} 的转场帧数须为 1..=120"));
            }
        }
        obj.insert("scene".into(), json!(true));
        obj.entry("name").or_insert(json!(format!("场景 {index}")));
        obj.entry("keys").or_insert(json!([]));
    }
    Ok(shots)
}

fn prepare_layers(mut layers: Vec<Value>, total_frames: u64) -> Result<Vec<Value>, String> {
    if layers.len() > 64 {
        return Err("叠加层最多 64 个".into());
    }
    let last_frame = total_frames.saturating_sub(1);
    for (i, layer) in layers.iter_mut().enumerate() {
        let index = i + 1;
        let obj = layer
            .as_object_mut()
            .ok_or_else(|| format!("叠加层 {index} 必须是对象"))?;
        let start = obj.entry("start").or_insert(json!(0)).as_u64();
        let end = obj.entry("end").or_insert(json!(last_frame)).as_u64();
        let (Some(a), Some(b)) = (start, end) else {
            return Err(format!("叠加层 {index} 的起止帧必须是整数"));
        };
        if a > b || b > 100000 {
            return Err(format!("叠加层 {index} 的帧范围无效"));
        }
        obj.entry("name").or_insert(json!(format!("叠加层 {index}")));
        obj.entry("blend").or_insert(json!("normal"));
        obj.entry("mask").or_insert(json!("none"));
        obj.entry("keys").or_insert(json!([]));
        if obj.get("asset").is_none() {
            let text = obj
                .entry("text")
                .or_insert(json!(""))
                .as_str()
                .ok_or_else(|| format!("叠加层 {index} 的文字必须是字符串"))?;
            if text.len() > 256 {
                return Err(format!("叠加层 {index} 的文字超过 256 字符"));
            }
            let color = obj
                .entry("color")
                .or_insert(json!("#ffffff"))
                .as_str()
                .ok_or_else(|| format!("叠加层 {index} 的颜色必须是 #RRGGBB"))?;
            if !valid_hex(color) {
                return Err(format!("叠加层 {index} 的颜色必须是 #RRGGBB"));
            }
        }
    }
    Ok(layers)
}

pub fn run(
    project: Option<&str>,
    configured: Option<PathBuf>,
    args: Composition,
) -> Result<Value, Box<dyn std::error::Error>> {
    let has_write = args.shots.is_some()
        || args.layers.is_some()
        || args.resolution.is_some()
        || args.fps.is_some()
        || args.name.is_some()
        || args.background.is_some();
    if args.if_revision.is_some() && !has_write {
        return Err("--if-revision 需要配合写入参数使用".into());
    }
    let (service, id, _) = registered_scene::desktop_workbench(project, configured)?;
    let root = format!("/api/projects/{id}");
    let mut doc = service.request(&root, None)?;
    if has_write {
        let revision = doc["revision"].as_u64().ok_or("缺少工程修订号")?;
        if args.if_revision.is_some_and(|r| r != revision) {
            return Err("工程已变化，请重新读取".into());
        }
        let mut payload = Map::new();
        let current_fps = doc["composition"]["fps"].as_u64().unwrap_or(60);
        let output_fps = match args.fps {
            Some(f) if SUPPORTED_FPS.contains(&f) => {
                payload.insert("fps".into(), json!(f));
                f
            }
            Some(_) => return Err("帧率仅支持 24、25、30、50、60".into()),
            None => current_fps,
        };
        if let Some(res) = args.resolution.as_deref() {
            let (w, h) = parse_resolution(res)?;
            payload.insert("width".into(), json!(w));
            payload.insert("height".into(), json!(h));
        }
        if let Some(name) = args.name {
            if name.trim().is_empty() || name.len() > 120 {
                return Err("合成名称须为 1..=120 字符".into());
            }
            payload.insert("name".into(), json!(name.trim()));
        }
        if let Some(bg) = args.background {
            if !valid_hex(&bg) {
                return Err("背景色格式应为 #RRGGBB".into());
            }
            payload.insert("background".into(), json!(bg));
        }
        let mut total_frames = doc["composition"]["shots"]
            .as_array()
            .filter(|a| !a.is_empty())
            .map(|a| a.iter().filter_map(|s| s["duration"].as_u64()).sum::<u64>())
            .unwrap_or_else(|| doc["composition"]["length"].as_u64().unwrap_or(300));
        if let Some(path) = args.shots {
            if fs::metadata(&path)?.len() > 2 * 1024 * 1024 {
                return Err("镜头文件超过 2 MiB".into());
            }
            let shots = prepare(&doc, serde_json::from_slice(&fs::read(path)?)?, output_fps)?;
            total_frames = shots.iter().filter_map(|s| s["duration"].as_u64()).sum();
            payload.insert("shots".into(), Value::Array(shots));
        }
        if let Some(path) = args.layers {
            if fs::metadata(&path)?.len() > 2 * 1024 * 1024 {
                return Err("叠加层文件超过 2 MiB".into());
            }
            let layers = prepare_layers(serde_json::from_slice(&fs::read(path)?)?, total_frames)?;
            payload.insert("layers".into(), Value::Array(layers));
        }
        doc = service.post(
            &format!("{root}/composition/patch?revision={revision}"),
            payload,
        )?;
    }
    let p = &doc["paint"];
    let clip = &p["animation"];
    let cameras: Vec<_> = p["renderBookmarks"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|b| json!({"id":b["id"],"name":b["name"]}))
        .collect();
    Ok(
        json!({"project":id,"revision":doc["revision"],"cameras":cameras,"mainCamera":!p["renderCamera"].is_null(),
        "source":{"start":clip["start"],"end":clip["end"],"fps":clip["fps"]},"composition":doc["composition"]}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cuts_use_source_fps_and_reject_missing_cameras() {
        let doc = json!({"paint":{"animation":{"start":1,"end":120,"fps":24}}});
        let shots = prepare(
            &doc,
            vec![
                json!({}),
                json!({"start":24,"end":47,"transition":"dissolve","transitionFrames":18}),
                json!({"end":1,"duration":80,"transition":"fade"}),
            ],
            60,
        )
        .unwrap();
        assert_eq!(shots[0]["duration"], 300);
        assert_eq!(shots[1]["duration"], 60);
        assert_eq!(shots[1]["transition"], "dissolve");
        assert_eq!(shots[2]["duration"], 80);
        let at_30 = prepare(&doc, vec![json!({"start":1,"end":24})], 30).unwrap();
        assert_eq!(at_30[0]["duration"], 30);
        let held = prepare(&doc, vec![json!({"start":0,"end":150})], 60).unwrap();
        assert_eq!(held[0]["duration"], 378);
        assert_eq!(prepare(&doc, held.clone(), 60).unwrap(), held);
        for bad in [
            json!({"bookmark":"gone"}),
            json!({"start":-1}),
            json!({"duration":0}),
            json!({"end":100001}),
            json!({"transition":"wipe"}),
            json!({"transitionFrames":0}),
        ] {
            assert!(prepare(&doc, vec![bad], 60).is_err());
        }
    }

    #[test]
    fn resolution_and_layer_preparation_validate_inputs() {
        assert_eq!(parse_resolution("1080x1920").unwrap(), (1080, 1920));
        assert_eq!(parse_resolution("3840X2160").unwrap(), (3840, 2160));
        assert!(parse_resolution("1081x1920").is_err());
        assert!(parse_resolution("100x100").is_err());
        let layers = prepare_layers(
            vec![json!({"text":"S-09 信号发生器","fontSize":0.06,"boxOpacity":0.6,"boxColor":"#000000"})],
            180,
        )
        .unwrap();
        assert_eq!(layers[0]["start"], 0);
        assert_eq!(layers[0]["end"], 179);
        assert_eq!(layers[0]["color"], "#ffffff");
        assert!(prepare_layers(vec![json!({"text":"bad","color":"red"})], 60).is_err());
    }
}
