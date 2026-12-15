//! Build job records and match repeated requests to their frozen settings.
use super::render_options::{path_trace, recorded_legacy_render, Catalog, LEGACY_RENDER_RETRY};
use super::texture_presets;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Request {
    Single {
        #[serde(rename = "type")]
        job_type: String,
        revision: f64,
        retry_of: Value,
        previous: Value,
        prior: Value,
        options: Value,
    },
    Batch {
        revision: f64,
        request_id: Value,
        bookmark_ids: Value,
        settings: Value,
        bookmarks: Vec<Value>,
        existing: Vec<Value>,
    },
}

fn non_null(value: &Value) -> Option<&Value> {
    (!value.is_null()).then_some(value)
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::String(value) => !value.is_empty(),
        Value::Number(number) => number.as_f64() != Some(0.0),
        _ => true,
    }
}

fn legacy_job(job: &Value) -> bool {
    matches!(job["type"].as_str(), Some("paint-render" | "paint-export"))
        && recorded_legacy_render(job["legacyRender"] == true, &job["paintSettings"])
}

impl Request {
    pub(super) fn plan(self, catalog: &Catalog) -> Result<Value> {
        let empty = json!({});
        match self {
            Self::Single {
                job_type,
                revision,
                retry_of,
                previous,
                prior,
                options,
            } => {
                if legacy_job(&previous) || legacy_job(&prior) {
                    return Err(LEGACY_RENDER_RETRY.into());
                }
                let settings = matches!(job_type.as_str(), "paint-render" | "paint-export")
                    .then(|| {
                        let raw = non_null(&previous["paintSettings"])
                            .or_else(|| non_null(&options["settings"]))
                            .unwrap_or(&empty);
                        path_trace(raw, catalog)
                    })
                    .transpose()?;
                let texture = matches!(job_type.as_str(), "paint-export" | "paint-texture-export")
                    .then(|| {
                        let source = if previous.is_null() {
                            &options
                        } else {
                            &previous
                        };
                        texture_presets::select(source.get("texturePreset"))
                    })
                    .transpose()?;
                let size = if job_type == "paint-glb-export" {
                    let source = if previous.is_null() { &options } else { &previous };
                    match source.get("textureSize").map(Value::as_u64) {
                        None => Some(4096),
                        Some(Some(n @ (512 | 1024 | 2048 | 4096 | 8192))) => Some(n),
                        _ => return Err("GLB 贴图尺寸须为 512、1024、2048、4096 或 8192".into()),
                    }
                } else { None };
                let export = texture.is_some() || job_type == "paint-glb-export";
                let preview =
                    non_null(&previous["paintPreviewId"]).unwrap_or(&options["previewId"]);
                if export
                    && (!truthy(preview)
                        || !previous.is_null() && !truthy(&previous["paintConfirmedAt"]))
                {
                    return Err("缺少已确认的 4K 预览".into());
                }
                if !export
                    && !matches!(
                        job_type.as_str(),
                        "paint-preview" | "paint-draft" | "paint-backup" | "paint-render"
                    )
                {
                    return Err("不支持的任务".into());
                }
                if !prior.is_null() {
                    if let Some(settings) = &settings {
                        if path_trace(non_null(&prior["paintSettings"]).unwrap_or(&empty), catalog)?
                            != *settings
                        {
                            return Err("请求编号已用于其他渲染设置".into());
                        }
                    }
                    if size.is_some_and(|n| n != prior["textureSize"].as_u64().unwrap_or(4096)) {
                        return Err("请求编号已用于其他 GLB 贴图尺寸".into());
                    }
                    if export && prior["paintPreviewId"] != *preview {
                        return Err("请求编号已用于其他 4K 预览".into());
                    }
                    if let Some(texture) = texture {
                        if texture_presets::select(prior.get("texturePreset"))? != texture {
                            return Err("请求编号已用于其他贴图输出预设".into());
                        }
                    }
                    let prior_retry = &prior["retryOf"];
                    let prior_retry = if truthy(prior_retry) {
                        prior_retry
                    } else {
                        &Value::Null
                    };
                    if prior["revision"].as_f64() != Some(revision)
                        || prior["type"] != job_type
                        || prior_retry != &retry_of
                    {
                        return Err("请求编号已用于其他任务".into());
                    }
                    return Ok(json!({"reuse": true}));
                }
                let mut fields = json!({});
                if let Some(n) = size {
                    fields["textureSize"] = json!(n);
                }
                if export {
                    fields["paintPreviewId"] = preview.clone();
                    if let Some(confirmed) = non_null(&previous["paintConfirmedAt"]) {
                        fields["paintConfirmedAt"] = confirmed.clone();
                    }
                }
                if let Some(settings) = settings {
                    fields["paintSettings"] = settings;
                }
                if let Some(texture) = texture {
                    fields["texturePreset"] = json!(texture);
                }
                if truthy(&previous["renderBookmark"]) {
                    fields["renderBookmark"] = previous["renderBookmark"].clone();
                }
                Ok(json!({"fields": fields}))
            }
            Self::Batch {
                revision,
                request_id,
                bookmark_ids,
                settings,
                bookmarks,
                existing,
            } => {
                const INVALID: &str = "请选择有效且不重复的相机书签";
                let request_id = request_id
                    .as_str()
                    .filter(|id| {
                        (1..=100).contains(&id.len())
                            && id
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
                    })
                    .ok_or(INVALID)?;
                let ids: Vec<&str> =
                    Deserialize::deserialize(&bookmark_ids).map_err(|_| INVALID)?;
                if ids.is_empty()
                    || ids.len() > super::render_bookmarks::LIMIT
                    || ids.iter().collect::<HashSet<_>>().len() != ids.len()
                {
                    return Err(INVALID.into());
                }
                let mut base = path_trace(non_null(&settings).unwrap_or(&empty), catalog)?;
                if !base["camera"].is_null() {
                    return Err("批量出图使用相机书签".into());
                }
                let mut planned = Vec::with_capacity(ids.len());
                for id in ids {
                    let bookmark = bookmarks
                        .iter()
                        .rev()
                        .find(|bookmark| bookmark["id"] == id)
                        .ok_or("找不到所选相机书签")?;
                    base["camera"] = bookmark["camera"].clone();
                    let settings = path_trace(&base, catalog)?;
                    let key = format!("{request_id}:{id}");
                    let item = if let Some(prior) =
                        existing.iter().rev().find(|job| job["requestId"] == key)
                    {
                        if legacy_job(prior) {
                            return Err(LEGACY_RENDER_RETRY.into());
                        }
                        if prior["type"] != "paint-render"
                            || prior["revision"].as_f64() != Some(revision)
                            || prior["renderBookmark"]["id"] != id
                            || path_trace(prior.get("paintSettings").unwrap_or(&empty), catalog)?
                                != settings
                        {
                            return Err("请求编号已用于其他出图设置".into());
                        }
                        json!({"reuse": prior["id"]})
                    } else {
                        json!({"fields":{
                            "requestId": key, "paintSettings": settings,
                            "renderBookmark": {"id": id, "name": bookmark["name"]}
                        }})
                    };
                    planned.push(item);
                }
                Ok(json!(planned))
            }
        }
    }
}
