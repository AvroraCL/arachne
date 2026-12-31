//! Dispatch native storage calls. The caller keeps the project mutation and
//! its revision check on the same service thread.

use crate::{desktop_profile, history, job_records, project_assets, project_catalog, transaction as files};
use files::Failure;
use crate::project_catalog::CatalogSource;
use serde_json::value::RawValue;
use std::{
    io::{self, Read, Write},
    path::Path,
};

#[derive(serde::Serialize)]
struct StorageError {
    code: &'static str,
    message: String,
}

impl StorageError {
    fn invalid() -> Self {
        Self {
            code: "EINVAL",
            message: "工程保存请求无效".into(),
        }
    }
}

fn call(root: &Path, request: &[u8]) -> Result<Option<Vec<u8>>, StorageError> {
    let (action, args): (&str, &RawValue) =
        serde_json::from_slice(request).map_err(|_| StorageError::invalid())?;
    call_in(root, action, || execute(action, args.get().as_bytes()))
}

fn call_in<T>(
    root: &Path,
    action: &str,
    operation: impl FnOnce() -> Result<T, Failure>,
) -> Result<T, StorageError> {
    let (result, error) = files::with_root(root, operation);
    if matches!(result, Err(Failure::Invalid)) {
        let (code, message) = match action {
            "recover" | "save" | "publish-formal" | "read-formal" => (
                "EINVALIDPROJECTTRANSACTION",
                "工程的待恢复保存记录损坏，原文件已保留",
            ),
            _ => ("EINVAL", "工程保存请求无效"),
        };
        return Err(StorageError {
            code,
            message: message.into(),
        });
    }
    if let Some(error) = error {
        return Err(StorageError {
            code: files::error_code(&error),
            message: error.to_string(),
        });
    }
    result.map_err(|_| StorageError {
        code: "EIO",
        message: "无法写入或恢复工程保存记录".into(),
    })
}

/// Native command clients use the same recovery, catalog and history dispatch as the desktop.
pub fn storage_value(root: &Path, action: &str, args: impl serde::Serialize) -> io::Result<serde_json::Value> {
    storage_reply(root, action, args)
}

/// A caller that edits a subtree can keep the registered document as RawValue.
pub fn storage_reply<T: serde::de::DeserializeOwned>(
    root: &Path, action: &str, args: impl serde::Serialize,
) -> io::Result<T> {
    let input = serde_json::to_vec(&args)?;
    let bytes = call_in(root, action, || execute(action, &input))
        .map_err(|error| io::Error::other(error.message))?
        .ok_or_else(|| io::Error::other("工程存储返回了无效结果"))?;
    Ok(serde_json::from_slice(&bytes)?)
}

/// The CLI already has the edited project as validated JSON. Keep it borrowed
/// while running exactly the same revision, history and recovery logic as the
/// workbench, without building a second request containing the entire project.
pub fn commit_revision(
    root: &Path,
    options: &serde_json::Value,
    expected: u64,
    document: &RawValue,
    updated: &str,
    operation: &serde_json::Value,
) -> io::Result<serde_json::Value> {
    let metadata = serde_json::to_vec(&(options, updated, operation))?;
    let bytes = call_in(root, "history", || {
        Ok(history::commit_borrowed(&metadata, expected, document))
    })
    .map_err(|error| io::Error::other(error.message))?
    .ok_or_else(|| io::Error::other("工程存储返回了无效结果"))?;
    Ok(serde_json::from_slice(&bytes)?)
}

/// Match the workbench retention policy. A corrupt preference must not prune snapshots.
pub fn history_limit(data: &Path) -> io::Result<u64> {
    let profile = storage_value(data, "load-settings", serde_json::Value::Null)?;
    Ok(if profile.get("error").is_some() {
        1000
    } else {
        // Normalized preferences also accept whole JSON numbers such as 5.0.
        profile["settings"]["preferences"]["historyLimit"].as_f64().unwrap_or(50.) as u64
    })
}

pub fn workspace_layout(workspace: &Path) -> Result<serde_json::Value, Box<dyn std::error::Error>> {
    Ok(serde_json::to_value(crate::workspace_paths::Layout::for_workspace(workspace)?)?)
}

