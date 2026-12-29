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
    /// 跨帧降噪。auto 用于连续 OIDN 视频，续渲或超出 4K 像素预算时关闭
    #[arg(long, value_parser=["auto","on","off"], default_value="auto")]
    temporal: String,
    /// 时序重建。quality 使用 75% 边长，balanced 与 Mac MetalFX 使用 2/3
    #[arg(long,value_parser=["native","quality","balanced","metalfx"],default_value="native")]
    upscale: String,
    /// 神经重建插件。只处理指定的材质名，可重复传入
    #[arg(long)]
    neural_material: Vec<String>,
    /// 将解析海面加入神经重建范围
    #[arg(long)]
    neural_water: bool,
    /// 指定增强表面起伏的已选材质名，可重复传入
    #[arg(long)]
    neural_relief: Vec<String>,
    /// 表面起伏强度 0..100，选中起伏材质后默认 70
    #[arg(long,value_parser=clap::value_parser!(u8).range(0..=100))]
    neural_relief_strength: Option<u8>,
    /// 海浪层次 0..100，需同时选择 --neural-water，默认关闭
    #[arg(long,value_parser=clap::value_parser!(u8).range(0..=100))]
    neural_waves: Option<u8>,
    /// 材质细节强度 0..100，默认 35
    #[arg(long,value_parser=clap::value_parser!(u8).range(0..=100))]
    neural_detail: Option<u8>,
    /// 时序稳定强度 0..100，默认 65
    #[arg(long,value_parser=clap::value_parser!(u8).range(0..=100))]
    neural_stability: Option<u8>,
    /// 使用实时材质代替默认的路径追踪
    #[arg(long, conflicts_with = "samples")]
    realtime: bool,
    /// 缓存无损帧，中断后原命令可续渲
    #[arg(long)]
    resume: bool,
    /// 视频音频。auto 混入工程内音轨并报告未收集的音轨，on 要求音轨齐全，off 静音
    #[arg(long, value_parser = ["auto", "on", "off"], default_value = "auto")]
    audio: String,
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

