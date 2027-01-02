//! Path-traced 3D rendering and render job control via the running workbench.
use super::{local_workbench::Workbench, registered_scene, Error};
use clap::{Args, Subcommand};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{
    error::Error as StdError,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn StdError>>;

const MAX_DOWNLOAD_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Subcommand)]
pub enum Render {
    /// 独立 GPU 模型预览，仅使用 GLB 或 ARCD 注册模型的几何和材质系数，不加载工程图层
    NativePreview {
        #[arg(long)]
        model: PathBuf,
        #[arg(long)]
        output: PathBuf,
        #[arg(long, default_value_t = 512)]
        width: u32,
        #[arg(long, default_value_t = 384)]
        height: u32,
        #[arg(long, default_value_t = 8)]
        samples: u32,
        #[arg(long, default_value_t = 2)]
        bounces: u32,
        #[arg(long, default_value="auto", value_parser=["auto","bvh","hardware"])]
        traversal: String,
    },
    /// 提交单张路径追踪 3D 出图任务（可加 --wait 等待完成并下载 PNG 或 EXR）
    Start(Start),
    /// 批量渲染已保存的相机机位
    Batch(Batch),
    /// 查询可渲染物体、默认机位和已存相机书签
    Objects,
    /// 查询或等待出图任务状态
    Status(Status),
    /// 取消运行中的出图任务
    Cancel(JobControl),
    /// 重试失败或已取消的出图任务
    Retry(JobControl),
}

#[derive(Args)]
pub struct Start {
    /// 优先使用原生 GPU 路径追踪（PNG、单层 EXR）。不支持的场景会提示并使用标准渲染器
    #[arg(long)]
    native: bool,
    /// 渲染设置 JSON 文件（包含 width、height、samples、camera 等）
    #[arg(long)]
    settings: Option<PathBuf>,
    /// 输出宽度（像素）
    #[arg(long)]
    width: Option<u32>,
    /// 输出高度（像素）
    #[arg(long)]
    height: Option<u32>,
    /// 路径追踪采样数
    #[arg(long)]
    samples: Option<u32>,
    /// 使用 Open Image Denoise 降噪（需要 OIDN 运行库）
    #[arg(long)]
    oidn: bool,
    /// 启用透明背景
    #[arg(long)]
    transparent: bool,
    /// 使用工程已保存的默认相机
    #[arg(long)]
    use_project_camera: bool,
    /// 使用工程已保存的渲染预设
    #[arg(long)]
    use_project_preset: bool,
    /// 指定工程修订号
    #[arg(long)]
    if_revision: Option<u64>,
    /// 阻塞等待渲染完成
    #[arg(long)]
    wait: bool,
    /// 渲染完成后保存 PNG 校样，指定 .exr 时下载 EXR 成片（自动启用 --wait）
    #[arg(long)]
    output: Option<PathBuf>,
    /// 允许覆盖已有的 --output 文件
    #[arg(long)]
    replace: bool,
    /// 最长等待秒数（默认 600 秒）
    #[arg(long, default_value_t = 600)]
    timeout: u64,
}

#[derive(Args)]
pub struct Batch {
    /// 渲染设置 JSON 文件
    #[arg(long)]
    settings: Option<PathBuf>,
    /// 指定要渲染的相机书签 ID，可重复，省略时按工程顺序渲染全部已存机位
    #[arg(long = "bookmark")]
    bookmarks: Vec<String>,
    /// 指定工程修订号
    #[arg(long)]
    if_revision: Option<u64>,
    /// 等待所有批量渲染任务完成
    #[arg(long)]
    wait: bool,
    /// 最长等待秒数（默认 1200 秒）
    #[arg(long, default_value_t = 1200)]
    timeout: u64,
}

