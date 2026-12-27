//! On-demand repair of a registered GLB from byte-identical local inputs.
//! A check never creates files. Recovery publishes a fresh registration only
//! after verifying the full set, including pinned historical projections.

use crate::file_hash::{copy_verified_file, file_sha256, sha256_reader};
use crate::glb_surface_cache::StageDir;
use crate::registration_files::{is_digest, CORE_FILES};
use crate::registration_fingerprint::{fingerprint, Source};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const INVALID: &str = "模型登记清单不完整，请从原始 .arcd 工程恢复";
const CHANGED: &str = "本机模型或可用备份已变化，请重新检查模型";

#[derive(Deserialize)]
struct Request {
    source: Value,
    repair: Option<String>,
}

fn registered_name(name: &str) -> bool {
    Uuid::try_parse(name).is_ok()
        || name
            .strip_prefix("builtin-")
            .and_then(|rest| rest.rsplit_once('-'))
            .is_some_and(|(kind, digest)| {
                !kind.is_empty()
                    && kind.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                    && is_digest(digest)
            })
}

fn directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
}

fn digest(path: &Path) -> Option<String> {
    fs::symlink_metadata(path)
        .ok()?
        .is_file()
        .then(|| file_sha256(path).ok())
        .flatten()
}

fn siblings(path: &Path, valid: impl Fn(&str) -> bool) -> impl Iterator<Item = PathBuf> {
    fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(move |entry| {
            (valid(entry.file_name().to_str()?) && entry.file_type().ok()?.is_dir())
                .then(|| entry.path())
        })
}

type Key = (&'static str, String);

struct Plan {
    // The exact relative layout, derived from the fixed schema, never user-provided paths.
    files: BTreeMap<PathBuf, Key>,
    matches: BTreeMap<Key, PathBuf>,
    broken: Vec<PathBuf>,
}

impl Plan {
    fn inspect(root: &Path, request: &Value, source: &Source) -> Result<Self> {
        let review = Path::new(&source.review_source);
        let folder = review.parent().ok_or(INVALID)?;
        if source.format.as_deref() != Some("glb")
            || request["bindingVersion"] != 2
            || request["preservedSurface"] == true
            || !directory(root)
            || folder.parent() != Some(root)
            || folder
                .file_name()
                .and_then(|s| s.to_str())
                .is_none_or(|s| !registered_name(s))
            || review != folder.join("model.glb")
            || request["baseImage"].as_str().map(Path::new) != Some(&folder.join("base.png"))
        {
            return Err("仅支持本机登记的标准 GLB，请从原始 .arcd 工程恢复".into());
        }
        let mut groups = BTreeSet::from([PathBuf::new()]);
        if let Some(history) = request.get("history") {
            for sha in history.as_array().ok_or(INVALID)? {
                let sha = sha.as_str().filter(|s| is_digest(s)).ok_or(INVALID)?;
                if !groups.insert(Path::new("history").join(sha)) {
                    return Err(INVALID.into());
                }
            }
        }
        let mut plan = Self {
            files: BTreeMap::new(),
            matches: BTreeMap::new(),
            broken: vec![],
        };
        if source.files.len() != groups.len() * CORE_FILES.len() {
            return Err(INVALID.into());
        }
        for group in groups {
            let safe = directory(folder)
                && (group.as_os_str().is_empty()
                    || (directory(&folder.join("history")) && directory(&folder.join(&group))));
            for name in CORE_FILES {
                let relative = group.join(name);
                let path = folder.join(&relative);
                let expected = source
                    .files
                    .get(path.to_str().ok_or(INVALID)?)
                    .filter(|s| is_digest(s))
                    .ok_or(INVALID)?;
                if name == "model.glb"
                    && group
                        .file_name()
                        .is_some_and(|sha| sha != expected.as_str())
                {
                    return Err(INVALID.into());
                }
                let key = (name, expected.clone());
                if safe && digest(&path).as_ref() == Some(expected) {
                    plan.matches.insert(key.clone(), path);
                } else {
                    plan.broken.push(relative.clone());
                }
                plan.files.insert(relative, key);
            }
        }
        plan.find_copies(root);
        Ok(plan)
    }

    fn find_copies(&mut self, root: &Path) {
        let mut need: BTreeSet<_> = self
            .files
            .values()
            .filter(|k| !self.matches.contains_key(*k))
            .cloned()
            .collect();
        if need.is_empty() {
            return;
        }
        // Old revisions are content-addressed. Check these before streaming
        // unrelated large model files and stop as soon as every role is covered.
        let registrations: Vec<_> = siblings(root, registered_name).collect();
        let history = registrations
            .iter()
            .map(|r| r.join("history"))
            .filter(|p| directory(p))
            .flat_map(|p| siblings(&p, is_digest));
        for folder in history.chain(registrations.iter().cloned()) {
            for name in CORE_FILES {
                if !need.iter().any(|(role, _)| *role == name) {
                    continue;
                }
                if name == "model.glb"
                    && folder
                        .file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|s| is_digest(s) && !need.contains(&(name, s.to_owned())))
                {
                    continue;
                }
                let path = folder.join(name);
                let Some(hash) = digest(&path) else {
                    continue;
                };
                let key = (name, hash);
                if need.remove(&key) {
                    self.matches.insert(key, path);
                    if need.is_empty() {
                        return;
                    }
                }
            }
        }
    }

    fn stage(&self, root: &Path) -> Result<StageDir> {
        let stage = StageDir::create(root, ".recovery-")?;
        for (relative, key) in &self.files {
            let source = self.matches.get(key).ok_or(CHANGED)?;
            let out = stage.0.join(relative);
            fs::create_dir_all(out.parent().ok_or(INVALID)?)?;
            if !copy_verified_file(source, &out, &key.1).unwrap_or(false) {
                return Err(CHANGED.into());
            }
        }
        Ok(stage)
    }
}