pub fn run(root: &Path) -> io::Result<()> {
    let mut request = Vec::new();
    io::stdin().lock().read_to_end(&mut request)?;
    let reply = call(root, &request);
    drop(request);
    write_reply(io::stdout().lock(), reply, false)
}

pub fn run_worker() -> io::Result<()> {
    serve(io::stdin().lock(), io::stdout().lock())
}

fn serve(mut stdin: impl Read, mut stdout: impl Write) -> io::Result<()> {
    let mut header = [0u8; 4];
    loop {
        // EOF is clean only between frames. Don't acknowledge a partial header.
        match stdin.read_exact(&mut header[..1]) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(()),
            Err(error) => return Err(error),
        }
        stdin.read_exact(&mut header[1..])?;
        let folder_len = u32::from_be_bytes(header) as usize;
        if folder_len == 0 || folder_len > 64 * 1024 {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid folder length"));
        }
        let mut folder_bytes = vec![0u8; folder_len];
        stdin.read_exact(&mut folder_bytes)?;
        let folder = String::from_utf8(folder_bytes)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid folder utf8"))?;

        stdin.read_exact(&mut header)?;
        let payload_len = u32::from_be_bytes(header) as usize;
        if payload_len > 256 * 1024 * 1024 {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "payload too large"));
        }
        let mut payload = vec![0u8; payload_len];
        stdin.read_exact(&mut payload)?;

        let reply = call(Path::new(&folder), &payload);
        drop(payload);
        write_reply(&mut stdout, reply, true)?;
        stdout.flush()?;
    }
}

pub fn registered_project_sources(
    root: &Path, layout: &RawValue, material: &str, preferred: &[String],
) -> io::Result<Vec<CatalogSource>> {
    let layout = serde_json::from_str(layout.get())?;
    let (sources, host_error) = files::with_root(root, || {
        project_catalog::registered_sources(&layout, material, preferred)
    });
    if let Some(error) = host_error {
        return Err(error);
    }
    sources.map_err(|_| io::Error::other("无法读取登记工程目录"))?
        .ok_or_else(|| io::Error::other("登记路径无效或越出工作区"))
}

/// Run a read-only projection while the validated fields still borrow the
/// working file. Do not re-enter storage inside the callback.
pub fn inspect_registered_project<T>(
    root: &Path,
    id: &str,
    layout: &RawValue,
    visit: impl FnOnce(indexmap::IndexMap<String, &RawValue>) -> T,
) -> io::Result<Result<T, &'static str>> {
    let layout = serde_json::from_str(layout.get())?;
    call_in(root, "read", || project_catalog::with_document(id, &layout, visit))
        .map_err(|error| io::Error::other(error.message))
}

fn opened<T>(result: Result<T, &'static str>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err("missing" | "document") => Ok(None),
        Err("pending") => Err(io::Error::other("工程的待恢复保存记录损坏，原文件已保留")),
        Err("source") => Err(io::Error::other("登记路径无效或越出工作区")),
        Err(_) => Err(io::Error::other("无法读取工程")),
    }
}

pub fn open_registered_project(
    root: &Path, id: &str, layout: &RawValue,
) -> io::Result<Option<Box<RawValue>>> {
    open_registered_fields(root, id, layout, &[])
}

/// Return the requested top-level fields in authored order. An empty
/// selection requests the full document for existing editing clients.
pub fn open_registered_fields(
    root: &Path, id: &str, layout: &RawValue, keys: &[&str],
) -> io::Result<Option<Box<RawValue>>> {
    let result = inspect_registered_project(root, id, layout, |mut fields| {
        if !keys.is_empty() {
            fields.retain(|key, _| keys.contains(&key.as_str()));
        }
        serde_json::value::to_raw_value(&fields)
    })?;
    Ok(opened(result)?.transpose()?)
}

