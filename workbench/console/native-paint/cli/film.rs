//! Native job contract. The workbench renderer owns shaders, OIDN and codecs.
use super::registered_scene::{console_command, desktop_workbench, piped};
use clap::Args;
use serde_json::{json, Value};
use std::{fs, path::PathBuf};

#[derive(Args)]
#[command(group=clap::ArgGroup::new("selection").required(true).args(["frame","frames","shots"]))]
pub struct Film {
    /// 单帧 PNG
    #[arg(long)]
    frame: Option<u32>,
    /// MP4/WebM 起始:结束[:步长] 或 PNG 视角表 1,30,60
    #[arg(long)]
    frames: Option<String>,
    /// PNG 多机位 JSON 数组 [{frame,camera}]。camera 可选，顺序见 animation schema
    #[arg(long)]
    shots: Option<PathBuf>,
    /// 将等尺寸旧版 PNG 与本次视角表并排对比
    #[arg(long)]
    compare: Option<PathBuf>,
    /// 每帧分辨率
    #[arg(long, default_value = "1920x1080")]
    resolution: String,
    #[arg(long,default_value_t=8,value_parser=clap::value_parser!(u32).range(1..=65536))]
    samples: u32,
    /// OIDN 降噪。oidn-detail 同步采集底色与法线，保留纹理细节
    #[arg(long,value_parser=["oidn","oidn-detail","off"],default_value="off",conflicts_with="realtime")]
    denoise: String,
    /// 使用实时材质代替默认的路径追踪
    #[arg(long, conflicts_with = "samples")]
    realtime: bool,
    /// 缓存无损帧，中断后原命令可续渲
    #[arg(long)]
    resume: bool,
    /// 每秒比特数
    #[arg(long,default_value_t=20_000_000,value_parser=clap::value_parser!(u32).range(128000..=500_000_000))]
    bitrate: u32,
    /// 只渲指定修订
    #[arg(long)]
    if_revision: Option<u64>,
    /// 新文件 .mp4、.webm 或 .png
    #[arg(long)]
    output: PathBuf,
}

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

impl Film {
    fn plan(&self) -> Result<Value> {
        let (w, h) = self
            .resolution
            .split_once('x')
            .ok_or("分辨率格式 1920x1080")?;
        let (w, h) = (w.parse::<u32>()?, h.parse::<u32>()?);
        let ty = self
            .output
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let movie = matches!(ty.as_str(), "mp4" | "webm");
        if !movie && ty != "png" {
            return Err("请选择 MP4、WebM 或 PNG".into());
        }
        if !(2..=8192).contains(&w) || !(2..=8192).contains(&h) || movie && (w % 2 + h % 2 != 0) {
            return Err("分辨率须为 2..8192，视频宽高须为偶数".into());
        }
        let mut options = json!({"trace":!self.realtime,"oidn":self.denoise!="off","samples":if self.realtime{1}else{self.samples},"bitrate":self.bitrate,"resume":self.resume});
        if self.denoise == "oidn-detail" {
            options["guides"] = json!(true);
        }
        let mut shots = Vec::new();
        if movie {
            if self.compare.is_some() {
                return Err("--compare 只支持 PNG".into());
            }
            let range = super::animation_cli::FrameRange::for_movie(
                self.frames.as_deref().ok_or("视频需要 --frames 1:120")?,
            )?;
            options["start"] = json!(range.start);
            options["end"] = json!(range.end);
            options["step"] = json!(range.step);
        } else {
            if self.resume {
                return Err("--resume 仅用于视频".into());
            }
            if let Some(n) = self.frame {
                shots.push(json!({"frame":n}));
            }
            if let Some(frames) = &self.frames {
                for s in frames.split(',') {
                    shots.push(json!({"frame":s.parse::<u32>().map_err(|_|"PNG 请用 --frame N 或 --frames 1,10,20")?}));
                }
            }
            if let Some(path) = &self.shots {
                shots = serde_json::from_slice(&fs::read(path)?)?;
            }
            if !(1..=64).contains(&shots.len())
                || shots.iter().any(|s| {
                    s["frame"].as_u64().is_none()
                        || s.as_object()
                            .is_none_or(|o| o.keys().any(|k| k != "frame" && k != "camera"))
                })
            {
                return Err("需要 1..64 项 {frame,camera?}".into());
            }
        }
        Ok(
            json!({"width":w,"height":h,"type":ty,"options":options,"shots":shots,
            "revision":self.if_revision,"output":std::path::absolute(&self.output)?,
            "compare":self.compare.as_ref().map(std::path::absolute).transpose()?}),
        )
    }
}

pub fn run(project: Option<&str>, configured: Option<PathBuf>, args: Film) -> Result<Value> {
    let mut job = args.plan()?;
    if args.output.try_exists()? {
        return Err("输出文件已存在，请更换文件名".into());
    }
    let (service, id, data) = desktop_workbench(project, configured)?;
    job["project"] = json!(id);
    job["base"] = json!(service.base);
    piped(console_command(&data, "cli-film.mjs")?, &job)
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;
    #[derive(Parser)]
    struct Cmd {
        #[command(flatten)]
        render: Film,
    }
    fn plan(args: &[&str]) -> Result<Value> {
        Cmd::try_parse_from(std::iter::once("render").chain(args.iter().copied()))?
            .render
            .plan()
    }
    #[test]
    fn split_video_sampling_limits_and_formats() {
        let v = plan(&["--frames", "1:8000", "--resume", "--output", "out.mp4"]).unwrap();
        assert_eq!(v["options"]["end"], 8000);
        assert!(plan(&["--frame", "1", "--output", "out.mp4"]).is_err());
        assert!(plan(&[
            "--frames",
            "1:2",
            "--resolution",
            "351x240",
            "--output",
            "out.mp4"
        ])
        .is_err());
        let sheet = plan(&["--frames", "20,10", "--realtime", "--output", "out.png"]).unwrap();
        assert_eq!(sheet["shots"][1]["frame"], 10);
        assert_eq!(sheet["options"]["trace"], false);
        let detail = plan(&[
            "--frame",
            "22",
            "--denoise",
            "oidn-detail",
            "--output",
            "out.png",
        ])
        .unwrap();
        assert_eq!(detail["options"]["guides"], true);
        assert_eq!(detail["options"]["oidn"], true);
        assert!(plan(&[
            "--frame",
            "22",
            "--denoise",
            "oidn-detail",
            "--realtime",
            "--output",
            "out.png"
        ])
        .is_err());
    }
}
