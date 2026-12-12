//! Compare complete CLI calls on an isolated, temporary copy of a portable project.
use arachne_paint::{baked_material_files, file_hash::file_sha256};
use clap::Parser;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::Instant,
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Parser)]
#[command(about = "在临时目录测速，核对部件、工程包和可选的材质预览")]
struct Args {
    #[arg(long)]
    cli: PathBuf,
    #[arg(long)]
    archive: PathBuf,
    /// 旧版命令行程序。设置后交替运行两个版本并核对输出
    #[arg(long)]
    baseline: Option<PathBuf>,
    /// 指定已有材质槽时，同时测量八通道预览
    #[arg(long)]
    slot: Option<String>,
    /// 每轮重开独立副本，测量无几何缓存时全部材质的 256 像素八通道预览
    #[arg(long)]
    all_slots: bool,
    /// 在临时副本上新建填充层并撤销，核对其他图层和蒙版
    #[arg(long, requires = "slot")]
    fill: bool,
    #[arg(long,default_value_t=7,value_parser=clap::value_parser!(u16).range(1..=100))]
    runs: u16,
}

struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn command(cli: &Path, data: &Path) -> Command {
    let mut cmd = Command::new(cli);
    cmd.args(["--json", "--data-dir"])
        .arg(data)
        .current_dir(data)
        .env("ARACHNE_DATA_DIR", data)
        .env("ARACHNE_ALLOW_EXTERNAL_DATA", "1");
    cmd
}

fn execute(cmd: &mut Command) -> Result<(Value, f64)> {
    let start = Instant::now();
    let out = cmd.output()?;
    let ms = start.elapsed().as_secs_f64() * 1000.;
    if !out.status.success() {
        return Err(format!("{cmd:?} {}", String::from_utf8_lossy(&out.stderr)).into());
    }
    Ok((serde_json::from_slice(&out.stdout)?, ms))
}

fn stats(mut values: Vec<f64>) -> Value {
    values.sort_by(f64::total_cmp);
    let n = values.len();
    let median = (values[(n - 1) / 2] + values[n / 2]) / 2.;
    let round = |v: f64| (v * 100.).round() / 100.;
    json!({"medianMs":round(median),"p95Ms":round(values[(95*n).div_ceil(100)-1])})
}

fn measure(
    args: &Args,
    name: &str,
    mut run: impl FnMut(&Path) -> Result<(Value, f64)>,
) -> Result<Value> {
    let mut programs = vec![("current", &args.cli)];
    if let Some(old) = &args.baseline {
        programs.push(("baseline", old));
    }
    let mut samples = std::collections::BTreeMap::<&str, Vec<f64>>::new();
    let mut expected = None;
    // Give each binary one warm-up, then alternate order to reduce cache bias.
    for index in 0..=args.runs {
        for &(label, cli) in &programs {
            let (value, ms) = run(cli)?;
            if expected.get_or_insert_with(|| value.clone()) != &value {
                return Err(format!("{name} 第 {index} 轮 {label} 输出不一致").into());
            }
            if index > 0 {
                samples.entry(label).or_default().push(ms);
            }
        }
        programs.reverse();
    }
    Ok(Value::Object(
        samples
            .into_iter()
            .map(|(k, v)| (k.to_owned(), stats(v)))
            .collect(),
    ))
}

fn measure_fill(args: &Args, root: &Path, id: &str, slot: &str) -> Result<Value> {
    let project = root.join("projects").join(id);
    let draft = project.join("project-draft.json");
    let original: Value = serde_json::from_slice(&fs::read(project.join("project.json"))?)?;
    let primary = original["source"]["material"] == slot;
    let mut revision = original["revision"].as_u64().ok_or("缺少工程修订号")?;
    measure(args, "material fill", |cli| {
        let (receipt, ms) = execute(command(cli, root).args([
            "--project",
            id,
            "material",
            "fill",
            "--slot",
            slot,
            "--layer",
            "测速填充层",
            "--color",
            "#8247ad",
            "--roughness",
            "0.61",
            "--metallic",
            "0.27",
            "--edge-width",
            "1.2",
            "--if-revision",
            &revision.to_string(),
        ]))?;
        let mut doc: Value = serde_json::from_slice(&fs::read(&draft)?)?;
        let stack = if primary {
            &mut doc["paint"]
        } else {
            &mut doc["paint"]["textureSets"][slot]
        };
        let mut added = stack["layers"]
            .as_array_mut()
            .and_then(Vec::pop)
            .ok_or("未找到填充层")?;
        if receipt["revision"] != revision + 1
            || doc["revision"] != revision + 1
            || doc["paint"] != original["paint"]
            || !added["id"].is_string()
            || added["id"] != receipt["createdLayer"]
            || added["kind"] != "fill"
            || ["name", "values", "channels", "maskEffects"]
                .iter()
                .any(|key| added[*key] != receipt[*key])
        {
            return Err("新建图层与回执不一致或改动了其他材质数据".into());
        }
        // Undo with the same reference CLI regardless of the version being timed.
        execute(command(&args.cli, root).args([
            "--project",
            id,
            "project",
            "undo",
            "--if-revision",
            &(revision + 1).to_string(),
        ]))?;
        let restored: Value = serde_json::from_slice(&fs::read(&draft)?)?;
        revision += 2;
        if restored["revision"] != revision || restored["paint"] != original["paint"] {
            return Err("撤销后的涂装数据与原件不同".into());
        }
        added.as_object_mut().unwrap().remove("id");
        Ok((added, ms))
    })
}

