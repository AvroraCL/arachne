//! Persist frozen job inputs, records, and interrupted states on the native filesystem.
use serde::{Deserialize, Serialize};
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum JobKind {
    PaintRender,
    PaintExport,
    PaintPreview,
    PaintDraft,
    PaintBackup,
    PaintTextureExport,
    PaintGlbExport,
}

#[cfg(target_arch = "wasm32")]
impl JobKind {
    pub(crate) fn output_key(&self) -> &'static str {
        match self {
            Self::PaintRender => "renderUrl",
            Self::PaintDraft | Self::PaintPreview => "colorUrl",
            Self::PaintBackup => "archiveUrl",
            Self::PaintExport | Self::PaintTextureExport => "packageUrl",
            Self::PaintGlbExport => "glbUrl",
        }
    }
}

pub(crate) fn job_file(id: &str) -> String {
    format!("{id}/job.json")
}

#[cfg(not(target_arch = "wasm32"))]
mod native {
    use super::{job_file, JobKind};
    use crate::transaction::{
        clear_stage, clone_snapshot, create_stage, path_exists, prepare_directory, replace,
        replace_staged_file, take_host_error, valid_project_id, write, Failure, HostReader,
    };
    use indexmap::IndexMap;
    use serde::{Deserialize, Deserializer, Serialize};
    use serde_json::{json, value::RawValue};
    use std::io::Read;

    type Fields<'a> = IndexMap<&'a str, &'a RawValue>;

    fn save_change(
        id: &str,
        record: &RawValue,
        patch: Fields<'_>,
        updated: &RawValue,
    ) -> Result<Vec<u8>, Failure> {
        let mut fields: Fields<'_> =
            serde_json::from_str(record.get()).map_err(|_| Failure::Invalid)?;
        fields.extend(patch);
        fields.insert("updated", updated);
        let bytes = serde_json::to_vec(&fields).map_err(|_| Failure::Invalid)?;
        replace_staged_file(&job_file(id), &bytes)?;
        Ok(bytes)
    }

    fn load_snapshot(input: &[u8]) -> Option<Vec<u8>> {
        #[derive(Deserialize)]
        struct Header {
            id: String,
            revision: f64,
        }
        let (project, revision): (&str, f64) = serde_json::from_slice(input).ok()?;
        let mut file = HostReader::open("snapshot.json").ok()??;
        let mut document = Vec::new();
        file.read_to_end(&mut document).ok()?;
        Some(match serde_json::from_slice::<Header>(&document) {
            Ok(header) if header.id == project && header.revision == revision => document,
            Ok(_) => b"null".to_vec(),
            Err(_) => b"false".to_vec(),
        })
    }

    fn publish_jobs(snapshot: &RawValue, jobs: &[QueuedJob<'_>]) -> Result<(), Failure> {
        prepare_directory("")?;
        let mut published = Vec::with_capacity(jobs.len());
        let mut frozen = None::<String>;
        for job in jobs {
            let result = (|| {
                if path_exists(job.id) {
                    return Err(Failure::Host);
                }
                let stage = create_stage()?;
                let snapshot_path = format!("{stage}/snapshot.json");
                let result = match &frozen {
                    Some(source) => clone_snapshot(source, &snapshot_path),
                    None => write(&snapshot_path, snapshot.get().as_bytes(), false),
                }
                .and_then(|()| {
                    write(
                        &format!("{stage}/job.json"),
                        job.record.get().as_bytes(),
                        false,
                    )
                })
                .and_then(|()| replace(&stage, job.id));
                if result.is_err() {
                    clear_stage(&stage, true);
                }
                result
            })();
            if let Err(error) = result {
                for directory in published {
                    clear_stage(directory, true);
                }
                return Err(error);
            }
            published.push(job.id);
            frozen.get_or_insert_with(|| format!("{}/snapshot.json", job.id));
        }
        Ok(())
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Submission<'a> {
        id: &'a str,
        #[serde(rename = "type")]
        kind: JobKind,
        created: &'a str,
        request_id: Option<&'a RawValue>,
        retry_of: Option<&'a str>,
        #[serde(default, borrow)]
        task: Option<Task<'a>>,
        #[serde(borrow)]
        fields: Fields<'a>,
    }

    #[derive(Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Task<'a> {
        #[serde(
            default,
            borrow,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        lab_id: Option<&'a RawValue>,
        #[serde(
            default,
            borrow,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        task_id: Option<&'a RawValue>,
        #[serde(
            default,
            borrow,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        attempt_id: Option<&'a RawValue>,
    }

