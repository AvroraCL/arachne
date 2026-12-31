//! A preview can use the original GLB directly when the stack only needs
//! surface ownership. Anything spatial requests the regular verified cache.
use super::{AtlasDetail, MaterialAtlas, MaterialPreview, PreviewResources, Result};
use crate::glb_surface_cache::PreviewSurface;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

const NEED_SURFACE: &str = "ARACHNE_NEED_SURFACE";

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Registration {
    // Preserve the registered order for the shared model cache key.
    pub(super) files: IndexMap<String, String>,
    uv_sha256: Option<String>,
}

impl Registration {
    pub(super) fn checked_uv(&self, model: &Path, expected: &str) -> Result<Option<&str>> {
        let Some(folder) = model.parent() else {
            return Ok(None);
        };
        let Some(uv) = &self.uv_sha256 else {
            return Ok(None);
        };
        if model.file_name().is_none_or(|name| name != "model.glb")
            || !crate::registration_files::CORE_FILES.iter().all(|name| {
                folder
                    .join(name)
                    .to_str()
                    .is_some_and(|key| self.files.contains_key(key))
            })
        {
            return Ok(None);
        }
        let metadata = fs::read(folder.join("metadata.json"))?;
        if crate::registered_viewport::check(&metadata, expected)?.uv_before != uv {
            return Err("GLB UV 指纹与登记记录不一致".into());
        }
        Ok(Some(uv))
    }
}

// One registered model and two recently sampled slots. The worker rechecks
// the input files on each request, including hits on both levels of cache.
struct Model {
    path: PathBuf,
    inputs: Registration,
    surface: PreviewSurface,
    atlases: IndexMap<(String, usize), Arc<MaterialAtlas>>,
}

#[derive(Default)]
pub(super) struct LiveCoverage(Option<Model>);

impl LiveCoverage {
    pub(super) fn render(
        &mut self,
        config: Value,
        mut resources: Option<&mut PreviewResources>,
        output: super::PreviewTarget<'_>,
    ) -> Result<()> {
        let inputs: Registration =
            serde_json::from_value(config["source"].clone()).map_err(|_| NEED_SURFACE)?;
        let preview: MaterialPreview = serde_json::from_value(config)?;
        let side = preview.live_resolution;
        let supported = if resources.is_some() {
            crate::material_resolution::proxy(side)
        } else {
            side == 4096
        };
        if !supported || preview.source.preserved_surface
            || preview.source.format.as_deref() != Some("glb")
            || preview.model_fingerprint.is_some()
            || !preview.paint.uv_transfers.is_empty()
            || !preview.surface_sources.is_empty()
        {
            return Err(NEED_SURFACE.into());
        }
        let prepared = preview.prepare(resources.as_deref_mut())?;
        let (detail, _) = prepared.stack.surface_requirements("original", false);
        if detail != AtlasDetail::Coverage {
            return Err(NEED_SURFACE.into());
        }
        let path = prepared
            .source
            .review_source
            .as_deref()
            .ok_or(NEED_SURFACE)?;
        if !self
            .0
            .as_ref()
            .is_some_and(|m| m.path == path && m.inputs == inputs)
        {
            let expected = path
                .to_str()
                .and_then(|k| inputs.files.get(k))
                .ok_or(NEED_SURFACE)?;
            let uv = inputs.checked_uv(path, expected)?.ok_or(NEED_SURFACE)?;
            self.0 = None;
            let surface = PreviewSurface::open(path, expected, uv)?;
            self.0 = Some(Model {
                path: path.to_owned(),
                inputs,
                surface,
                atlases: IndexMap::new(),
            });
        }
        let model = self.0.as_mut().expect("registered model is ready");
        let key = (prepared.source.material.clone(), side);
        let atlas = if let Some(atlas) = model.atlases.shift_remove(&key) {
            atlas
        } else {
            let samples = model.surface.coverage(&key.0, side)?.ok_or(NEED_SURFACE)?;
            Arc::new(MaterialAtlas::from_coverage(side, samples))
        };
        if side == 4096 {
            // Full-resolution detail is rendered by a disposable process.
            // Release the triangles before allocating the packed PBR frame.
            self.0 = None;
            return prepared.emit(None, Some(atlas), output);
        }
        if model.atlases.len() == 2 {
            model.atlases.shift_remove_index(0);
        }
        model.atlases.insert(key, Arc::clone(&atlas));
        prepared.emit(resources, Some(atlas), output)
    }
}
