//! Carry registered projection sources forward when replacing an editable GLB.

use crate::file_hash::{copy_verified_file, sha256_reader};
pub(crate) use crate::registration_files::{is_digest, CORE_FILES};
use serde::Deserialize;
use std::{
    collections::{BTreeSet, HashMap},
    fs::{self, File},
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub(crate) const INVALID_HISTORY: &str = "历史投影模型清单无效";
const CHANGED: &str = "历史投影模型的登记文件已改变";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Retention {
    pub(crate) old_sha: String,
    pub(crate) base_image: PathBuf,
    #[serde(default)]
    pub(crate) history: Vec<String>,
    pub(crate) files: HashMap<PathBuf, String>,
    pub(crate) surfaces: Vec<(String, Option<String>)>,
}

#[derive(Deserialize)]
struct Metadata {
    input_sha256: Option<String>,
}

impl Retention {
    fn surfaces(&self) -> impl Iterator<Item = &str> {
        self.surfaces.iter().map(|(key, source)| {
            source.as_deref().unwrap_or(if key == "original" {
                &self.old_sha
            } else {
                key
            })
        })
    }

    // A referenced model is checked when copying the historical snapshot.
    // Otherwise an ordinary refresh must check the old GLB as it reads it.
    pub(crate) fn direct_verification(&self) -> Option<(&str, &'static str)> {
        if self.surfaces().any(|id| id == self.old_sha) {
            return None;
        }
        Some((&self.old_sha, "工程中的源模型已改变，请从备份恢复后再更新"))
    }

    pub(crate) fn stage(
        &self,
        previous_model: &Path,
        out: &Path,
        model_sha: &str,
        input_sha: &str,
    ) -> Result<BTreeSet<&str>> {
        let current = previous_model.parent().ok_or(INVALID_HISTORY)?;
        let previous: Metadata =
            serde_json::from_reader(File::open(current.join("metadata.json"))?)?;
        if model_sha == self.old_sha
            || input_sha == self.old_sha
            || previous.input_sha256.as_deref() == Some(input_sha)
        {
            return Err("所选模型与当前工程相同".into());
        }
        let mut retained = BTreeSet::new();
        for sha in self.surfaces() {
            if !is_digest(sha) {
                return Err(INVALID_HISTORY.into());
            }
            if sha != model_sha {
                retained.insert(sha);
            }
        }
        for &sha in &retained {
            let source = if sha == self.old_sha {
                current.to_path_buf()
            } else if self.history.iter().any(|id| id == sha) {
                current.join("history").join(sha)
            } else {
                return Err("缺少投放时的历史 GLB".into());
            };
            let target = out.join("history").join(sha);
            fs::create_dir_all(&target)?;
            for file in CORE_FILES {
                let from = source.join(file);
                let expected = self.files.get(&from).ok_or(CHANGED)?;
                let to = target.join(file);
                fs::copy(from, &to)?;
                if sha256_reader(File::open(to)?)? != *expected {
                    return Err(CHANGED.into());
                }
            }
        }
        // The active base is reused even when there are no historical projections.
        // Never accept a substituted image by stamping a fresh hash on the copy.
        let base = out.join("base.png");
        if retained.contains(self.old_sha.as_str()) && self.base_image == current.join("base.png") {
            fs::copy(
                out.join("history").join(&self.old_sha).join("base.png"),
                base,
            )?;
        } else {
            let expected = self.files.get(&self.base_image).ok_or(INVALID_HISTORY)?;
            if !copy_verified_file(&self.base_image, &base, expected)? {
                return Err("工程中的底图已改变，请从备份恢复后再更新".into());
            }
        }
        Ok(retained)
    }
}
