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

fn call_in(
    root: &Path,
    action: &str,
    operation: impl FnOnce() -> Result<Option<Vec<u8>>, Failure>,
) -> Result<Option<Vec<u8>>, StorageError> {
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
pub fn storage_value(root: &Path, action: &str, args: serde_json::Value) -> io::Result<serde_json::Value> {
    let input = serde_json::to_vec(&args)?;
    let bytes = call_in(root, action, || execute(action, &input))
        .map_err(|error| io::Error::other(error.message))?
        .ok_or_else(|| io::Error::other("工程存储返回了无效结果"))?;
    Ok(serde_json::from_slice(&bytes)?)
}

pub fn workspace_layout(workspace: &Path) -> Result<serde_json::Value, Box<dyn std::error::Error>> {
    Ok(serde_json::to_value(crate::workspace_paths::Layout::for_workspace(workspace)?)?)
}

pub fn run(root: &Path) -> io::Result<()> {
    let mut request = Vec::new();
    io::stdin().lock().read_to_end(&mut request)?;
    write_reply(call(root, &request))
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

pub fn open_registered_project(
    root: &Path, id: &str, layout: &RawValue,
) -> io::Result<Option<Box<RawValue>>> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    enum Opened {
        Document(Box<RawValue>),
        Error(String),
    }
    let request = serde_json::to_vec(&(id, layout))?;
    let Some(reply) = call_in(root, "read", || execute("read", &request))
        .map_err(|error| io::Error::other(error.message))? else {
        return Err(io::Error::other("无法读取工程"));
    };
    match serde_json::from_slice(&reply)? {
        Opened::Document(document) => Ok(Some(document)),
        Opened::Error(reason) => match reason.as_str() {
            "missing" | "document" => Ok(None),
            "pending" => Err(io::Error::other("工程的待恢复保存记录损坏，原文件已保留")),
            "source" => Err(io::Error::other("登记路径无效或越出工作区")),
            _ => Err(io::Error::other("无法读取工程")),
        },
    }
}

pub fn publish_project(root: &Path, stage: &str, project: &[u8]) -> io::Result<()> {
    call_in(root, "publish", || {
        files::publish_new(stage.as_bytes(), project).map(|_| None)
    }).map_err(|error| io::Error::other(error.message))?;
    Ok(())
}

fn write_reply(result: Result<Option<Vec<u8>>, StorageError>) -> io::Result<()> {
    let mut output = io::stdout().lock();
    match result {
        Ok(Some(value)) => {
            output.write_all(b"[")?;
            output.write_all(&value)?;
            output.write_all(b"]")
        }
        Ok(None) => output.write_all(b"[]"),
        Err(error) => serde_json::to_writer(output, &error).map_err(Into::into),
    }
}

fn execute(action: &str, args: &[u8]) -> Result<Option<Vec<u8>>, Failure> {
    fn flag(value: bool) -> Option<Vec<u8>> {
        Some(if value {
            b"true".to_vec()
        } else {
            b"false".to_vec()
        })
    }

    match action {
        "load-settings" | "save-settings" | "load-layout" | "save-layout" => {
            desktop_profile::request(action, args).map(Some)
        }
        "catalog" => project_catalog::list_projects(args).map(Some),
        "read" | "read-snapshot" | "revision" => project_catalog::open_project(args, action).map(Some),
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
                "save" => files::save(left, right, false),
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
