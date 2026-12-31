//! Share model-wide guide files only between freshly built GLB texture sets
//! in the same bake. Never reuse a per-material atlas or a modeling baseline.

use super::{member, read_json, Registration, Result, Settings, StageDir, CHANGED};
use crate::file_hash::{copy_verified_file, sha256_reader};
use serde::Deserialize;
use serde_json::value::RawValue;
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
pub(super) struct Projection {
    folder: PathBuf,
    report: Box<RawValue>,
}

#[derive(Deserialize)]
struct Geometry {
    triangles: usize,
    visible_faces: usize,
    uv_before_sha256: String,
    uv_after_sha256: String,
}

fn directory(path: &Path) -> Result<()> {
    if !fs::symlink_metadata(path)?.is_dir() {
        return Err(CHANGED.into());
    }
    Ok(())
}

impl Projection {
    // Use the in-memory report captured after verification, never a report
    // re-read from a possibly replaced sibling on disk. A partial copy stays
    // private and drops on any mismatch, so the caller can compute normally.
    pub(super) fn stage(
        &self,
        output: &Path,
        model: &str,
        registration: &Registration,
        settings: &Settings,
        uv: &str,
        count: usize,
    ) -> Result<(StageDir, usize)> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Identity {
            model_sha256: String,
        }
        let report = self.report.get();
        if serde_json::from_str::<Identity>(report)?.model_sha256 != model {
            return Err(CHANGED.into());
        }
        let files = crate::model_cache_report::checked_files(report.as_bytes(), None, model)?;
        for (name, data) in [
            ("cache/resolved_config.json", &registration.settings),
            ("guides/cameras.json", &registration.cameras),
        ] {
            if files.get(name) != Some(&sha256_reader(data.get().as_bytes())?) {
                return Err(CHANGED.into());
            }
        }

        let candidate = StageDir::create(output, "projection-")?;
        let stage = &candidate.0;
        directory(&self.folder)?;
        let make_dir = |name: &str| -> Result<()> {
            directory(&self.folder.join(name))?;
            fs::create_dir(stage.join(name))?;
            Ok(())
        };
        let copy = |name: &str| -> Result<()> {
            let source = self.folder.join(name);
            let expected = files.get(name).ok_or(CHANGED)?;
            if !fs::symlink_metadata(&source)?.is_file()
                || !copy_verified_file(&source, &stage.join(name), expected)?
            {
                return Err(CHANGED.into());
            }
            Ok(())
        };
        make_dir("cache")?;
        make_dir("cache/mapping")?;
        make_dir("guides")?;
        copy("cache/geometry_report.json")?;
        let geometry: Geometry = read_json(&stage.join("cache/geometry_report.json"))?;
        if geometry.triangles != count
            || geometry.visible_faces > count
            || geometry.uv_before_sha256 != uv
            || geometry.uv_after_sha256 != uv
        {
            return Err(CHANGED.into());
        }
        // The caller writes a fresh report for its own selected material.
        fs::remove_file(stage.join("cache/geometry_report.json"))?;
        for name in [
            "cache/resolved_config.json",
            "guides/cameras.json",
            "guides/surfaces.npz",
            "cache/mapping/edges.npz",
            "cache/mapping/faces.npz",
        ] {
            copy(name)?;
        }
        for name in settings.designs.keys() {
            let view = format!("guides/{}", member(name)?);
            make_dir(&view)?;
            for asset in super::GUIDE_IMAGES {
                copy(&format!("{view}/{asset}.png"))?;
            }
            copy(&format!("{view}/raster.npz"))?;
        }
        Ok((candidate, geometry.visible_faces))
    }
}