/// Archive callers compact in place. Preserve the original buffer when the
/// source is local, and reserialize only when portable paths had to be mapped.
pub fn registered_snapshot_bytes(
    root: &Path, id: &str, layout: &RawValue,
) -> io::Result<Option<Vec<u8>>> {
    let layout = serde_json::from_str(layout.get())?;
    let result = call_in(root, "read", || project_catalog::snapshot_bytes(id, &layout))
        .map_err(|error| io::Error::other(error.message))?;
    opened(result)
}

pub fn publish_project(root: &Path, stage: &str, project: &[u8]) -> io::Result<()> {
    call_in(root, "publish", || {
        files::publish_new(stage.as_bytes(), project)
    }).map_err(|error| io::Error::other(error.message))?;
    Ok(())
}

// Keep the existing [value], [] and {error} wire forms without copying a
// full project snapshot just to surround it with two array delimiters.
fn write_reply(
    mut output: impl Write,
    result: Result<Option<Vec<u8>>, StorageError>,
    framed: bool,
) -> io::Result<()> {
    let (body, wrap) = match result {
        Ok(value) => (value.unwrap_or_default(), true),
        Err(error) => (serde_json::to_vec(&error)?, false),
    };
    if framed {
        let len = body.len().checked_add(if wrap { 2 } else { 0 })
            .and_then(|n| u32::try_from(n).ok())
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "reply too large"))?;
        output.write_all(&len.to_be_bytes())?;
    }
    if wrap {
        output.write_all(b"[")?;
    }
    output.write_all(&body)?;
    if wrap {
        output.write_all(b"]")?;
    }
    Ok(())
}

#[path = "job_memory.rs"]
mod job_memory;

fn execute(action: &str, args: &[u8]) -> Result<Option<Vec<u8>>, Failure> {
    fn flag(value: bool) -> Option<Vec<u8>> {
        Some(if value {
            b"true".to_vec()
        } else {
            b"false".to_vec()
        })
    }

    match action {
        "owned-job-memory" => {
            let owner: u32 = serde_json::from_slice(args).map_err(|_| Failure::Invalid)?;
            Ok(serde_json::to_vec(&job_memory::worker_rss(owner)).ok())
        }
        "load-settings" | "save-settings" | "load-layout" | "save-layout" => {
            desktop_profile::request(action, args).map(Some)
        }
        "manage-project" => crate::project_management::manage(args).map(Some),
        "catalog-sized" => project_catalog::list_sized().map(Some),
        "catalog" => project_catalog::list_projects(args).map(Some),
        "read" | "read-snapshot" | "revision" => project_catalog::open_project(args, action).map(Some),
        "travel-receipt" => Ok(history::travel(args, true)),
        "history" => {
            let (operation, request): (u32, &RawValue) =
                serde_json::from_slice(args).map_err(|_| Failure::Invalid)?;
            Ok(history::request(operation, request.get().as_bytes()))
        }
        "recover" => files::recover("").map(flag),
        "read-formal" => project_catalog::read_checkpoint(args).map(Some),
        "publish-formal" => project_catalog::save_checkpoint(args).map(Some),
        "job-publish" => job_records::submit_jobs(args).map(Some),
        "job-retry-publish" => job_records::retry_jobs(args).map(Some),
        "job-finish-output" => crate::paint_job_publish::finish(args).map(Some),
        "publish-assets" | "publish-font" | "publish-slot-assets" => Ok(project_assets::request(action, args)),
        "save" | "publish" | "replace" => {
            let (left, right): (String, String) =
                serde_json::from_slice(args).map_err(|_| Failure::Invalid)?;
            let (left, right) = (left.as_bytes(), right.as_bytes());
            match action {
                "save" => files::save(left, right, false).map(|_| true),
                "publish" => files::publish_new(left, right),
                _ => files::replace_document(left, right),
            }
            .map(flag)
        }
        "operation" => {
            let (revision, time, fields) =
                serde_json::from_slice(args).map_err(|_| Failure::Invalid)?;
            files::append_operation(revision, time, fields).map(|()| flag(true))
        }
        _ => Err(Failure::Invalid),
    }
}

#[cfg(test)]
mod frame_tests {
    use super::*;