// Mirror the browser's sheet and camera constraints before starting Chromium.
fn validate_sheet(shots: &[Value], w: u32, h: u32, compare: bool) -> Result<()> {
    if !(1..=64).contains(&shots.len()) {
        return Err("需要 1..64 项 {frame,camera?}".into());
    }
    for (i, shot) in shots.iter().enumerate() {
        if !matches!(shot["frame"].as_u64(), Some(0..=100_000))
            || shot
                .as_object()
                .is_none_or(|o| o.keys().any(|k| k != "frame" && k != "camera"))
        {
            return Err(format!(
                "第 {} 项需要 {{frame,camera?}}，帧号为 0..100000 的整数",
                i + 1
            )
            .into());
        }
        if let Some(camera) = shot.get("camera") {
            let valid = <[f64; 12] as serde::Deserialize>::deserialize(camera).is_ok_and(|v| {
                v.iter().all(|n| n.is_finite())
                    && (0..3).any(|j| (v[j] - v[j + 3]).abs() > 1e-7)
                    && v[6..9].iter().any(|n| n.abs() > 1e-7)
                    && v[9] > 0.
                    && v[9] < 180.
                    && v[10] > 0.
                    && matches!(v[11], 0. | 1.)
            });
            if !valid {
                return Err(format!(
                    "第 {} 项 camera 需要有效的 12 个数字，机位与目标不能重合，上方向不能为空",
                    i + 1
                )
                .into());
            }
        }
    }
    let count = shots.len() as u64;
    let cols = (count as f64).sqrt().ceil() as u64;
    let width = cols * u64::from(w) * if compare { 2 } else { 1 };
    let height = count.div_ceil(cols) * u64::from(h);
    if width.max(height) > 16384 || width * height > 67_108_864 {
        return Err("对照图过大，请减小单帧分辨率".into());
    }
    Ok(())
}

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
        let continuous = movie && !self.resume && w * h <= 8_388_608;
        if self.temporal == "on" && !continuous {
            return Err("跨帧降噪需要连续导出视频，不能与 --resume 同用，最多 8388608 像素".into());
        }
        if self.temporal == "on" || (self.temporal == "auto" && continuous && self.denoise != "off")
        {
            options["temporal"] = json!(0.65);
        }
        if self.upscale != "native" {
            if !continuous || self.realtime || self.temporal == "off" || w.min(h) < 16 {
                return Err("时序重建需要连续路径追踪视频，边长至少 16，最多 8388608 像素，不能关闭跨帧降噪或续渲".into());
            }
            if self.upscale == "metalfx" && !cfg!(target_os = "macos") {
                return Err("MetalFX 仅适用于支持该功能的 Mac，请使用 balanced".into());
            }
            options["temporal"] = json!(0.65);
            options["upscale"] = json!(self.upscale);
        }
        if self.neural_waves.is_some() && !self.neural_water {
            return Err("请同时使用 --neural-water 选择海面".into());
        }
        if self.neural_relief_strength.is_some() && self.neural_relief.is_empty() {
            return Err("请先用 --neural-relief 指定起伏材质".into());
        }
        let relief: std::collections::BTreeSet<_> = self.neural_relief.iter().collect();
        if relief.len() != self.neural_relief.len()
            || relief.iter().any(|m| !self.neural_material.contains(m))
        {
            return Err("--neural-relief 必须是 --neural-material 中已选的材质名且不能重复".into());
        }
        if self.neural_water || !self.neural_material.is_empty() {
            if self.upscale != "native"
                || self.realtime
                || self.resume
                || self.temporal == "off"
                || w * h > 8_388_608
                || w.min(h) < 16
            {
                return Err("神经重建需要原生路径追踪，边长至少 16，最多 8388608 像素，不能关闭跨帧处理或续渲".into());
            }
            let names: std::collections::BTreeSet<_> = self.neural_material.iter().collect();
            if names.len() != self.neural_material.len()
                || names.len() > 32
                || names.iter().any(|s| s.trim().is_empty())
            {
                return Err("请指定不重复的材质名称，最多 32 个".into());
            }
            options["neural"] = json!({"materials":self.neural_material,"water":self.neural_water,
                "detail":self.neural_detail.unwrap_or(35),"stability":self.neural_stability.unwrap_or(65)});
            if !relief.is_empty() {
                options["neural"]["relief"] = json!(self.neural_relief);
                options["neural"]["reliefStrength"] =
                    json!(self.neural_relief_strength.unwrap_or(70));
            }
            if let Some(waves) = self.neural_waves {
                options["neural"]["waves"] = json!(waves);
            }
            options["oidn"] = json!(true);
            options["guides"] = json!(true);
            options["temporal"] = json!(0.65);
        } else if self.neural_detail.is_some() || self.neural_stability.is_some() {
            return Err("请先用 --neural-material 或 --neural-water 选择处理范围".into());
        }
        let mut shots = Vec::new();
        if movie {
            if self.compare.is_some() {
                return Err("--compare 只支持 PNG".into());
            }
            let range = super::animation_cli::FrameRange::for_movie(
                self.frames.as_deref().ok_or("视频需要 --frames 1:120")?,
            )?;
            if range.step > 100_000 {
                return Err("视频帧步长不能超过 100000".into());
            }
            options["start"] = json!(range.start);
            options["end"] = json!(range.end);
            options["step"] = json!(range.step);
        } else {
            if self.audio != "auto" {
                return Err("--audio 仅用于 MP4 或 WebM 视频".into());
            }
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
            validate_sheet(&shots, w, h, self.compare.is_some())?;
        }
        Ok(
            json!({"width":w,"height":h,"type":ty,"options":options,"shots":shots,
            "revision":self.if_revision,"audio":self.audio,"output":std::path::absolute(&self.output)?,
            "compare":self.compare.as_ref().map(std::path::absolute).transpose()?}),
        )
    }
}