#[derive(Args)]
pub struct Status {
    /// 出图任务 ID
    #[arg(long)]
    job: String,
    /// 等待任务到达终态
    #[arg(long)]
    wait: bool,
    /// 任务完成后保存 PNG 校样，指定 .exr 时下载 EXR 成片（自动启用 --wait）
    #[arg(long)]
    output: Option<PathBuf>,
    /// 允许覆盖已有的 --output 文件
    #[arg(long)]
    replace: bool,
    /// 最长等待秒数（默认 600 秒）
    #[arg(long, default_value_t = 600)]
    timeout: u64,
}

#[derive(Args)]
pub struct JobControl {
    /// 出图任务 ID
    #[arg(long)]
    job: String,
    /// 指定工程修订号
    #[arg(long)]
    if_revision: Option<u64>,
}

fn validate_job_id(id: &str) -> Result<&str> {
    if (1..=100).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        Ok(id)
    } else {
        Err(Error::new("usage", "无效的任务 ID").into())
    }
}

fn read_settings(path: Option<&Path>) -> Result<Map<String, Value>> {
    match path {
        Some(file) => {
            let value: Value = serde_json::from_slice(&fs::read(file)?)?;
            Ok(value
                .as_object()
                .ok_or_else(|| Error::new("usage", "渲染设置文件必须是 JSON 对象"))?
                .clone())
        }
        None => Ok(Map::new()),
    }
}

pub(super) fn wait_for_job(workbench: &Workbench, project_id: &str, job_id: &str, timeout_secs: u64) -> Result<Value> {
    let started = Instant::now();
    let budget = Duration::from_secs(timeout_secs.max(1));
    let route = format!("/api/projects/{project_id}/jobs/{job_id}");
    loop {
        let before = Instant::now();
        // A newer workbench wakes the request on job completion. Older
        // workbenches ignore waitMs and still return an ordinary snapshot.
        let remaining = budget.saturating_sub(started.elapsed());
        let wait_ms = remaining.as_millis().min(2_000);
        let job = workbench.request(&format!("{route}?waitMs={wait_ms}"), None)?;
        let status = job["status"].as_str().unwrap_or("");
        if matches!(status, "completed" | "failed" | "cancelled" | "interrupted" | "corrupt") {
            return Ok(job);
        }
        let remaining = budget.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            return Err(Error::new("timeout", format!("等待出图任务 {job_id} 超时")).into());
        }
        // Do not busy-poll an older service. A long request already paid
        // this interval, and never sleeps again before its next request.
        let pause = Duration::from_millis(250).saturating_sub(before.elapsed()).min(remaining);
        if !pause.is_zero() {
            thread::sleep(pause);
        }
    }
}

fn find_render_artifact(job: &Value, files_prefix: &str, output: &Path) -> Option<String> {
    let exr = output.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("exr"));
    let suffix = if exr { ".exr" } else { ".png" };
    let name = job[if exr { "outputUrl" } else { "renderUrl" }]
        .as_str()
        .and_then(|url| url.strip_prefix(files_prefix))
        .filter(|name| name.ends_with(suffix));
    // Older jobs may only list their artifacts. Never put the PNG preview
    // or a report into a file requested as EXR.
    name.or_else(|| {
        job["artifacts"].as_array()?.iter()
            .filter_map(|item| item["name"].as_str().or_else(|| item.as_str()))
            .find(|name| name.ends_with(suffix))
    }).or_else(|| {
        let key = if exr { "exr" } else { "png" };
        job["outputs"][key].as_str().or_else(|| job["outputs"]["image"].as_str())
            .filter(|name| name.ends_with(suffix))
    }).map(str::to_owned)
}

