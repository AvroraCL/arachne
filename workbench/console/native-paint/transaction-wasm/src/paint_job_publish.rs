//! Publish the output of a frozen paint export in the service's commit step.

use crate::transaction::{open_working_project, recover, replace, valid_project_id, Failure};
use serde::{de::IgnoredAny, Deserialize};
use serde_json::{json, Value};
use std::io::BufReader;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    project_id: String,
    job_id: String,
    revision: u64,
    output: Output,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Output {
    Backup {
        portable: bool,
    },
    Textures {
        portable: bool,
    },
    Glb {
        sha256: String,
    },
    Delivery {
        staging: String,
        sha256: String,
        render: Value,
    },
}

fn current_revision(project_id: &str) -> Result<f64, Failure> {
    #[derive(Deserialize)]
    struct Header {
        id: String,
        revision: f64,
        #[serde(rename = "name")]
        _name: String,
        #[serde(rename = "source")]
        _source: std::collections::BTreeMap<String, IgnoredAny>,
    }

    recover("")?;
    let file = open_working_project("")?.ok_or(Failure::Invalid)?;
    let header: Header =
        serde_json::from_reader(BufReader::new(file)).map_err(|_| Failure::Invalid)?;
    if header.id != project_id {
        return Err(Failure::Invalid);
    }
    Ok(header.revision)
}

pub(crate) fn finish(args: &[u8]) -> Result<Vec<u8>, Failure> {
    let Request {
        project_id,
        job_id,
        revision,
        output,
    } = serde_json::from_slice(args).map_err(|_| Failure::Invalid)?;
    if !valid_project_id(&project_id) || !valid_project_id(&job_id) {
        return Err(Failure::Invalid);
    }
    let url = |name: &str| format!("/api/projects/{project_id}/jobs/{job_id}/files/{name}");
    let job = format!("jobs/{job_id}");
    // Editable backups deliberately preserve the requested revision even when
    // an edit is saved while the independent file lane builds the archive.
    if !matches!(output, Output::Backup { .. }) && current_revision(&project_id)? != revision as f64
    {
        return serde_json::to_vec(&json!({"error":"工程已变化，请预览并确认当前修订"}))
            .map_err(|_| Failure::Invalid);
    }

    let patch = match output {
        Output::Backup { portable } => {
            json!({"portable":portable,"archiveUrl":url("backup/project.zip")})
        }
        Output::Textures { portable } => {
            json!({"portable":portable,"packageUrl":url("textures/project.zip")})
        }
        Output::Glb { sha256 } => {
            replace(&format!("{job}/model.glb.tmp"), &format!("{job}/model.glb"))?;
            json!({"glbUrl":url("model.glb"),"glbSha256":sha256})
        }
        Output::Delivery {
            staging,
            sha256,
            render,
        } => {
            if !staging.strip_prefix("delivery-").is_some_and(|suffix| {
                suffix.len() == 6 && suffix.bytes().all(|byte| byte.is_ascii_alphanumeric())
            }) {
                return Err(Failure::Invalid);
            }
            replace(&format!("{job}/{staging}"), &format!("{job}/delivery"))?;
            let exr = render["exrSha256"].as_str().filter(|sha| !sha.is_empty());
            let mut patch = json!({
                "packageUrl":url("delivery/project.zip"),"glbUrl":url("delivery/model.glb"),"glbSha256":sha256,
                "render":render,"renderUrl":url("delivery/frame/render.png"),"materialUrl":url("delivery/materials.json"),
                "validationUrl":url("delivery/project-report.json"),
            });
            if let Some(sha) = exr {
                patch["outputUrl"] = json!(url("delivery/frame/render.exr"));
                patch["outputSha256"] = json!(sha);
            }
            patch
        }
    };
    serde_json::to_vec(&patch).map_err(|_| Failure::Invalid)
}
