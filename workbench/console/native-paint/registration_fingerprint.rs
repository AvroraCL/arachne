//! Stable, workspace-independent fingerprints written into project archives.

use crate::file_checks::{check_file, Check, Reason};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use arachne_paint::file_hash::digest_hex;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io::{self, Read};
use std::path::{Component, Path};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Source {
    pub(crate) material: String,
    binding_version: u64,
    pub(crate) format: Option<String>,
    pub(crate) review_source: String,
    base_image: Option<String>,
    fin_image: Option<String>,
    fin_mapping: Option<String>,
    bundle: String,
    cache_run: String,
    pub(crate) files: BTreeMap<String, String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Registration<'a> {
    material: &'a str,
    binding_version: u64,
    files: Vec<(String, &'a str)>,
}

fn absolute_parts(path: &Path) -> io::Result<Vec<String>> {
    let path = if path.as_os_str().is_empty() {
        Path::new(".")
    } else {
        path
    };
    let absolute = std::path::absolute(path)?;
    let mut parts = Vec::<Component<'_>>::new();
    for part in absolute.components() {
        match part {
            Component::ParentDir => {
                if matches!(parts.last(), Some(Component::Normal(_))) {
                    parts.pop();
                }
            }
            Component::CurDir => {}
            part => parts.push(part),
        }
    }
    Ok(parts
        .into_iter()
        .map(|p| p.as_os_str().to_string_lossy().into_owned())
        .collect())
}

fn below(root: &[String], file: &[String], windows: bool) -> Option<String> {
    let child = file.get(root.len()..)?;
    if child.is_empty()
        || !root
            .iter()
            .zip(file)
            .all(|(a, b)| a == b || (windows && a.to_lowercase() == b.to_lowercase()))
    {
        return None;
    }
    Some(child.join("/"))
}

pub(crate) fn fingerprint(source: &Source) -> io::Result<String> {
    let bundle = absolute_parts(Path::new(&source.bundle))?;
    let cache = absolute_parts(Path::new(&source.cache_run))?;
    let registration = if source.format.as_deref() == Some("glb") {
        let path = Path::new(&source.review_source)
            .parent()
            .unwrap_or(Path::new("."));
        Some(absolute_parts(path)?)
    } else {
        None
    };
    let named = [
        (Some(source.review_source.as_str()), "reviewSource"),
        (source.base_image.as_deref(), "baseImage"),
        (source.fin_image.as_deref(), "finImage"),
        (source.fin_mapping.as_deref(), "finMapping"),
    ];
    let mut files = Vec::with_capacity(source.files.len());
    for (name, hash) in &source.files {
        let role =
            if let Some((_, role)) = named.iter().find(|(path, _)| *path == Some(name.as_str())) {
                (*role).to_owned()
            } else {
                let path = Path::new(name);
                let parts = absolute_parts(path)?;
                if let Some(relative) = below(&bundle, &parts, cfg!(windows)) {
                    format!("guide/{relative}")
                } else if let Some(relative) = below(&cache, &parts, cfg!(windows)) {
                    format!("cache/{relative}")
                } else if let Some(relative) = registration
                    .as_deref()
                    .and_then(|root| below(root, &parts, cfg!(windows)))
                    .filter(|relative| relative.starts_with("history/"))
                {
                    relative
                } else {
                    format!(
                        "registered/{}",
                        path.file_name()
                            .and_then(|name| name.to_str())
                            .unwrap_or("")
                    )
                }
            };
        files.push((role, hash.as_str()));
    }
    // The archive format inherits JavaScript's UTF-16 ordering and field order.
    files.sort_unstable_by(|(a, x), (b, y)| {
        a.encode_utf16()
            .cmp(b.encode_utf16())
            .then_with(|| x.encode_utf16().cmp(y.encode_utf16()))
    });
    let record = Registration {
        material: &source.material,
        binding_version: source.binding_version,
        files,
    };
    Ok(digest_hex(Sha256::digest(serde_json::to_vec(&record)?)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArchiveGeometry {
    material: String,
    model_sha256: String,
    registration_sha256: String,
}

impl ArchiveGeometry {
    fn matches(&self, source: &Source) -> io::Result<bool> {
        Ok(source.binding_version == 2
            && (source.format.as_deref() == Some("glb") || source.material == "f_16xl")
            && source.material == self.material
            && source.files.get(&source.review_source) == Some(&self.model_sha256)
            && fingerprint(source)? == self.registration_sha256)
    }
}

fn verify_files(source: Source, buffer: &mut [u8]) -> io::Result<()> {
    for (file, sha256) in source.files {
        let check = Check { file: file.into(), sha256, png_size: None };
        if let Err(reason) = check_file(&check, buffer) {
            let message = match reason {
                Reason::Changed => "模型、UV缓存或登记输入已改变：",
                Reason::Missing => "缺少核验文件：",
                Reason::Unreadable => "无法读取核验文件：",
            };
            let name = check.file.file_name().unwrap_or(check.file.as_os_str());
            return Err(io::Error::other(format!("{message}{}", name.to_string_lossy())));
        }
    }
    Ok(())
}

pub(crate) fn find_archive_project(
    projects: &Path,
    layout: &RawValue,
    preferred: &[String],
    geometry: &ArchiveGeometry,
) -> io::Result<Option<Box<RawValue>>> {
    let candidates = arachne_project_transaction::registered_project_sources(
        projects, layout, &geometry.material, preferred,
    )?;
    #[derive(Deserialize)]
    struct Project { source: Source }
    let mut buffer = vec![0; 512 * 1024];
    for candidate in candidates {
        let Ok(source) = serde_json::from_str::<Source>(candidate.source.get()) else { continue };
        if !geometry.matches(&source)? {
            continue;
        }
        let Some(document) = arachne_project_transaction::open_registered_project(
            projects, &candidate.id, layout,
        )? else { continue };
        // A project can change after the catalogue scan. Verify the source in
        // the same snapshot that will be used to fork the restored project.
        let Ok(Project { source }) = serde_json::from_str(document.get()) else { continue };
        if geometry.matches(&source)? && verify_files(source, &mut buffer).is_ok() {
            return Ok(Some(document));
        }
    }
    Ok(None)
}

pub(crate) fn check_archive_source(input: impl Read) -> Result<(), Box<dyn std::error::Error>> {
    let (geometry, source): (ArchiveGeometry, Source) = serde_json::from_reader(input)?;
    if !geometry.matches(&source)? {
        return Err("包内登记模型与工程清单不一致".into());
    }
    verify_files(source, &mut vec![0; 512 * 1024])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_order_and_roles_are_independent_of_workspace() {
        let fingerprint_at = |root: &Path| {
            let file = |parts: &[&str]| {
                root.join(parts.iter().collect::<std::path::PathBuf>())
                    .into_os_string()
                    .into_string()
                    .unwrap()
            };
            let review = file(&["registered", "model.glb"]);
            let base = file(&["guide", "base.png"]);
            let source = Source {
                material: "外壳 \"A\"".to_owned(),
                binding_version: 2,
                format: Some("glb".to_owned()),
                review_source: review.clone(),
                base_image: Some(base.clone()),
                fin_image: Some(file(&["guide", "fin.png"])),
                fin_mapping: Some(file(&["cache", "fin.npz"])),
                bundle: file(&["guide"]),
                cache_run: file(&["cache"]),
                files: [
                    (review, "review"),
                    (base, "base"),
                    (file(&["guide", "fin.png"]), "fin"),
                    (file(&["cache", "fin.npz"]), "mapping"),
                    (file(&["guide", "extra", "..", "😀.png"]), "astral"),
                    (file(&["guide", "\u{e001}.png"]), "private"),
                    (
                        file(&["registered", "history", "hash", "model.glb"]),
                        "original",
                    ),
                    (file(&["cache", "surface.npz"]), "cache"),
                    (file(&["sibling", "report.json"]), "z"),
                    (file(&["guide-other", "report.json"]), "a"),
                ]
                .into_iter()
                .map(|(path, hash)| (path, hash.to_owned()))
                .collect(),
            };
            fingerprint(&source).unwrap()
        };
        let canonical = concat!(
            r#"{"material":"外壳 \"A\"","bindingVersion":2,"files":[["baseImage","base"],["cache/surface.npz","cache"],"#,
            r#"["finImage","fin"],["finMapping","mapping"],["guide/😀.png","astral"],["guide/.png","private"],"#,
            r#"["history/hash/model.glb","original"],["registered/report.json","a"],["registered/report.json","z"],["reviewSource","review"]]}"#,
        );
        let expected = digest_hex(Sha256::digest(canonical));
        assert_eq!(
            fingerprint_at(&std::env::temp_dir().join("old workspace")),
            expected
        );
        assert_eq!(
            fingerprint_at(&std::env::temp_dir().join("新目录")),
            expected
        );
    }

    #[test]
    fn relative_paths_observe_platform_case_rules() {
        let root = ["C:".to_owned(), "Work".to_owned(), "GUIDES".to_owned()];
        let file = [
            "c:".to_owned(),
            "work".to_owned(),
            "guides".to_owned(),
            "Top".to_owned(),
            "Shape.PNG".to_owned(),
        ];
        assert_eq!(below(&root, &file, false), None);
        assert_eq!(below(&root, &file, true).as_deref(), Some("Top/Shape.PNG"));
        assert_eq!(below(&root, &root, true), None);
    }
}
