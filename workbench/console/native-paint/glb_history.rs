//! Carry registered projection sources forward when replacing an editable GLB.

use crate::file_hash::sha256_reader;
use serde::Deserialize;
use std::{
    collections::{BTreeSet, HashMap},
    fs::{self, File},
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub(crate) const CORE_FILES: [&str; 4] = [
    "model.glb",
    "base.png",
    "metadata.json",
    "registration.json",
];
pub(crate) const INVALID_HISTORY: &str = "历史投影模型清单无效";
const CHANGED: &str = "历史投影模型的登记文件已改变";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Retention {
    old_sha: String,
    base_image: PathBuf,
    #[serde(default)]
    history: Vec<String>,
    files: HashMap<PathBuf, String>,
    surfaces: Vec<(String, Option<String>)>,
}

#[derive(Deserialize)]
struct Metadata {
    input_sha256: Option<String>,
}

pub(crate) fn is_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl Retention {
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
        for (key, source) in &self.surfaces {
            let sha = source.as_deref().unwrap_or_else(|| {
                if key == "original" {
                    &self.old_sha
                } else {
                    key
                }
            });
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
        // Geometry replacement keeps the current painting base, including images.
        fs::copy(&self.base_image, out.join("base.png"))?;
        Ok(retained)
    }
}
