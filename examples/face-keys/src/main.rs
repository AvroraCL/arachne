//! Offline sample converter. No workbench access, plugin installation or writes to projects.
use serde::Deserialize;
use serde_json::{json, Value};
use std::{env, fs, io::Write, path::PathBuf, process::ExitCode};

// studio.keys accepts one target and up to 128 distinct frames per call.
const BATCH: usize = 128;

// zdu881's PR #30 adds eyelid overlays and a jaw bone alongside Kite's mesh rig.
#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Eye {
    Mesh(String),
    Overlay { layer: String },
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Mouth {
    Mesh(String),
    Jaw { bone: String, rotation: [f64; 3] },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    head: String,
    left_eye: Eye,
    right_eye: Eye,
    mouth: Mouth,
    #[serde(default)]
    closed_scale: f64,
    #[serde(default)]
    open_scale: f64,
    samples: Vec<Sample>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Sample {
    frame: u32,
    pitch: f64,
    yaw: f64,
    roll: f64,
    #[serde(alias = "blinkLeft")]
    blink_l: f64,
    #[serde(alias = "blinkRight")]
    blink_r: f64,
    jaw_open: f64,
}

impl Input {
    fn validate(&self) -> Result<(), String> {
        // Target IDs are only unique within a track kind.
        let mut targets = std::collections::HashSet::new();
        let mut register = |kind, name: &str| -> Result<(), String> {
            if name.trim().is_empty()
                || name == "*"
                || name.len() > 512
                || name.chars().any(char::is_control)
            {
                return Err("请指定有效的骨骼 ID、图层 ID 或物体名称，不能使用通配符".into());
            }
            if !targets.insert((kind, name.to_owned())) {
                return Err(format!("不能重复驱动同一条轨道 {kind} / {name}"));
            }
            Ok(())
        };
        register("bone", &self.head)?;
        for eye in [&self.left_eye, &self.right_eye] {
            match eye {
                Eye::Mesh(name) => {
                    register("object", name)?;
                    if !(0. < self.closed_scale && self.closed_scale <= 1.) {
                        return Err("网格眼睛需要大于 0 且不超过 1 的 closedScale".into());
                    }
                }
                Eye::Overlay { layer } => register("opacity", layer)?,
            }
        }
        match &self.mouth {
            Mouth::Mesh(name) => {
                register("object", name)?;
                if !(1.0..=1e6).contains(&self.open_scale) {
                    return Err("网格嘴部需要 1 到 1000000 之间的 openScale".into());
                }
            }
            Mouth::Jaw { bone, rotation } => {
                register("bone", bone)?;
                if *rotation == [0.; 3] || rotation.iter().any(|v| !(-1e6..=1e6).contains(v)) {
                    return Err("请指定张嘴时的非零旋转角度，每轴绝对值不能超过 1000000".into());
                }
            }
        }
        if self.samples.is_empty() {
            return Err("缺少表情采样".into());
        }
        let mut last = None;
        for s in &self.samples {
            if s.frame > 100_000 || last.is_some_and(|n| s.frame <= n) {
                return Err(format!(
                    "第 {} 帧无效，帧号须在 0 到 100000 内且严格递增",
                    s.frame
                ));
            }
            last = Some(s.frame);
            if [s.blink_l, s.blink_r, s.jaw_open]
                .iter()
                .any(|v| !(0.0..=1.0).contains(v))
                || [s.pitch, s.yaw, s.roll]
                    .iter()
                    .any(|v| !(-1e6..=1e6).contains(v))
            {
                return Err(format!(
                    "第 {} 帧表情应在 0 到 1 之间，旋转角度绝对值不能超过 1000000",
                    s.frame
                ));
            }
        }
        Ok(())
    }

    fn tracks(&self, samples: &[Sample]) -> [(&'static str, Value); 4] {
        let keys = |track: &str, target: &str, values: &dyn Fn(&Sample) -> Value| {
            let keys: Vec<_> = samples
                .iter()
                .map(|s| {
                    json!({
                        "frame":s.frame,"interpolation":"linear","values":values(s)
                    })
                })
                .collect();
            json!({"track":track,"target":target,"keys":keys})
        };
        // Object animation scales about each object's pivot. Keep Z positive at full blink.
        let scale =
            |weight: f64, end: f64| json!([0, 0, 0, 0, 0, 0, 1, 1, (1.0 - weight) + weight * end]);
        let eye = |target: &Eye, blink: fn(&Sample) -> f64| match target {
            Eye::Mesh(name) => keys("object", name, &|s| scale(blink(s), self.closed_scale)),
            Eye::Overlay { layer } => keys("opacity", layer, &|s| json!([blink(s)])),
        };
        let mouth = match &self.mouth {
            Mouth::Mesh(name) => keys("object", name, &|s| scale(s.jaw_open, self.open_scale)),
            Mouth::Jaw { bone, rotation } => keys("bone", bone, &|s| {
                let [x, y, z] = rotation.map(|angle| angle * s.jaw_open);
                json!([0, 0, 0, x, y, z])
            }),
        };
        [
            (
                "head",
                keys("bone", &self.head, &|s| {
                    json!([0, 0, 0, s.pitch, s.roll, s.yaw])
                }),
            ),
            ("left-eye", eye(&self.left_eye, |s| s.blink_l)),
            ("right-eye", eye(&self.right_eye, |s| s.blink_r)),
            ("mouth", mouth),
        ]
    }
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args_os().skip(1);
    let (Some(file), Some(dir), None) = (args.next(), args.next(), args.next()) else {
        return Err("用法：face-keys samples.json NEW_DIRECTORY".into());
    };
    let input: Input = serde_json::from_slice(&fs::read(file)?)?;
    input.validate()?;
    let dir = PathBuf::from(dir);
    fs::create_dir(&dir)?;
    for (i, chunk) in input.samples.chunks(BATCH).enumerate() {
        for (label, request) in input.tracks(chunk) {
            let path = dir.join(format!("{:03}-{label}.json", i + 1));
            let mut out = fs::File::create_new(&path)?;
            out.write_all(&serde_json::to_vec_pretty(&request)?)?;
            println!("{}", path.display());
        }
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Input {
        serde_json::from_str(include_str!("../samples.json")).unwrap()
    }

    #[test]
    fn ordinary_studio_keys_preserve_axes_and_independent_blinks() {
        let input = sample();
        input.validate().unwrap();
        let [(_, head), (_, left), (_, right), (_, mouth)] = input.tracks(&input.samples);
        assert_eq!(head["track"], "bone");
        assert_eq!(head["keys"][1]["values"], json!([0, 0, 0, -5., -4., -22.]));
        assert_eq!(left["keys"][7]["values"][8], 0.12);
        assert_eq!(right["keys"][7]["values"][8], 1.);
        assert_eq!(mouth["keys"][5]["values"][8], 4.);
    }

    #[test]
    fn overlays_and_jaw_use_separate_target_namespaces() {
        let mut input: Input = serde_json::from_str(include_str!("../overlays.json")).unwrap();
        input.validate().unwrap();
        let [(_, head), (_, left), (_, right), (_, jaw)] = input.tracks(&input.samples);
        assert_eq!(head["keys"][1]["values"], json!([0, 0, 0, -8., -5., 15.]));
        assert_eq!(left["track"], "opacity");
        assert_eq!(left["keys"][1]["values"], json!([1.]));
        assert_eq!(right["keys"][1]["values"], json!([0.]));
        assert_eq!(jaw["track"], "bone");
        assert_eq!(jaw["target"], "jaw");
        assert_eq!(jaw["keys"][1]["values"], json!([0, 0, 0, 12., 0., 0.]));
        input.mouth = Mouth::Jaw {
            bone: "head".into(),
            rotation: [-10., 0., 0.],
        };
        assert!(input.validate().is_err());
        input.mouth = Mouth::Jaw {
            bone: "jaw".into(),
            rotation: [0., -10., 0.],
        };
        input.left_eye = Eye::Overlay {
            layer: "jaw".into(),
        };
        input.validate().unwrap();
        assert_eq!(
            input.tracks(&input.samples)[3].1["keys"][1]["values"][4],
            -6.
        );
        input.right_eye = Eye::Overlay {
            layer: "jaw".into(),
        };
        assert!(input.validate().is_err());
    }

    #[test]
    fn reject_bad_input_before_writing() {
        let mut input = sample();
        input.samples[1].frame = 1;
        assert!(input.validate().is_err());
        input = sample();
        input.samples[2].jaw_open = -0.1;
        assert!(input.validate().is_err());
        input = sample();
        input.right_eye = Eye::Mesh("Eye.L".into());
        assert!(input.validate().is_err());
        input = sample();
        input.closed_scale = 0.;
        assert!(input.validate().is_err());
    }
}