pub(super) fn download_job_output(
    workbench: &Workbench,
    project_id: &str,
    job: &Value,
    output: &Path,
    replace: bool,
) -> Result<(String, String)> {
    if !replace && output.try_exists()? {
        return Err(super::output_exists(output).into());
    }
    let status = job["status"].as_str().unwrap_or("");
    if status != "completed" {
        let msg = job["error"].as_str().unwrap_or("渲染任务未成功完成");
        return Err(Error::new("render_failed", msg).into());
    }
    let job_id = job["id"].as_str().ok_or("缺少任务 ID")?;
    let files_prefix = format!("/api/projects/{project_id}/jobs/{job_id}/files/");
    let artifact =
        find_render_artifact(job, &files_prefix, output).ok_or("渲染任务没有所选格式的成品文件")?;
    let digest = workbench.stream_file(&format!("{files_prefix}{artifact}"), |reader| {
        save_artifact(output, replace, &artifact, job, reader)
    })?;
    Ok((artifact, digest))
}

fn save_artifact(
    output: &Path,
    replace: bool,
    artifact: &str,
    job: &Value,
    mut reader: impl Read,
) -> Result<String> {
    let render = &job["render"];
    // An EXR job's primary digest refers to the EXR, not the PNG preview.
    let expected = if artifact.ends_with(".png") {
        render["pngSha256"].as_str().or_else(|| {
            (render["fileFormat"] == "PNG").then(|| render["sha256"].as_str()).flatten()
        })
    } else if artifact.ends_with(".exr") {
        render["exrSha256"].as_str().or_else(|| job["outputSha256"].as_str())
    } else {
        None
    };
    super::delivery_cli::Output { output: output.to_owned(), replace }.publish(|file| {
        let mut hash = Sha256::new();
        let mut buffer = vec![0; 256 * 1024];
        let mut total = 0_u64;
        loop {
            let count = reader.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            total += count as u64;
            if expected.is_none() && total > MAX_DOWNLOAD_BYTES {
                return Err("未记录指纹的渲染文件超出下载限制".into());
            }
            hash.update(&buffer[..count]);
            file.write_all(&buffer[..count])?;
        }
        let digest = arachne_paint::file_hash::digest_hex(hash.finalize());
        if total == 0 || expected.is_some_and(|hash| digest != hash) {
            return Err(Error::new("render_failed", "下载的出图文件与任务指纹不一致").into());
        }
        Ok(digest)
    })
}