    #[test]
    fn worker_eof_only_between_frames() {
        // An invalid request gets an error reply without touching the filesystem.
        let frame = b"\0\0\0\x01.\0\0\0\x01?";
        for end in 1..frame.len() {
            let mut output = Vec::new();
            let error = serve(&frame[..end], &mut output).unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::UnexpectedEof);
            assert!(output.is_empty());
        }
        let mut output = Vec::new();
        serve(&frame.repeat(2)[..], &mut output).unwrap();
        let error = serde_json::to_vec(&StorageError::invalid()).unwrap();
        let mut expected = (error.len() as u32).to_be_bytes().to_vec();
        expected.extend(error);
        assert_eq!(output, expected.repeat(2));
    }

    #[test]
    fn worker_lengths_include_brackets_and_count_utf8_bytes() {
        for (body, expected) in [(Some("\"工程\""), "[\"工程\"]"), (None, "[]")] {
            for framed in [false, true] {
                let mut output = Vec::new();
                let value = body.map(|s| s.as_bytes().to_vec());
                write_reply(&mut output, Ok(value), framed).unwrap();
                let bytes = if framed {
                    assert_eq!(output[..4], (expected.len() as u32).to_be_bytes());
                    &output[4..]
                } else {
                    &output[..]
                };
                assert_eq!(bytes, expected.as_bytes());
            }
        }
    }
}

#[cfg(test)]
mod registered_tests {
    use super::*;
    use serde_json::{json, value::to_raw_value};
    use std::{
        fs,
        time::{SystemTime, UNIX_EPOCH},
    };

    #[test]
    fn direct_reads_match_the_wire_document_and_recovery_errors() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("arachne-catalog-{}-{stamp}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let layout = to_raw_value(&json!({
            "windows": false, "cwd": "/here", "workspace": "/here",
            "roots": ["/old"], "files": {}
        }))
        .unwrap();
        let read = || open_registered_project(&root, "robot", &layout);
        let bytes = || registered_snapshot_bytes(&root, "robot", &layout);
        assert!(read().unwrap().is_none());
        assert!(open_registered_project(&root, "../robot", &layout).is_err());

        let dir = root.join("robot");
        fs::create_dir(&dir).unwrap();
        let file = dir.join("project.json");
        let content = r#"{"id":"robot","name":"巡检","source":{"bundle":"/old/data/x"},"extra":[1.230, 56e3],"revision":2,"workflowType":"pbr_paint"}"#;
        fs::write(&file, content).unwrap();
        let wire: Box<RawValue> = storage_reply(&root, "read", ("robot", &layout)).unwrap();
        let direct = read().unwrap().unwrap();
        assert_eq!(direct.get(), content.replace("/old/", "/here/"));
        assert_eq!(bytes().unwrap().unwrap(), direct.get().as_bytes());
        let selected = open_registered_fields(&root, "robot", &layout, &["revision", "source"])
            .unwrap().unwrap();
        assert_eq!(selected.get(), r#"{"source":{"bundle":"/here/data/x"},"revision":2}"#);
        assert_eq!(wire.get(), format!(r#"{{"document":{}}}"#, direct.get()));
        let head = storage_value(&root, "revision", ("robot", &layout)).unwrap();
        assert_eq!(head, json!({"revision":{"value":2,"paint":true}}));

        let draft = dir.join("project-draft.json");
        fs::write(&draft, content.replace("robot", "other")).unwrap();
        assert!(read().unwrap().is_none());
        fs::write(&draft, content.replace("/old/data/x", "/old/../bad")).unwrap();
        assert!(read().unwrap_err().to_string().contains("登记路径"));
        assert!(bytes().is_err());
        let local = format!("  {}\n", content.replace("巡检", "draft").replace("/old/", "/here/"));
        fs::write(&draft, &local).unwrap();
        assert_eq!(bytes().unwrap().unwrap(), local.as_bytes());
        assert!(read().unwrap().unwrap().get().contains("draft"));
        fs::write(dir.join(".save-pending.json"), "{").unwrap();
        assert!(read().unwrap_err().to_string().contains("待恢复"));
        assert!(bytes().is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), content);
        fs::remove_dir_all(root).unwrap();
    }
}
