//! Check frozen project inputs and baked outputs without buffering whole files.

use crate::file_hash::{copy_verified_file, digest_hex, update_sha256};
use crate::{baked_material_files, equal_json_values, png_size_matches};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Check {
    pub(crate) file: PathBuf,
    pub(crate) sha256: String,
    pub(crate) png_size: Option<[u32; 2]>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Reason {
    Changed,
    Missing,
    Unreadable,
}

impl From<io::Error> for Reason {
    fn from(error: io::Error) -> Self {
        if error.kind() == io::ErrorKind::NotFound {
            Self::Missing
        } else {
            Self::Unreadable
        }
    }
}

#[derive(Serialize)]
pub(crate) struct Failure {
    pub(crate) index: usize,
    pub(crate) reason: Reason,
}

pub(crate) fn verify_reader(
    mut file: impl Read,
    check: &Check,
    buffer: &mut [u8],
) -> Result<(), Reason> {
    let mut digest = Sha256::new();
    if let Some([width, height]) = check.png_size {
        let mut header = [0; 24];
        if let Err(error) = file.read_exact(&mut header) {
            return Err(if error.kind() == io::ErrorKind::UnexpectedEof {
                Reason::Changed
            } else {
                error.into()
            });
        }
        if !png_size_matches(&header, [width, height]) {
            return Err(Reason::Changed);
        }
        digest.update(header);
    }
    update_sha256(file, &mut digest, buffer)?;
    if digest_hex(digest.finalize()) != check.sha256 {
        return Err(Reason::Changed);
    }
    Ok(())
}

fn first_failure(checks: &[Check]) -> Option<Failure> {
    let mut buffer = vec![0; 512 * 1024];
    checks.iter().enumerate().find_map(|(index, check)| {
        check_file(check, &mut buffer)
            .err()
            .map(|reason| Failure { index, reason })
    })
}

pub fn verify(
    input: impl Read,
    output: impl Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let checks: Vec<Check> = serde_json::from_reader(input)?;
    serde_json::to_writer(output, &first_failure(&checks))?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BakeExpectation {
    pub(crate) revision: u64,
    pub(crate) draft: bool,
    asset_fingerprints: Vec<String>,
    material_fingerprint: Option<String>,
    binding_fingerprint: String,
    bake_fingerprint: Option<String>,
    allow_legacy_files: bool,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum BakeRequest {
    Produced {
        folder: PathBuf,
        #[serde(flatten)]
        expected: BakeExpectation,
    },
    Verify {
        folder: PathBuf,
        #[serde(default)]
        report: Value,
        #[serde(flatten)]
        expected: BakeExpectation,
    },
    Graph {
        folder: PathBuf,
        report: Value,
    },
    ReuseSets {
        jobs_root: PathBuf,
        job_ids: Vec<String>,
        staging: PathBuf,
        sets: Vec<ReuseSet>,
    },
    Reuse {
        jobs_root: PathBuf,
        job_ids: Vec<String>,
        texture_set: Option<String>,
        graph: bool,
        publication: Option<BakePublication>,
        #[serde(flatten)]
        expected: BakeExpectation,
    },
}

#[derive(Deserialize)]
struct ReuseSet {
    name: String,
    graph: bool,
    #[serde(flatten)]
    expected: BakeExpectation,
}

#[derive(Deserialize)]
pub(crate) struct BakePublication {
    staging: PathBuf,
    destination: PathBuf,
}

#[derive(Serialize)]
pub(crate) struct BakeFailure {
    pub(crate) message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'static str>,
}

impl BakeFailure {
    fn changed(message: &str) -> Self {
        Self { message: message.into(), code: None }
    }

    fn revision(draft: bool) -> Self {
        Self::changed(if draft {
            "1K 烘焙预览已失效，请重新生成当前工程修订的预览"
        } else {
            "请先生成当前修订的有效预览"
        })
    }

    fn file(name: &str, reason: Reason) -> Self {
        match reason {
            Reason::Changed => Self::changed("预览贴图尺寸或指纹变化"),
            Reason::Missing => Self {
                message: format!("缺少核验文件：{name}"),
                code: Some("ENOENT"),
            },
            Reason::Unreadable => Self {
                message: format!("无法读取核验文件：{name}"),
                code: None,
            },
        }
    }
}

pub(crate) fn check_file(check: &Check, buffer: &mut [u8]) -> Result<(), Reason> {
    File::open(&check.file)
        .map_err(Reason::from)
        .and_then(|file| verify_reader(file, check, buffer))
}

fn baked_files<'a>(
    report: &'a Value,
    expected: &BakeExpectation,
    revision: u64,
) -> Result<&'a serde_json::Map<String, Value>, BakeFailure> {
    let size = if expected.draft { 1024 } else { 4096 };
    let mismatch = || BakeFailure::revision(expected.draft);
    let files = report["files"].as_object().ok_or_else(mismatch)?;
    let full_count = baked_material_files().len();
    let allowed_count = files.len() == full_count || expected.allow_legacy_files && files.len() == 3;
    let draft_matches = match &report["draft"] {
        Value::Null => !expected.draft,
        Value::Bool(draft) => *draft == expected.draft,
        _ => false,
    };
    if report["revision"].as_f64() != Some(revision as f64)
        || !draft_matches
        || !equal_json_values(&report["resolution"], &json!([size, size]))
        || report["uv_unchanged"] != true
        || report["protectedTexelsWritten"].as_f64() != Some(0.0)
        || report["conflictTexelsWritten"].as_f64() != Some(0.0)
        || !allowed_count
        || !baked_material_files().take(files.len()).all(|(_, name)| files.contains_key(name))
        || report["assetFingerprints"] != json!(expected.asset_fingerprints)
        || report.get("materialFingerprint").map(Value::as_str)
            != expected.material_fingerprint.as_deref().map(Some)
        || report["bindingFingerprint"] != expected.binding_fingerprint
    {
        return Err(mismatch());
    }
    if let Some(fingerprint) = report.get("bakeFingerprint") {
        if fingerprint.as_str().is_none() || fingerprint.as_str() != expected.bake_fingerprint.as_deref() {
            return Err(BakeFailure::changed("贴图输入或烘焙版本已变化"));
        }
    }
    Ok(files)
}

fn read_bake_report(folder: &Path) -> Result<Value, BakeFailure> {
    let on_disk = File::open(folder.join("report.json"))
        .map_err(|error| BakeFailure::file("report.json", error.into()))?;
    serde_json::from_reader(io::BufReader::new(on_disk))
        .map_err(|_| BakeFailure::changed("预览校验报告变化"))
}

fn check_baked_channels(
    folder: &Path,
    files: &serde_json::Map<String, Value>,
    draft: bool,
    buffer: &mut [u8],
) -> Result<(), BakeFailure> {
    let size = if draft { 1024 } else { 4096 };
    for (name, digest) in files {
        let sha256 = digest.as_str().ok_or_else(|| BakeFailure::revision(draft))?;
        let check = Check {
            file: folder.join(name),
            sha256: sha256.into(),
            png_size: Some([size, size]),
        };
        check_file(&check, buffer).map_err(|reason| BakeFailure::file(name, reason))?;
    }
    Ok(())
}

fn check_bake_report<'a>(
    folder: &Path,
    report: &'a Value,
    expected: &BakeExpectation,
    revision: u64,
) -> Result<&'a serde_json::Map<String, Value>, BakeFailure> {
    let files = baked_files(report, expected, revision)?;
    if !equal_json_values(report, &read_bake_report(folder)?) {
        return Err(BakeFailure::changed("预览校验报告变化"));
    }
    Ok(files)
}