#[test]
fn download_protects_previous_outputs_and_checks_the_selected_render_digest() {
    let root = std::env::temp_dir().join(format!("arachne-render-{}", Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let output = root.join("render.png");
    let backup = root.join("backup.png");
    fs::write(&backup, b"previous").unwrap();
    fs::hard_link(&backup, &output).unwrap();
    let png = b"new PNG";
    let digest = arachne_paint::file_hash::digest_hex(Sha256::digest(png));
    let exr = b"EXR payload";
    let primary = arachne_paint::file_hash::digest_hex(Sha256::digest(exr));
    let job = json!({"render":{"fileFormat":"OPEN_EXR","sha256":primary,"exrSha256":primary,"pngSha256":digest}});
    let save = |replace, data: &[u8]| save_artifact(&output, replace, "frame/render.png", &job, data);
    assert!(save(false, png).is_err());
    assert!(save(true, b"truncated").is_err());
    assert_eq!(fs::read(&output).unwrap(), b"previous");
    assert_eq!(save(true, png).unwrap(), digest);
    assert_eq!(fs::read(&output).unwrap(), png);
    assert_eq!(fs::read(&backup).unwrap(), b"previous");
    let frame = root.join("image.exr");
    assert_eq!(save_artifact(&frame, false, "render.exr", &job, &exr[..]).unwrap(), primary);
    assert!(save_artifact(&frame, true, "render.exr", &job, &png[..]).is_err());
    assert_eq!(fs::read(&frame).unwrap(), exr);
    assert_eq!(fs::read_dir(&root).unwrap().count(), 3);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn render_url_keeps_the_path_relative_to_the_current_job() {
    let prefix = "/api/projects/p/jobs/a/files/";
    let job = json!({"renderUrl":"/api/projects/p/jobs/a/files/path-tracing/render.png"});
    assert_eq!(
        find_render_artifact(&job, prefix, Path::new("out.png")).as_deref(),
        Some("path-tracing/render.png")
    );
    let exr = Path::new("out.EXR");
    assert_eq!(find_render_artifact(&job, prefix, exr), None);
    let mut job = job;
    job["outputUrl"] = json!(format!("{prefix}path-tracing/render.exr"));
    assert_eq!(find_render_artifact(&job, prefix, exr).as_deref(), Some("path-tracing/render.exr"));
    let other = "/api/projects/p/jobs/b/files/";
    assert_eq!(find_render_artifact(&job, other, exr), None);
    assert_eq!(find_render_artifact(&job, other, Path::new("out.png")), None);
}

#[test]
fn render_artifacts_and_outputs_still_work_without_a_render_url() {
    let prefix = "/api/projects/p/jobs/a/files/";
    for job in [
        json!({"artifacts":[{"name":"report.json"},{"name":"render.png"}]}),
        json!({"outputs":{"png":"render.png"}}),
    ] {
        assert_eq!(
            find_render_artifact(&job, prefix, Path::new("out.png")).as_deref(),
            Some("render.png")
        );
    }
}

fn batch_bookmarks(doc: &Value, requested: Vec<String>) -> Result<Vec<String>> {
    if !requested.is_empty() {
        return Ok(requested);
    }
    // The workbench initially checks every stored camera. Its batch endpoint
    // requires explicit IDs so the request stays bound to this revision.
    let bookmarks = doc["paint"]["renderBookmarks"].as_array()
        .filter(|items| !items.is_empty()).ok_or("请先在工程中保存相机书签")?;
    bookmarks.iter().map(|bookmark| {
        bookmark["id"].as_str().filter(|id| !id.is_empty())
            .map(str::to_owned).ok_or_else(|| "相机书签缺少编号".into())
    }).collect()
}

#[test]
fn batch_defaults_to_saved_cameras_in_project_order() {
    let doc = json!({"paint":{"renderBookmarks":[{"id":"side"},{"id":"front"}]}});
    assert_eq!(batch_bookmarks(&doc, vec![]).unwrap(), ["side", "front"]);
    assert_eq!(batch_bookmarks(&doc, vec!["front".into()]).unwrap(), ["front"]);
    assert!(batch_bookmarks(&json!({"paint":{}}), vec![]).is_err());
    assert!(batch_bookmarks(&json!({"paint":{"renderBookmarks":[{}]}}), vec![]).is_err());
}

pub fn run(project: Option<&str>, configured: Option<PathBuf>, command: Render) -> Result<Value> {
    if let Render::NativePreview { model, output, width, height, samples, bounces, traversal } = command {
        return arachne_paint::native_preview(&model, &output, width, height, samples, bounces, &traversal);
    }
    let (workbench, id, _data) = registered_scene::desktop_workbench(project, configured)?;
    let root = format!("/api/projects/{id}");
    let paint = format!("{root}/paint");
    match command {
        Render::NativePreview { .. } => unreachable!(),
        Render::Objects => workbench.request(&format!("{paint}/render-objects"), None),
        Render::Status(args) => {
            let job_id = validate_job_id(&args.job)?;
            let mut job = if args.wait || args.output.is_some() {
                wait_for_job(&workbench, &id, job_id, args.timeout)?
            } else {
                workbench.request(&format!("{root}/jobs/{job_id}"), None)?
            };
            if let Some(out) = &args.output {
                let (artifact, _) = download_job_output(&workbench, &id, &job, out, args.replace)?;
                job["downloadedArtifact"] = json!(artifact);
                job["savedOutput"] = json!(out);
            }
            Ok(job)
        }
        Render::Cancel(args) => {
            let job_id = validate_job_id(&args.job)?;
            let doc = workbench.request(&root, None)?;
            let revision = args
                .if_revision
                .or(doc["revision"].as_u64())
                .ok_or("缺少工程修订")?;
            let mut body = Map::new();
            body.insert("revision".into(), json!(revision));
            body.insert("jobId".into(), json!(job_id));
            workbench.post(&format!("{paint}/render-cancel"), body)
        }
        Render::Retry(args) => {
            let job_id = validate_job_id(&args.job)?;
            let doc = workbench.request(&root, None)?;
            let revision = args
                .if_revision
                .or(doc["revision"].as_u64())
                .ok_or("缺少工程修订")?;
            let mut body = Map::new();
            body.insert("revision".into(), json!(revision));
            body.insert("jobId".into(), json!(job_id));
            body.insert("requestId".into(), json!(Uuid::new_v4().to_string()));
            workbench.post(&format!("{paint}/render-retry"), body)
        }
        Render::Start(args) => {
            if let Some(out) = &args.output {
                if !args.replace && out.try_exists()? {
                    return Err(super::output_exists(out).into());
                }
            }
            let doc = workbench.request(&root, None)?;
            let revision = args
                .if_revision
                .or(doc["revision"].as_u64())
                .ok_or("缺少工程修订")?;
            let mut settings = read_settings(args.settings.as_deref())?;
            if let Some(w) = args.width {
                settings.insert("width".into(), json!(w));
            }
            if let Some(h) = args.height {
                settings.insert("height".into(), json!(h));
            }
            if let Some(s) = args.samples {
                settings.insert("samples".into(), json!(s));
            }
            if args.oidn {
                settings.insert("oidn".into(), json!(true));
            }
            if args.transparent {
                settings.insert("transparent".into(), json!(true));
            }
            let mut body = Map::new();
            body.insert("revision".into(), json!(revision));
            body.insert("requestId".into(), json!(Uuid::new_v4().to_string()));
            if !settings.is_empty() {
                body.insert("settings".into(), Value::Object(settings));
            }
            if args.native {
                body.insert("nativeTrace".into(), json!(true));
            }
            if args.use_project_camera {
                body.insert("useProjectCamera".into(), json!(true));
            }
            if args.use_project_preset {
                body.insert("useProjectPreset".into(), json!(true));
            }
            let submitted = workbench.post(&format!("{paint}/render"), body)?;
            if !args.wait && args.output.is_none() {
                return Ok(submitted);
            }
            let job_id = submitted["id"].as_str().ok_or("出图接口未返回任务 ID")?;
            let mut job = wait_for_job(&workbench, &id, job_id, args.timeout)?;
            if let Some(out) = &args.output {
                let (artifact, _) = download_job_output(&workbench, &id, &job, out, args.replace)?;
                job["downloadedArtifact"] = json!(artifact);
                job["savedOutput"] = json!(out);
            }
            Ok(job)
        }
        Render::Batch(args) => {
            let doc = workbench.request(&root, None)?;
            let revision = args
                .if_revision
                .or(doc["revision"].as_u64())
                .ok_or("缺少工程修订")?;
            let settings = read_settings(args.settings.as_deref())?;
            let mut body = Map::new();
            body.insert("revision".into(), json!(revision));
            body.insert("requestId".into(), json!(Uuid::new_v4().to_string()));
            if !settings.is_empty() {
                body.insert("settings".into(), Value::Object(settings));
            }
            let ids = batch_bookmarks(&doc, args.bookmarks)?;
            body.insert("bookmarkIds".into(), json!(ids));
            let submitted = workbench.post(&format!("{paint}/render-batch"), body)?;
            if !args.wait {
                return Ok(submitted);
            }
            let mut finished = Vec::new();
            if let Some(jobs) = submitted["jobs"].as_array() {
                for entry in jobs {
                    if let Some(job_id) = entry["id"].as_str() {
                        finished.push(wait_for_job(&workbench, &id, job_id, args.timeout)?);
                    }
                }
            }
            Ok(json!({"project": id, "jobs": finished}))
        }
    }
}
