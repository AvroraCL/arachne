use super::registered_scene;
use arachne_paint::animation::Clip;
use serde_json::{json, Value};
use std::{fs, path::PathBuf, str::FromStr};

#[derive(clap::Subcommand)]
enum Action {
    /// 读取原帧与修订、一次提交、从工作台读回并核对其余工程内容
    Edit(super::animation_edit::Edit),
    /// 查询或修改单个关键帧数值并读回验证
    Key(super::scene_edit::Channel),
    /// 调用工作台导出 MP4、WebM、PNG 或多机位对照图
    Render(super::film::Film),
    /// 精简查询轨道或单个关键帧、修订、环境
    Inspect(super::scene_edit::Inspect),
    /// 局部增改或删除关键帧，数组格式见 animation schema
    Patch(super::scene_edit::Edit),
    /// 查询命令格式、坐标顺序、补丁示例
    Schema,
}

#[derive(clap::Args)]
#[command(args_conflicts_with_subcommands = true)]
pub struct Animation {
    #[command(subcommand)]
    action: Option<Action>,
    /// 导入完整动画 JSON，替换当前动画并生成一条撤销记录
    #[arg(long)]
    from: Option<PathBuf>,
    /// 仅当工程修订号与导出时一致才导入
    #[arg(long, requires = "from", conflicts_with = "sampling")]
    if_revision: Option<u64>,
    /// 读取指定帧的插值结果
    #[arg(long, group = "sampling", conflicts_with = "from")]
    frame: Option<u32>,
    /// 一次读取，按序采样，含首尾，步长默认 1。超过 4096 帧请分块
    #[arg(
        long,
        group = "sampling",
        conflicts_with = "from",
        value_name = "START:END[:STEP]"
    )]
    frames: Option<FrameRange>,
    /// 按名称采样动画片段，--frame 和 --frames 均从片段首帧 0 开始
    #[arg(long, requires = "sampling")]
    clip: Option<String>,
}

impl Animation {
    pub fn structured_reply(&self) -> bool {
        matches!(
            self.action,
            Some(
                Action::Edit(_)
                    | Action::Key(_)
                    | Action::Inspect(_)
                    | Action::Patch(_)
                    | Action::Schema
            )
        )
    }
}

#[derive(Clone, Debug)]
pub(super) struct FrameRange {
    pub(super) start: u32,
    pub(super) end: u32,
    pub(super) step: u32,
}

impl FromStr for FrameRange {
    type Err = &'static str;

    fn from_str(input: &str) -> Result<Self, Self::Err> {
        let range = Self::for_movie(input)?;
        if (range.end - range.start) / range.step + 1 > 4096 {
            return Err("一次最多采样 4096 帧，请分块采样");
        }
        Ok(range)
    }
}
impl FrameRange {
    pub(super) fn for_movie(input: &str) -> Result<Self, &'static str> {
        const FORMAT: &str = "请使用 起始帧:结束帧[:步长]，例如 1:240:2";
        let mut parts = input.split(':');
        let number = |s: &str| {
            if !s.bytes().all(|b| b.is_ascii_digit()) {
                return Err(FORMAT);
            }
            s.parse::<u32>().map_err(|_| FORMAT)
        };
        let start = number(parts.next().ok_or(FORMAT)?)?;
        let end = number(parts.next().ok_or(FORMAT)?)?;
        let step = parts.next().map(number).transpose()?.unwrap_or(1);
        if parts.next().is_some() {
            return Err(FORMAT);
        }
        if start > end || end > 100_000 || step == 0 {
            return Err("帧号应在 0 到 100000 之间，起始帧不超过结束帧，步长必须大于 0");
        }
        Ok(Self { start, end, step })
    }
}