pub(crate) fn check_bake(
    folder: &Path,
    report: &Value,
    expected: &BakeExpectation,
    revision: u64,
    buffer: &mut [u8],
) -> Result<(), BakeFailure> {
    let files = check_bake_report(folder, report, expected, revision)?;
    check_baked_channels(folder, files, expected.draft, buffer)
}

pub(crate) fn check_graph(folder: &Path, report: &Value, buffer: &mut [u8]) -> Result<Value, BakeFailure> {
    let mut sources = serde_json::Map::new();
    for (channel, name) in baked_material_files() {
        if report["files"][name].as_str().is_none_or(str::is_empty) {
            continue;
        }
        let file = format!("node-paint-{channel}.png");
        let changed = || BakeFailure::changed("节点涂装输入指纹变化");
        let sha256 = report["graphSourceFiles"][&file].as_str().filter(|hash| !hash.is_empty())
            .ok_or_else(changed)?;
        let check = Check { file: folder.join(&file), sha256: sha256.into(), png_size: None };
        check_file(&check, buffer).map_err(|reason| match reason {
            Reason::Changed => changed(),
            _ => BakeFailure::file(&file, reason),
        })?;
        sources.insert(channel.into(), json!({"file":file,"sha256":sha256}));
    }
    Ok(Value::Object(sources))
}

