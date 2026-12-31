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
    pub(super) frames: Option<FrameRange>,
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

struct SampledFrames<'a> {
    clip: &'a Clip,
    range: &'a FrameRange,
    offset: u32,
}

impl<'a> SampledFrames<'a> {
    fn new(clip: &'a Clip, range: &'a FrameRange, name: Option<&str>) -> Result<Self, String> {
        // Validate the requested end even when the stride skips it.
        let offset = match name {
            Some(name) => clip.clip_frame(name, range.end)? - range.end,
            None => 0,
        };
        let frames = Self {
            clip,
            range,
            offset,
        };
        if clip.pose_rows(frames.indices().map(|i| i + offset)) > 131_072 {
            return Err("采样结果超过 131072 条轨道姿态，请分块采样".into());
        }
        Ok(frames)
    }

    fn indices(&self) -> impl Iterator<Item = u32> {
        (self.range.start..=self.range.end).step_by(self.range.step as usize)
    }
}

impl serde::Serialize for SampledFrames<'_> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeSeq;
        let mut seq = serializer.serialize_seq(None)?;
        let frames = self.indices().map(|frame| (frame, self.offset + frame));
        self.clip
            .sample_frames(frames, |row| seq.serialize_element(row))?;
        seq.end()
    }
}

impl Animation {
    pub(super) fn output_frames(
        &self,
        project: Option<&str>,
        configured: Option<PathBuf>,
        json_output: bool,
    ) -> Result<(), Box<dyn std::error::Error>> {
        use std::io::{BufWriter, Write};
        let (workbench, id, _) = registered_scene::desktop_workbench(project, configured)?;
        let (clip, revision) = Clip::read_project(workbench.project_json(&id)?.as_ref())?;
        let revision = revision.ok_or("缺少工程修订号")?;
        let frames = SampledFrames::new(
            &clip,
            self.frames.as_ref().ok_or("缺少采样范围")?,
            self.clip.as_deref(),
        )?;
        if !json_output {
            super::output(&json!({"revision": revision}), false);
            return Ok(());
        }
        // Match the original serde_json::Value field order.
        #[derive(serde::Serialize)]
        struct Reply<'a> {
            #[serde(skip_serializing_if = "Option::is_none")]
            clip: Option<&'a str>,
            fps: u32,
            frames: SampledFrames<'a>,
            project: &'a str,
            revision: u64,
        }
        let mut out = BufWriter::with_capacity(65536, std::io::stdout().lock());
        serde_json::to_writer(
            &mut out,
            &Reply {
                project: &id,
                revision,
                fps: clip.fps,
                clip: self.clip.as_deref(),
                frames,
            },
        )?;
        out.write_all(b"\n")?;
        out.flush()?;
        Ok(())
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
    let Some(frame) = args.frame else {
        let mut doc = workbench.request(&root, None)?;
        let value = doc["paint"]["animation"].take();
        return Ok(if value.is_null() {
            json!({"start":1,"end":120,"fps":24,"tracks":[]})
        } else {
            value
        });
    };
    let (clip, _) = Clip::read_project(workbench.project_json(&id)?.as_ref())?;
    let frame = match args.clip {
        Some(name) => clip.clip_frame(&name, frame)?,
        None => frame,
    };
    Ok(clip.sample(frame as f64))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn range_budget_counts_the_last_cut_before_writing() {
        let range = "0:4095".parse::<FrameRange>().unwrap();
        let tracks: Vec<_> = (0..32)
            .map(|i| {
                json!({"kind":"opacity","target":format!("slot{i}"),
                "keys":[{"frame":0,"values":[1],"interpolation":"linear"}]})
            })
            .collect();
        let mut raw = json!({"start":0,"end":4095,"fps":24,"tracks":tracks});
        let exact = Clip::read(raw.clone()).unwrap();
        assert!(SampledFrames::new(&exact, &range, None).is_ok());
        raw["markers"] = json!([{"name":"cut","frame":4095,"camera":[1,2,3,0,0,0,0,1,0,38,1,0]}]);
        let over = Clip::read(raw).unwrap();
        assert!(SampledFrames::new(&over, &range, None).is_err());
        let stride = "0:4095:2".parse::<FrameRange>().unwrap();
        assert!(SampledFrames::new(&over, &stride, None).is_ok());
    }

