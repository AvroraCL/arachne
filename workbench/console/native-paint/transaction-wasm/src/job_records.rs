//! Persist frozen job inputs, records, and interrupted states on the native filesystem.
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

pub(crate) type Fields<'a> = IndexMap<&'a str, &'a RawValue>;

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

#[cfg(target_arch = "wasm32")]
pub(crate) fn job_file(id: &str) -> String {
    format!("{id}/job.json")
}

#[cfg(not(target_arch = "wasm32"))]
mod native {
    use super::{Fields, JobKind};
    use crate::transaction::{
        clear_stage, clone_snapshot, create_stage, path_exists, prepare_directory, replace,
        valid_project_id, write, Failure, HostReader,
    };
    use serde::{Deserialize, Deserializer, Serialize};
    use serde_json::value::RawValue;
    use std::io::Read;

    fn publish_jobs(snapshot: &[u8], jobs: &[QueuedJob<'_>]) -> Result<(), Failure> {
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
                    None => write(&snapshot_path, snapshot, false),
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

    pub(crate) fn submit_jobs(input: &[u8]) -> Result<Vec<u8>, Failure> {
        #[derive(Deserialize)]
        struct Snapshot {
            id: String,
            revision: u64,
        }
        let (snapshot, submissions, updated): (&RawValue, Vec<Submission<'_>>, &str) =
            serde_json::from_slice(input).map_err(|_| Failure::Invalid)?;
        let project: Snapshot =
            serde_json::from_str(snapshot.get()).map_err(|_| Failure::Invalid)?;
        build_jobs(
            &project.id,
            project.revision,
            snapshot.get().as_bytes(),
            submissions,
            updated,
        )
    }

    pub(crate) fn retry_jobs(input: &[u8]) -> Result<Vec<u8>, Failure> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Header<'a> {
            id: String,
            revision: f64,
            #[serde(borrow)]
            workflow_type: Option<&'a RawValue>,
        }
        let (project, previous, revision, max_bytes, submissions, updated): (
            &str,
            &str,
            u64,
            u64,
            Vec<Submission<'_>>,
            &str,
        ) = serde_json::from_slice(input).map_err(|_| Failure::Invalid)?;
        if !valid_project_id(project) || !valid_project_id(previous) {
            return Err(Failure::Invalid);
        }
        let Some(file) = HostReader::open(&format!("{previous}/snapshot.json"))? else {
            return Ok(b"{\"snapshotError\":\"missing\"}".to_vec());
        };
        let mut snapshot = Vec::new();
        file.take(max_bytes.saturating_add(1))
            .read_to_end(&mut snapshot)
            .map_err(|_| Failure::Host)?;
        if snapshot.len() as u64 > max_bytes {
            return Ok(b"{\"snapshotError\":\"invalid\"}".to_vec());
        }
        let Ok(header) = serde_json::from_slice::<Header>(&snapshot) else {
            return Ok(b"{\"snapshotError\":\"invalid\"}".to_vec());
        };
        if header.id != project || header.revision != revision as f64 {
            return Ok(b"{\"snapshotError\":\"revision\"}".to_vec());
        }
        if header
            .workflow_type
            .and_then(|raw| serde_json::from_str::<String>(raw.get()).ok())
            .as_deref()
            != Some("pbr_paint")
        {
            return Ok(b"{\"snapshotError\":\"workflow\"}".to_vec());
        }
        build_jobs(project, revision, &snapshot, submissions, updated)
    }

    fn build_jobs(
        project: &str,
        revision: u64,
        snapshot: &[u8],
        submissions: Vec<Submission<'_>>,
        updated: &str,
    ) -> Result<Vec<u8>, Failure> {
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
                    project_id: project,
                    kind: item.kind,
                    revision,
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
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) use native::{retry_jobs, submit_jobs};
