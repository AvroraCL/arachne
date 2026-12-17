use super::registered_scene;
use arachne_paint::animation::Clip;
use serde_json::{json, Value};
use std::{fs, path::PathBuf};
#[derive(clap::Args)]
pub struct Animation {
    /// 导入完整动画 JSON，替换当前动画并生成一条撤销记录
    #[arg(long)]
    from: Option<PathBuf>,
    /// 读取指定帧的插值结果
    #[arg(long = "frame", group = "frame", conflicts_with = "from")]
    single: Option<u32>,
    /// 按区间采样，含首尾，步长默认 1。最多 1024 帧，返回有序的 {frame,pose} 数组
    #[arg(long, group = "frame", conflicts_with = "from", value_name = "START:END[:STEP]", value_parser = frame_range)]
    frames: Option<Frames>,
    /// 按名称采样动画片段，帧号从片段首帧 0 开始
    #[arg(long, requires = "frame", conflicts_with = "from")]
    clip: Option<String>,
}

#[derive(Clone)]
struct Frames(Vec<u32>);

fn frame_range(spec: &str) -> Result<Frames, &'static str> {
    let mut parts = spec.split(':');
    let mut number = |default: &str| {
        parts
            .next()
            .unwrap_or(default)
            .parse::<u32>()
            .map_err(|_| "请使用 起帧:止帧[:步长]")
    };
    let (start, end, step) = (number("")?, number("")?, number("1")?);
    if parts.next().is_some() || start > end || step == 0 {
        return Err("请使用 起帧:止帧[:步长]，起帧不能大于止帧，步长须为正数");
    }
    if (end - start) / step >= 1024 {
        return Err("单次最多采样 1024 帧，请分段读取");
    }
    Ok(Frames((start..=end).step_by(step as usize).collect()))
}

pub fn run(
    project: Option<&str>,
    configured: Option<PathBuf>,
    args: Animation,
) -> Result<Value, Box<dyn std::error::Error>> {
    let (workbench, id, _) = registered_scene::desktop_workbench(project, configured)?;
    let root = format!("/api/projects/{id}");
    let doc = workbench.request(&root, None)?;
    if let Some(file) = args.from {
        let clip = Clip::read(serde_json::from_slice(&fs::read(file)?)?)?;
        let body =
            json!({"revision":doc["revision"],"operations":[{"op":"animation","clip":clip}]});
        let result = workbench.post(
            &format!("{root}/paint/commands"),
            body.as_object().unwrap().clone(),
        )?;
        return Ok(
            json!({"project":id,"revision":result["revision"],"animation":result["paint"]["animation"]}),
        );
    }
    let value = doc["paint"]["animation"].clone();
    let clip = if value.is_null() {
        json!({"start":1,"end":120,"fps":24,"tracks":[]})
    } else {
        value
    };
    let sample = |clip: &Clip, frame| -> Result<Value, String> {
        let source = match &args.clip {
            Some(name) => clip.clip_frame(name, frame)?,
            None => frame,
        };
        Ok(clip.sample(source as f64))
    };
    if let Some(frame) = args.single {
        return Ok(sample(&Clip::read(clip)?, frame)?);
    }
    if let Some(Frames(frames)) = args.frames {
        let tracks = clip["tracks"].as_array().map_or(0, Vec::len);
        if tracks.saturating_mul(frames.len()) > 65_536 {
            return Err("帧数与轨道数乘积不能超过 65536，请分段读取".into());
        }
        let clip = Clip::read(clip)?;
        let mut rows = Vec::with_capacity(frames.len());
        for frame in frames {
            let mut row = json!({"frame": frame});
            row["pose"] = sample(&clip, frame)?;
            rows.push(row);
        }
        return Ok(Value::Array(rows));
    }
    Ok(clip)
}

#[test]
fn frame_ranges_are_inclusive_and_bounded() {
    assert_eq!(frame_range("0:2").unwrap().0, [0, 1, 2]);
    assert_eq!(frame_range("3:8:2").unwrap().0, [3, 5, 7]);
    assert_eq!(frame_range("9:9").unwrap().0, [9]);
    assert_eq!(frame_range("1:1024").unwrap().0.len(), 1024);
    for bad in ["1", ":2", "2:1", "0:4:0", "0:2:", "1:3:1:2", "0:1024"] {
        assert!(frame_range(bad).is_err(), "{bad}");
    }
}