    #[test]
    fn sampler_handles_camera_cuts_in_both_directions_and_unkeyed_ik_descendants() {
        let mut raw = json!({
            "start":1,"end":12,"fps":24,
            "bones":[
               {"id":"A","name":"upper","object":"link","head":[0,0,0],"tail":[1,0,0],"weight":1},
               {"id":"B","name":"lower","object":"tip","head":[1,0,0],"tail":[2,0,0],"weight":1,"parent":"A","chain":2}
            ],
            "tracks":[
                {"kind":"ik","target":"B","keys":[{"frame":1,"values":[1,1,0],"interpolation":"linear"}]},
                {"kind":"bone","target":"A","keys":[
                   {"frame":1,"values":[0,0,0,0,0,0],"interpolation":"linear"},
                   {"frame":12,"values":[0,0,0,0,0,60],"interpolation":"linear"}
                ]},
                {"kind":"object","target":"body","keys":[
                   {"frame":1,"values":[0,0,0,0,0,0,1,1,1],"interpolation":"bezier","ease":[0.15,0.8]},
                   {"frame":12,"values":[1,2,3,4,5,6,1,1,1],"interpolation":"linear"}
                ]}
            ],
            "markers":[
                 {"name":"A","frame":4,"camera":[1,2,3,0,0,0,0,1,0,38,1,0]},
                 {"name":"B","frame":8,"camera":[3,2,1,0,0,0,0,1,0,46,2,1]}
            ]
        });
        for explicit in [false, true] {
            if explicit {
                raw["tracks"].as_array_mut().unwrap().push(json!({
                    "kind":"camera","target":"view","aim":"body",
                    "keys":[{"frame":1,"values":[4,3,7,0,0,0,0,1,0,39,1,0],"interpolation":"linear"}]
                }));
            }
            let clip = Clip::read(raw.clone()).unwrap();
            let frames = [1, 2, 3, 4, 4, 5, 9, 10, 1, 2, 11, 6];
            let mut index = 0;
            clip.sample_frames(
                frames.into_iter().enumerate().map(|(i, f)| (i as u32, f)),
                |row| {
                    let source = frames[index];
                    let expected =
                        json!({"frame":index, "sourceFrame":source, "pose":clip.sample(source as f64)});
                    assert_eq!(
                        serde_json::to_vec(row).unwrap(),
                        serde_json::to_vec(&expected).unwrap()
                    );
                    index += 1;
                    Ok::<_, ()>(())
                },
            )
            .unwrap();
            assert_eq!(index, frames.len());
        }
    }

    #[test]
    fn streamed_named_frames_match_single_samples_through_mutes_solos_and_cuts() {
        let mut raw = json!({"start":1,"end":10,"fps":24,"clips":[{"name":"转身","start":3,"end":9}],
            "bones":[{"id":"A","name":"upper","object":"link","head":[0,0,0],"tail":[1,0,0],"weight":1}],
            "tracks":[{"kind":"bone","target":"A","keys":[{"frame":1,"values":[0,0,0,0,0,30],"interpolation":"linear"}]}],
            "markers":[{"name":"cut","frame":5,"camera":[1,2,3,0,0,0,0,1,0,38,1,0]}]});
        let range = "0:6:2".parse::<FrameRange>().unwrap();
        for (muted, solo) in [(false, false), (true, false), (false, true)] {
            raw["tracks"][0]["muted"] = json!(muted);
            raw["tracks"][0]["solo"] = json!(solo);
            let clip = Clip::read(raw.clone()).unwrap();
            let frames = SampledFrames::new(&clip, &range, Some("转身")).unwrap();
            let expected: Vec<_> = (3..=9)
                .step_by(2)
                .map(|n| json!({"frame":n-3,"sourceFrame":n,"pose":clip.sample(n as f64)}))
                .collect();
            assert_eq!(
                serde_json::to_vec(&frames).unwrap(),
                serde_json::to_vec(&expected).unwrap()
            );
            let total: usize = expected
                .iter()
                .map(|v| v["pose"].as_array().unwrap().len())
                .sum();
            assert_eq!(clip.pose_rows((3..=9).step_by(2)), total as u64);
        }
    }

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