fn copy_bake_image(source: &Path, target: &Path) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let src = CString::new(source.as_os_str().as_bytes())?;
        let dst = CString::new(target.as_os_str().as_bytes())?;
        // The C strings are live for the call. clonefile creates an independent file.
        if unsafe { libc::clonefile(src.as_ptr(), dst.as_ptr(), 0) } == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        match error.raw_os_error() {
            Some(libc::ENOTSUP | libc::EXDEV | libc::ENOSYS | libc::EINVAL) => (),
            _ => return Err(error),
        }
    }
    fs::copy(source, target)?;
    Ok(())
}

fn copy_bake(
    source: &Path,
    staging: &Path,
    report: &Value,
    graph: bool,
) -> io::Result<()> {
    for (channel, file) in baked_material_files().filter(|(_, file)| report["files"].get(file).is_some()) {
        copy_bake_image(&source.join(file), &staging.join(file))?;
        if channel != "color" {
            let base = format!("base-{channel}.png");
            copy_bake_image(&source.join(&base), &staging.join(&base))?;
        }
        if graph {
            let graph_file = format!("node-paint-{channel}.png");
            copy_bake_image(&source.join(&graph_file), &staging.join(&graph_file))?;
        }
    }
    for file in ["base.png", "coverage.png"] {
        copy_bake_image(&source.join(file), &staging.join(file))?;
    }
    let mut file = io::BufWriter::new(File::create_new(staging.join("report.json"))?);
    serde_json::to_writer(&mut file, report)?;
    file.flush()?;
    Ok(())
}

fn publish_reused_bake(
    source: &Path,
    publication: &BakePublication,
    report: &Value,
    graph: bool,
    expected: &BakeExpectation,
    buffer: &mut [u8],
) -> io::Result<Option<Value>> {
    let BakePublication { staging, destination } = publication;
    let parent = destination.parent().ok_or(io::ErrorKind::InvalidInput)?;
    if staging == destination || staging.parent() != Some(parent) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    fs::create_dir_all(parent)?;
    fs::create_dir(staging)?;
    let result = (|| {
        let mut report = report.clone();
        report["revision"] = json!(expected.revision);
        match copy_bake(source, staging, &report, graph) {
            Ok(()) => (),
            Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied) => {
                return Ok(None);
            }
            Err(error) => return Err(error),
        }
        if check_bake(staging, &report, expected, expected.revision, buffer).is_err()
            || graph && check_graph(staging, &report, buffer).is_err()
        {
            return Ok(None);
        }
        fs::rename(staging, destination)?;
        Ok(Some(report))
    })();
    if !matches!(result, Ok(Some(_))) {
        fs::remove_dir_all(staging)?;
    }
    result
}