pub fn run(project: Option<&str>, configured: Option<PathBuf>, args: Film) -> Result<Value> {
    let started = std::time::Instant::now();
    let mut job = args.plan()?;
    if args.output.try_exists()? {
        return Err("输出文件已存在，请更换文件名".into());
    }
    let (service, id, data) = desktop_workbench(project, configured)?;
    job["project"] = json!(id);
    job["base"] = json!(service.base);
    let mut receipt = piped(console_command(&data, "cli-film.mjs")?, &job)?;
    // elapsedMs stops at file creation. A full browser may take several
    // seconds to shut down even after a successful export.
    receipt["totalMs"] = json!(started.elapsed().as_millis());
    Ok(receipt)
}

// Success already confirms the requested output. Keep warnings and cache
// hits visible. Full paths and sampling diagnostics are available with --json.
pub(super) fn brief(mut receipt: Value) -> Value {
    let ready = receipt["elapsedMs"].as_u64();
    if let Some(map) = receipt.as_object_mut() {
        map.retain(|key, v| match key.as_str() {
            "width" | "height" | "output" | "project" | "exportMs" | "drawn" => false,
            "textures" => v["reduced"] != false,
            "totalMs" => match (ready, v.as_u64()) {
                (Some(file), Some(total)) => total.saturating_sub(file) >= 1000,
                _ => true,
            },
            "reused" => v.as_u64() != Some(0),
            _ => true,
        });
    }
    receipt
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;
    #[test]
    fn short_receipts_retain_warnings_and_resumed_frames() {
        let mut r = json!({"output":"a","width":800,"height":600,"project":"id","count":12,"drawn":12,
            "reused":0,"revision":7,"exportMs":123,"drawMs":120,"elapsedMs":260,"totalMs":410,
            "textures":{"reduced":false}});
        assert_eq!(
            brief(r.clone()),
            json!({"count":12,"revision":7,"drawMs":120,"elapsedMs":260})
        );
        r["textures"]["reduced"] = json!(true);
        r["reused"] = json!(3);
        r["cacheRetained"] = json!(true);
        r["totalMs"] = json!(1260);
        let result = brief(r);
        assert_eq!(result["totalMs"], 1260);
        assert_eq!(result["textures"]["reduced"], true);
        assert_eq!(result["cacheRetained"], true);
        assert_eq!(result["reused"], 3);
    }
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
    fn movie_audio_policy_is_independent_of_cached_video_frames() {
        let args = ["--frames", "1:8:2", "--resume", "--output", "a.webm"];
        let default = plan(&args).unwrap();
        assert_eq!(default["audio"], "auto");
        for mode in ["on", "off"] {
            let job = plan(&[args.as_slice(), &["--audio", mode]].concat()).unwrap();
            assert_eq!(job["audio"], mode);
            assert_eq!(job["options"], default["options"]);
            assert!(plan(&["--frame", "1", "--output", "a.png", "--audio", mode]).is_err());
        }
        assert!(plan(&[args.as_slice(), &["--audio", "invalid"]].concat()).is_err());
    }
    #[test]
    fn temporal_history_is_only_automatic_for_continuous_denoised_video() {
        let base = [
            "--frames",
            "1:3",
            "--denoise",
            "oidn-detail",
            "--output",
            "a.mp4",
        ];
        assert_eq!(plan(&base).unwrap()["options"]["temporal"], 0.65);
        for extra in [
            &["--temporal", "off"][..],
            &["--resume"],
            &["--resolution", "7680x4320"],
        ] {
            assert!(
                plan(&[base.as_slice(), extra].concat()).unwrap()["options"]["temporal"].is_null()
            );
        }
        assert!(plan(&[base.as_slice(), &["--resume", "--temporal", "on"]].concat()).is_err());
        assert!(plan(&["--frame", "1", "--temporal", "on", "--output", "x.png"]).is_err());
    }
    #[test]
    fn temporal_reconstruction_requires_continuous_trace_video() {
        let base = [
            "--frames",
            "1:3",
            "--upscale",
            "balanced",
            "--output",
            "a.mp4",
        ];
        let job = plan(&base).unwrap();
        assert_eq!(job["options"]["temporal"], 0.65);
        assert_eq!(job["options"]["upscale"], "balanced");
        for extra in [&["--temporal", "off"][..], &["--resume"], &["--realtime"]] {
            assert!(plan(&[base.as_slice(), extra].concat()).is_err());
        }
        assert!(plan(&["--frame", "1", "--upscale", "quality", "--output", "x.png"]).is_err());
    }
    #[test]
    fn relief_is_opt_in_and_cannot_expand_the_scope() {
        let base = [
            "--frame",
            "1",
            "--output",
            "a.png",
            "--neural-material",
            "Hull",
        ];
        let run = |opts: &[&str]| plan(&[base.as_slice(), opts].concat());
        assert!(run(&[]).unwrap()["options"]["neural"]["relief"].is_null());
        for args in [
            &["--neural-relief", "Deck"][..],
            &["--neural-relief", "Hull", "--neural-relief", "Hull"],
            &["--neural-relief-strength", "20"],
            &["--neural-waves", "50"],
            &["--neural-water", "--neural-waves", "101"],
        ] {
            assert!(run(args).is_err());
        }
        let job = run(&[
            "--neural-water",
            "--neural-waves",
            "80",
            "--neural-relief",
            "Hull",
        ])
        .unwrap();
        assert_eq!(job["options"]["neural"]["relief"], json!(["Hull"]));
        assert_eq!(job["options"]["neural"]["reliefStrength"], 70);
        assert_eq!(job["options"]["neural"]["waves"], 80);
    }
    #[test]
    fn neural_requires_an_explicit_scope_and_compatible_export() {
        let base = ["--frames", "1:5", "--output", "x.mp4"];
        let scoped = [
            base.as_slice(),
            &["--neural-material", "Flight deck", "--neural-water"],
        ]
        .concat();
        let job = plan(&scoped).unwrap();
        assert_eq!(
            job["options"]["neural"]["materials"],
            json!(["Flight deck"])
        );
        assert_eq!(job["options"]["guides"], true);
        assert_eq!(job["options"]["neural"]["water"], true);
        for args in [
            &["--upscale", "quality"][..],
            &["--realtime"],
            &["--resume"],
            &["--neural-detail", "101"],
            &["--neural-material", "Flight deck"],
        ] {
            assert!(plan(&[scoped.as_slice(), args].concat()).is_err());
        }
        assert!(plan(&[base.as_slice(), &["--neural-detail", "60"]].concat()).is_err());
        assert!(plan(&["--frame", "1", "--neural-water", "--output", "test.png"]).is_ok());
        assert!(plan(&base).unwrap()["options"]["neural"].is_null());
    }
    #[test]
    fn preflight_all_shots_including_comparison_canvas_and_camera_axes() {
        let shot = json!({"frame":100000,"camera":[0,0,1,0,0,0,0,1,0,150,1,0]});
        let mut pair = [json!({"frame":0}), shot.clone()];
        assert!(validate_sheet(&pair, 4096, 4096, true).is_ok());
        assert!(validate_sheet(&pair, 4097, 2, true).is_err());
        assert!(validate_sheet(&pair, 4096, 4097, true).is_err());
        for (index, value) in [(2, 0), (7, 0), (9, 180), (10, 0), (11, 2)] {
            pair[1] = shot.clone();
            pair[1]["camera"][index] = json!(value);
            assert!(validate_sheet(&pair, 640, 480, false)
                .unwrap_err()
                .to_string()
                .contains("第 2 项"));
        }
        for camera in [
            json!(null),
            json!([1, 2]),
            json!([0, 0, 1, 0, 0, 0, 0, 1, 0, 40, 1, 0, 0]),
        ] {
            pair[1]["camera"] = camera;
            assert!(validate_sheet(&pair, 640, 480, false).is_err());
        }
        assert!(plan(&["--frame", "100001", "--output", "x.png"]).is_err());
        assert!(plan(&["--frames", "1:2:100001", "--output", "x.mp4"]).is_err());
        assert!(plan(&[
            "--frames",
            "1,2,3,4",
            "--resolution",
            "8192x8192",
            "--output",
            "x.png"
        ])
        .is_err());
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
