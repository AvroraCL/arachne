//! Offline calls are made while the CLI owns the workbench store lock.
use super::{offline_layout, timestamp, workspace, Error};
use arachne_project_transaction::{history_limit, storage_value};
use serde_json::{json, Value};
use std::path::Path;

pub(super) fn conflict(actual: u64) -> Error {
    let mut error = Error::new("conflict", "工程已被修改，请读取最新版本再操作");
    error.details = Some(json!({"currentRevision":actual}));
    error
}

pub(super) fn call(root: &Path, action: &str, args: impl serde::Serialize) -> Result<Value, Error> {
    checked(storage_value(root, action, args).map_err(Error::io)?)
}

fn checked(result: Value) -> Result<Value, Error> {
    if let Some(actual) = result["conflict"].as_u64() {
        return Err(conflict(actual));
    }
    if let Some(reason) = ["error", "readError", "saveError"]
        .iter()
        .find_map(|key| result[key].as_str())
    {
        return Err(match reason {
            "name" => Error::new("usage", "请输入 1 至 100 个字符的工程名"),
            "trash" => Error::new("storage", "无法移入系统回收站，请检查权限和可用空间"),
            "missing" => Error::new("not_found", "找不到该工程"),
            "document" | "id" => Error::new("invalid_project", "工程文件损坏，无法打开"),
            "workflow" => Error::new("invalid_project", "只能保存涂装工程的工作副本"),
            "source" => Error::new("invalid_project", "登记路径无效或越出工作区"),
            "pending" => Error::new("storage", "工程的待恢复保存记录损坏，原文件已保留"),
            "write" => Error::new("storage", "无法写入或恢复工程保存记录"),
            _ => Error::new("history", reason),
        });
    }
    Ok(result)
}

pub(super) fn revision(data: &Path, id: &str) -> Result<u64, Error> {
    let layout = offline_layout(&workspace()?)?;
    let head = call(&data.join("projects"), "revision", json!([id, layout]))?;
    arachne_project_transaction::parse_project_revision(&head["revision"]["value"].to_string())
        .ok_or_else(|| Error::new("invalid_project", "工程修订无效"))
}

pub(super) fn commit_draft(
    data: &Path,
    id: &str,
    revision: u64,
    document: &serde_json::value::RawValue,
    summary: impl serde::Serialize,
) -> Result<u64, Error> {
    let layout = offline_layout(&workspace()?)?;
    let limit = history_limit(data).map_err(Error::io)?;
    let options = json!({"layout": layout, "draft": true, "limit": limit});
    let saved = checked(arachne_project_transaction::commit_revision(
        &data.join("projects").join(id),
        &options,
        revision,
        document,
        &timestamp()?,
        &json!({"summary":summary}),
    ).map_err(Error::io)?)?;
    saved["revision"]
        .as_u64()
        .ok_or_else(|| Error::new("storage", "缺少保存后的修订号"))
}

pub(super) fn list(data: &Path, id: &str) -> Result<Value, Error> {
    let projects = data.join("projects");
    let folder = projects.join(id);
    let revision = revision(data, id)?;
    let limit = history_limit(data).map_err(Error::io)?;
    let mut result = call(&folder, "history", json!([1, limit]))?;
    if result.is_null() {
        // Only legacy histories need the full current document to infer labels.
        let layout = offline_layout(&workspace()?)?;
        let mut current = call(&projects, "read", json!([id, layout]))?;
        result = call(
            &folder,
            "history",
            json!([1, [current["document"].take(), null]]),
        )?;
    }
    if !result["undo"].is_array() || !result["redo"].is_array() {
        return Err(Error::new("history", "工程历史记录无法读取"));
    }
    result["revision"] = json!(revision);
    Ok(result)
}

pub(super) fn checkpoint(data: &Path, id: &str, revision: u64) -> Result<Value, Error> {
    let layout = offline_layout(&workspace()?)?;
    let mut result = call(
        &data.join("projects").join(id),
        "publish-formal",
        json!([id, revision, timestamp()?, layout]),
    )?;
    let saved = result
        .as_object_mut()
        .ok_or_else(|| Error::new("storage", "无效的保存结果"))?;
    if saved.get("cleanupWarning").is_some_and(Value::is_null) {
        saved.remove("cleanupWarning");
    }
    Ok(result)
}

pub(super) fn travel(
    data: &Path,
    id: &str,
    expected: Option<u64>,
    direction: &str,
    steps: u64,
) -> Result<Value, Error> {
    let layout = offline_layout(&workspace()?)?;
    let limit = history_limit(data).map_err(Error::io)?;
    let result = call(
        &data.join("projects").join(id),
        "travel-receipt",
        json!([{"layout":layout,"limit":limit},id,expected,direction,steps,timestamp()?]),
    )?;
    if !result["revision"].is_u64() {
        return Err(Error::new("history", "工程历史记录无法读取"));
    }
    Ok(result)
}

pub(super) fn print(value: &Value) {
    println!(
        "工程 r{} · 可撤销 {} 步 · 可重做 {} 步",
        value["revision"], value["undoCount"], value["redoCount"]
    );
    for (field, action) in [("undo", "撤销"), ("redo", "重做")] {
        for row in value[field].as_array().into_iter().flatten() {
            println!(
                "  {} {} 步  {}  {}",
                action,
                row["steps"],
                row["label"].as_str().unwrap_or_default(),
                row["detail"].as_str().unwrap_or_default()
            );
        }
    }
}