pub(crate) fn reusable_bake(
    jobs_root: &Path,
    job_ids: &[String],
    texture_set: Option<&str>,
    graph: bool,
    publication: Option<&BakePublication>,
    expected: &BakeExpectation,
    buffer: &mut [u8],
) -> Option<Value> {
    let fingerprint = expected.bake_fingerprint.as_deref()?;
    let set_directory = texture_set.map(|name| digest_hex(Sha256::digest(name.as_bytes())));
    for id in job_ids {
        if id.is_empty() || id.len() > 100 || !id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-')) {
            continue;
        }
        let job_dir = jobs_root.join(id);
        let Ok(job_file) = File::open(job_dir.join("job.json")) else { continue };
        let Ok(job) = serde_json::from_reader::<_, Value>(io::BufReader::new(job_file)) else { continue };
        let Some(revision) = job["revision"].as_u64() else { continue };
        if job["id"] != *id || job["status"] != "completed"
            || !matches!(job["type"].as_str(), Some("paint-preview" | "paint-render"))
            || revision > expected.revision
        {
            continue;
        }
        let (folder, report) = match (texture_set, &set_directory) {
            (Some(name), Some(directory)) => (job_dir.join("paint").join("sets").join(directory), &job["textureSetBakes"][name]["report"]),
            _ => (job_dir.join("paint"), &job["paintReport"]),
        };
        if report["bakeFingerprint"] != fingerprint {
            continue;
        }
        if let Some(publication) = publication {
            // Check the source report before staging; hash the image bytes that
            // will actually be published. A damaged candidate can be skipped.
            if check_bake_report(&folder, report, expected, revision).is_err() {
                continue;
            }
            if let Some(report) = publish_reused_bake(&folder, publication, report, graph, expected, buffer).ok()? {
                return Some(json!({"id":id,"revision":revision,"report":report}));
            }
            continue;
        }
        if check_bake(&folder, report, expected, revision, buffer).is_err() {
            continue;
        }
        let sources = if graph {
            let Ok(sources) = check_graph(&folder, report, buffer) else { continue };
            sources
        } else {
            Value::Null
        };
        return Some(json!({"id":id,"revision":revision,"report":report,"folder":folder,"sources":sources}));
    }
    None
}

// Secondary sets have independent files, but all belong to one job. Stage
// them below a private root and let the host publish only a complete reply.
// A miss belongs to one set and must not invalidate its verified neighbours.
fn reuse_sets(
    jobs_root: &Path,
    job_ids: &[String],
    staging: &Path,
    sets: &[ReuseSet],
) -> io::Result<Vec<Option<Value>>> {
    use crate::pixel_bands::{bake_limit, for_each_task};
    let mut names = std::collections::HashSet::new();
    if sets.is_empty() || sets.len() > 8 || sets.iter().any(|s| !names.insert(&s.name)) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut replies = vec![None; sets.len()];
    for_each_task(&mut replies, bake_limit().min(4), |index, reply| {
        let set = &sets[index];
        let publication = BakePublication {
            staging: staging.join(format!(".pending-{index}")),
            destination: staging.join(digest_hex(Sha256::digest(set.name.as_bytes()))),
        };
        *reply = reusable_bake(
            jobs_root,
            job_ids,
            Some(&set.name),
            set.graph,
            Some(&publication),
            &set.expected,
            &mut vec![0; 512 * 1024],
        );
    });
    Ok(replies)
}

pub fn paint_bake_files(
    input: impl Read,
    output: impl Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let request = serde_json::from_reader(input)?;
    let mut buffer = vec![0; 512 * 1024];
    let result = match request {
        BakeRequest::Produced { folder, expected } => (|| {
            let report = read_bake_report(&folder)?;
            let files = baked_files(&report, &expected, expected.revision)?;
            check_baked_channels(&folder, files, expected.draft, &mut buffer)?;
            Ok(report)
        })(),
        BakeRequest::Verify { folder, report, expected } =>
            check_bake(&folder, &report, &expected, expected.revision, &mut buffer).map(|()| Value::Null),
        BakeRequest::Graph { folder, report } => check_graph(&folder, &report, &mut buffer),
        BakeRequest::ReuseSets { jobs_root, job_ids, staging, sets } =>
            Ok(serde_json::to_value(reuse_sets(&jobs_root, &job_ids, &staging, &sets)?)?),
        BakeRequest::Reuse { jobs_root, job_ids, texture_set, graph, publication, expected } =>
            Ok(json!(reusable_bake(&jobs_root, &job_ids, texture_set.as_deref(), graph, publication.as_ref(), &expected, &mut buffer))),
    };
    serde_json::to_writer(output, &match result {
        Ok(result) => json!({"result":result}),
        Err(failure) => json!({"failure":failure}),
    })?;
    Ok(())
}

