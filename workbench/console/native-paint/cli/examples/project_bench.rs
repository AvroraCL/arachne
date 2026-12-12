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
    }
    println!("{}", serde_json::to_string_pretty(&report)?);
    Ok(())
}