impl FrameRange {
    fn sample(&self, clip: &Clip, name: Option<&str>) -> Result<Value, String> {
        // Validate the requested end even when the stride skips it.
        let offset = match name {
            Some(name) => clip.clip_frame(name, self.end)? - self.end,
            None => 0,
        };
        // The number of active tracks can vary with markers and strips.
        const MAX_POSES: usize = 131_072;
        let mut poses = 0;
        let mut frames = Vec::new();
        for frame in (self.start..=self.end).step_by(self.step as usize) {
            let source = offset + frame;
            let pose = clip.sample(f64::from(source));
            poses += pose.as_array().map_or(0, Vec::len);
            if poses > MAX_POSES {
                return Err("采样结果超过 131072 条轨道姿态，请分块采样".into());
            }
            let mut row = json!({"frame":frame,"sourceFrame":source});
            row["pose"] = pose;
            frames.push(row);
        }
        Ok(Value::Array(frames))
    }
}

pub fn run(
    project: Option<&str>,
    configured: Option<PathBuf>,
    args: Animation,
) -> Result<Value, Box<dyn std::error::Error>> {
    if let Some(action) = args.action {
        return match action {
            Action::Edit(args) => super::animation_edit::run(project, configured, args),
            Action::Key(args) => super::scene_edit::channel(project, configured, args),
            Action::Render(opts) => super::film::run(project, configured, opts),
            Action::Inspect(q) => super::scene_edit::inspect(project, configured, Some(q)),
            Action::Patch(e) => super::scene_edit::edit(project, configured, e, "animationPatch"),
            Action::Schema => Ok(super::scene_edit::schema()),
        };
    }
    let (workbench, id, _) = registered_scene::desktop_workbench(project, configured)?;
    let root = format!("/api/projects/{id}");
    if let Some(file) = args.from {
        let revision = registered_scene::desktop_revision(&workbench, &id)?;
        if args
            .if_revision
            .is_some_and(|expected| expected != revision)
        {
            return Err(super::project_history::conflict(revision).into());
        }
        let clip = Clip::read(serde_json::from_slice(&fs::read(file)?)?)?;
        let body = json!({"revision":revision,"operations":[{"op":"animation","clip":clip}]});
        let result = workbench.post(
            &format!("{root}/paint/commands"),
            body.as_object().unwrap().clone(),
        )?;
        return Ok(
            json!({"project":id,"revision":result["revision"],"animation":result["paint"]["animation"]}),
        );
    }
    if args.frame.is_none() && args.frames.is_none() {
        let mut doc = workbench.request(&root, None)?;
        let value = doc["paint"]["animation"].take();
        return Ok(if value.is_null() {
            json!({"start":1,"end":120,"fps":24,"tracks":[]})
        } else {
            value
        });
    }
    let (clip, revision) = Clip::read_project(workbench.project_json(&id)?.as_ref())?;
    if let Some(frame) = args.frame {
        let frame = match args.clip {
            Some(name) => clip.clip_frame(&name, frame)?,
            None => frame,
        };
        return Ok(clip.sample(frame as f64));
    }
    let range = args.frames.ok_or("缺少采样范围")?;
    let revision = revision.ok_or("缺少工程修订号")?;
    let mut result = json!({"project":id,"revision":revision,"fps":clip.fps});
    if let Some(name) = &args.clip {
        result["clip"] = json!(name);
    }
    result["frames"] = range.sample(&clip, args.clip.as_deref())?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_range_limits_count_samples_not_span() {
        for input in [
            "",
            "1",
            ":2",
            "1:",
            "1:2:",
            "1:2:3:4",
            "1:2:0",
            "2:1",
            "0:4096",
            "0:100001:100",
            "0:4294967295",
            "0:1:4294967296",
            "-1:3",
            "+1:2",
            "0:1:0.5",
        ] {
            assert!(input.parse::<FrameRange>().is_err(), "{input}");
        }
        for input in ["0:0", "1:4096", "0:100000:100", "1:2:4294967295"] {
            assert!(input.parse::<FrameRange>().is_ok(), "{input}");
        }
    }
}
