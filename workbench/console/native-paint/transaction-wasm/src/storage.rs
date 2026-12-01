//! Dispatch native storage calls. The caller keeps the project mutation and
//! its revision check on the same service thread.

use crate::{history, project_catalog, transaction as files};
use files::Failure;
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
    let args = args.get().as_bytes();
    let (result, error) = files::with_root(root, || execute(action, args));
    if matches!(result, Err(Failure::Invalid)) {
        let (code, message) = match action {
            "recover" | "save" => (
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

pub fn run(root: &Path) -> io::Result<()> {
    let mut request = Vec::new();
    io::stdin().lock().read_to_end(&mut request)?;
    let mut output = io::stdout().lock();
    match call(root, &request) {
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
        "catalog" => project_catalog::list_projects(args).map(Some),
        "read" => project_catalog::open_project(args).map(Some),
        "history" => {
            let (operation, request): (u32, &RawValue) =
                serde_json::from_slice(args).map_err(|_| Failure::Invalid)?;
            Ok(history::request(operation, request.get().as_bytes()))
        }
        "recover" => files::recover("").map(flag),
        "save" | "publish" | "replace" => {
            let (left, right): (String, String) =
                serde_json::from_slice(args).map_err(|_| Failure::Invalid)?;
            let (left, right) = (left.as_bytes(), right.as_bytes());
            match action {
                "save" => files::save(left, right),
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
