//! Resolve a projected mark's registered coverage image for native delivery.

use crate::file_hash::valid_sha256;
use serde::Deserialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AssetFiles {
    asset_root: PathBuf,
    assets: HashMap<String, Asset>,
}

#[derive(Deserialize)]
struct Asset {
    file: String,
}

impl AssetFiles {
    pub(crate) fn mark(&self, coverage: &str) -> Result<PathBuf, &'static str> {
        if !valid_sha256(coverage) {
            return Err("投影标记指纹无效");
        }
        let file = &self.assets.get(coverage).ok_or("缺少投影标记素材")?.file;
        if Path::new(file).file_name().and_then(|name| name.to_str()) != Some(file.as_str()) {
            return Err("投影标记文件名无效");
        }
        Ok(self.asset_root.join(file))
    }
}