#[derive(Deserialize)]
pub(crate) struct CopyFile {
    pub(crate) file: String,
    pub(crate) sha256: String,
    #[serde(default)]
    pub(crate) sidecar: bool,
}

pub(crate) fn copy_files(source: &Path, destination: &Path, files: &[CopyFile]) -> Option<Failure> {
    let mut copied = HashMap::<&str, &str>::new();
    for (index, item) in files.iter().enumerate() {
        let fail = |reason| Some(Failure { index, reason });
        if Path::new(&item.file).file_name().and_then(|name| name.to_str()) != Some(&item.file) {
            return fail(Reason::Unreadable);
        }
        if item.sidecar {
            if let Some(&previous) = copied.get(item.file.as_str()) {
                if previous != item.sha256 {
                    return fail(Reason::Changed);
                }
                continue;
            }
        }
        match copy_verified_file(&source.join(&item.file), &destination.join(&item.file), &item.sha256) {
            Ok(true) => (),
            Ok(false) => return fail(Reason::Changed),
            Err(error) => return fail(error.into()),
        }
        if item.sidecar {
            copied.insert(&item.file, &item.sha256);
            let companion = format!("{}.ttf", item.file);
            let source = source.join(&companion);
            if source.exists() {
                if let Err(error) = fs::copy(source, destination.join(companion)) {
                    return fail(error.into());
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batch_reuse_rejects_overlapping_sets_before_copying() {
        let set = json!({
            "name":"paint", "graph":false, "revision":2, "draft":false, "assetFingerprints":[],
            "bindingFingerprint":"binding", "bakeFingerprint":"bake", "allowLegacyFiles":false
        });
        let check = |sets: Vec<Value>| {
            let request = json!({
                "action":"reuseSets", "jobsRoot":".", "jobIds":[], "staging":".", "sets":sets
            });
            let mut out = Vec::new();
            paint_bake_files(&serde_json::to_vec(&request).unwrap()[..], &mut out)?;
            Ok::<_, Box<dyn std::error::Error>>(serde_json::from_slice::<Value>(&out)?)
        };
        assert!(check(vec![]).is_err());
        assert!(check(vec![set.clone(), set.clone()]).is_err());
        let mut second = set.clone();
        second["name"] = json!("other");
        assert_eq!(check(vec![set, second]).unwrap(), json!({"result":[null,null]}));
    }

    #[test]
    fn checks_header_and_every_byte_with_a_small_buffer() {
        let mut png = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png, 3, 2);
            encoder.set_color(png::ColorType::Rgba);
            encoder
                .write_header()
                .unwrap()
                .write_image_data(&[42; 24])
                .unwrap();
        }
        let mut check = Check {
            file: PathBuf::new(),
            sha256: digest_hex(Sha256::digest(&png)),
            png_size: Some([3, 2]),
        };
        let mut buffer = [0; 5];
        assert_eq!(verify_reader(&png[..], &check, &mut buffer), Ok(()));
        assert_eq!(
            verify_reader(&png[..20], &check, &mut buffer),
            Err(Reason::Changed)
        );
        check.png_size = Some([2, 3]);
        assert_eq!(
            verify_reader(&png[..], &check, &mut buffer),
            Err(Reason::Changed)
        );
        check.png_size = None;
        assert_eq!(verify_reader(&png[..], &check, &mut buffer), Ok(()));
        png[32] ^= 1;
        assert_eq!(
            verify_reader(&png[..], &check, &mut buffer),
            Err(Reason::Changed)
        );
    }
}