    fn present<'de, D: Deserializer<'de>>(input: D) -> Result<Option<&'de RawValue>, D::Error> {
        <&RawValue>::deserialize(input).map(Some)
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct JobRecord<'a> {
        id: &'a str,
        project_id: &'a str,
        #[serde(rename = "type")]
        kind: JobKind,
        revision: u64,
        retry_of: Option<&'a str>,
        request_id: &'a RawValue,
        task: Option<Task<'a>>,
        status: &'static str,
        stage: &'static str,
        created: &'a str,
        updated: &'a str,
        #[serde(flatten)]
        fields: Fields<'a>,
    }

    struct QueuedJob<'a> {
        id: &'a str,
        record: Box<RawValue>,
    }

    fn submit_jobs(input: &[u8]) -> Result<Vec<u8>, Failure> {
        #[derive(Deserialize)]
        struct Snapshot {
            id: String,
            revision: u64,
        }
        let (snapshot, submissions, updated): (&RawValue, Vec<Submission<'_>>, &str) =
            serde_json::from_slice(input).map_err(|_| Failure::Invalid)?;
        let project: Snapshot =
            serde_json::from_str(snapshot.get()).map_err(|_| Failure::Invalid)?;
        let null = RawValue::NULL;
        let jobs: Vec<_> = submissions
            .into_iter()
            .map(|mut item| {
                if !valid_project_id(item.id) {
                    return Err(Failure::Invalid);
                }
                let request_id = item
                    .fields
                    .shift_remove("requestId")
                    .or(item.request_id)
                    .unwrap_or(null);
                let record = serde_json::value::to_raw_value(&JobRecord {
                    id: item.id,
                    project_id: &project.id,
                    kind: item.kind,
                    revision: project.revision,
                    request_id,
                    retry_of: item.retry_of,
                    task: item.task,
                    status: "queued",
                    stage: "等待执行",
                    created: item.created,
                    updated,
                    fields: item.fields,
                })
                .map_err(|_| Failure::Invalid)?;
                Ok(QueuedJob {
                    id: item.id,
                    record,
                })
            })
            .collect::<Result<_, Failure>>()?;
        let records: Vec<_> = jobs.iter().map(|job| job.record.as_ref()).collect();
        let reply = serde_json::to_vec(&records).map_err(|_| Failure::Invalid)?;
        publish_jobs(snapshot, &jobs)?;
        Ok(reply)
    }

    fn change_record(input: &[u8]) -> Option<Vec<u8>> {
        let (id, record, patch, updated): (&str, &RawValue, Fields<'_>, &RawValue) =
            serde_json::from_slice(input).ok()?;
        if !valid_project_id(id) {
            return None;
        }
        save_change(id, record, patch, updated).ok()
    }

    fn interrupt_records(input: &[u8]) -> Option<Vec<u8>> {
        let (records, timestamp): (Vec<(&str, &RawValue)>, &RawValue) =
            serde_json::from_slice(input).ok()?;
        if records.iter().any(|(id, _)| !valid_project_id(id)) {
            return None;
        }
        let patch: Fields<'_> = serde_json::from_str(
            r#"{"status":"interrupted","stage":"服务重启，任务已中断；未自动重跑"}"#,
        )
        .ok()?;
        let mut saved = 0;
        let mut failures = Vec::new();
        for (id, record) in records {
            let result = save_change(id, record, patch.clone(), timestamp);
            match (result, take_host_error()) {
                (Ok(_), None) => saved += 1,
                (_, error) => {
                    let code = error.as_deref().unwrap_or("写入失败");
                    failures.push((id, format!("无法写入中断状态（{code}）")));
                }
            }
        }
        serde_json::to_vec(&json!({"saved": saved, "failures": failures})).ok()
    }

    pub(crate) fn request(action: &str, args: &[u8]) -> Result<Option<Vec<u8>>, Failure> {
        Ok(match action {
            "job-publish" => return submit_jobs(args).map(Some),
            "job-change" => change_record(args),
            "job-snapshot" => load_snapshot(args),
            "job-interrupt" => interrupt_records(args),
            _ => return Err(Failure::Invalid),
        })
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) use native::request;