fn measure_all_slots(args: &Args, root: &Path, archive: &Path) -> Result<Value> {
    measure(args, "material preview --all-slots", |cli| {
        // Re-open with the same importer for both executables. No sample may
        // inherit the model geometry generated by a previous run.
        let dir = root.join(Uuid::new_v4().to_string());
        fs::create_dir(&dir)?;
        let data = Temp(dir);
        let (opened, _) = execute(
            command(&args.cli, &data.0)
                .args(["project", "open"])
                .arg(archive),
        )?;
        let id = opened["project"].as_str().ok_or("导入回执缺少工程 ID")?;
        let folder = data.0.join("previews");
        let (receipt, ms) = execute(
            command(cli, &data.0)
                .args([
                    "--project",
                    id,
                    "material",
                    "preview",
                    "--all-slots",
                    "--channel",
                    "all",
                    "--size",
                    "256",
                    "--output",
                ])
                .arg(&folder),
        )?;
        let manifest: Value = serde_json::from_slice(&fs::read(folder.join("previews.json"))?)?;
        let rows = receipt["slots"].as_array().ok_or("预览缺少材质清单")?;
        if rows.is_empty()
            || receipt["slots"] != manifest["slots"]
            || receipt["size"] != json!([256, 256])
        {
            return Err("预览清单或分辨率与回执不一致".into());
        }
        let mut slots = Vec::with_capacity(rows.len());
        for (index, row) in rows.iter().enumerate() {
            let slot = row["slot"].as_str().ok_or("预览缺少材质名称")?;
            let mut channels = json!({});
            for (channel, _) in baked_material_files() {
                let file =
                    PathBuf::from(format!("{:03}", index + 1)).join(format!("{channel}.png"));
                if row["files"][channel] != json!(file) {
                    return Err(format!("材质 {slot} 的 {channel} 路径错误").into());
                }
                channels[channel] = Value::String(file_sha256(&folder.join(file))?);
            }
            slots.push(json!({"slot":slot,"channels":channels}));
        }
        Ok((Value::Array(slots), ms))
    })
}

fn main() -> Result<()> {
    let mut args = Args::parse();
    args.cli = args.cli.canonicalize()?;
    args.baseline = args.baseline.map(fs::canonicalize).transpose()?;
    let input = args.archive.canonicalize()?;
    let dir = std::env::temp_dir().join(format!("arachne-bench-{}", Uuid::new_v4()));
    fs::create_dir(&dir)?;
    let data = Temp(dir);
    let root = &data.0;
    let (opened, _) = execute(
        command(&args.cli, root)
            .args(["project", "open"])
            .arg(&input),
    )?;
    let id = opened["project"].as_str().ok_or("导入回执缺少工程 ID")?;
    let project = |cli: &Path| {
        let mut cmd = command(cli, root);
        cmd.arg("--project").arg(id);
        cmd
    };
    let mut report = json!({"runs":args.runs,"inputSha256":file_sha256(&input)?});
    let (model, _) = execute(project(&args.cli).args(["part", "list"]))?;
    report["parts"] = model["partCount"].clone();
    report["partList"] = measure(&args, "part list", |cli| {
        execute(project(cli).args(["part", "list"]))
    })?;
    report["archiveList"] = measure(&args, "part list --archive", |cli| {
        let (list, ms) = execute(
            command(cli, root)
                .args(["part", "list", "--archive"])
                .arg(&input),
        )?;
        if list["parts"] != model["parts"] {
            return Err("工程包和工作副本中的部件不一致".into());
        }
        Ok((list, ms))
    })?;
    report["history"] = measure(&args, "project history", |cli| {
        execute(project(cli).args(["project", "history"]))
    })?;
    let dest = root.join("copy.arcd");
    report["save"] = measure(&args, "project save", |cli| {
        let (_, ms) = execute(
            project(cli)
                .args(["project", "save", "--output"])
                .arg(&dest),
        )?;
        let digest = file_sha256(&dest)?;
        fs::remove_file(&dest)?;
        Ok((Value::String(digest), ms))
    })?;
    if let Some(slot) = &args.slot {
        let folder = root.join("preview");
        report["preview"] = measure(&args, "material preview", |cli| {
            let (_, ms) = execute(
                project(cli)
                    .args([
                        "material",
                        "preview",
                        "--slot",
                        slot,
                        "--channel",
                        "all",
                        "--size",
                        "512",
                        "--output",
                    ])
                    .arg(&folder),
            )?;
            let mut channels = json!({});
            for (channel, _) in baked_material_files() {
                channels[channel] =
                    Value::String(file_sha256(&folder.join(format!("{channel}.png")))?);
            }
            fs::remove_dir_all(&folder)?;
            Ok((channels, ms))
        })?;
        if args.fill {
            report["fill"] = measure_fill(&args, root, id, slot)?;
        }
    }
    if args.all_slots {
        report["allSlotsCold"] = measure_all_slots(&args, root, &input)?;
    }
    println!("{}", serde_json::to_string_pretty(&report)?);
    Ok(())
}