fn run(data: &Path, request: Request, output: &mut impl Write) -> Result<()> {
    let root = data.join("model-sources");
    let source: Source = serde_json::from_value(request.source.clone()).map_err(|_| INVALID)?;
    let plan = Plan::inspect(&root, &request.source, &source)?;
    let broken = plan.broken.len();
    let found = plan
        .broken
        .iter()
        .filter(|p| plan.matches.contains_key(&plan.files[*p]))
        .count();
    let expected = fingerprint(&source)?;
    // Reject a stale acceptance even when every newly damaged file also has a match.
    let proof = (broken > 0 && broken == found)
        .then(|| sha256_reader(serde_json::to_vec(&(&expected, &plan.broken))?.as_slice()))
        .transpose()?;
    let Some(token) = request.repair else {
        let examples: Vec<_> = plan
            .broken
            .iter()
            .take(3)
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .collect();
        return Ok(serde_json::to_writer(
            output,
            &json!({"broken":broken,"found":found,"total":plan.files.len(),"examples":examples,"proof":proof}),
        )?);
    };
    if proof.as_ref() != Some(&token) {
        return Err(CHANGED.into());
    }
    let stage = plan.stage(&root)?;
    crate::install_checked_glb_registration(
        data,
        &stage.0,
        |document| {
            let saved = &document["source"];
            let restored: Source = serde_json::from_value(saved.clone())?;
            if fingerprint(&restored)? != expected
                || saved["uvSha256"] != request.source["uvSha256"]
                || saved["history"] != request.source["history"]
            {
                return Err(INVALID.into());
            }
            Ok(())
        },
        output,
    )
}

pub fn recover_registered_model(
    data: &Path,
    input: impl Read,
    mut output: impl Write,
) -> Result<()> {
    let request = serde_json::from_reader(input)?;
    if let Err(error) = run(data, request, &mut output) {
        serde_json::to_writer(output, &json!({"error":error.to_string()}))?;
    }
    Ok(())
}
