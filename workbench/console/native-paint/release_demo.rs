//! Stage and install verified example projects for desktop releases.

use crate::demo_project::{read_native_demo, DEMO_ID};
use crate::file_hash::{copy_verified_file, digest_hex, HashWriter};
use crate::glb_history::{is_digest, CORE_FILES};
use crate::glb_surface_cache::{read_json, StageDir};
use crate::legacy_viewport_key::{viewport_key, LEGACY_VIEWPORT_FORMATS};
use crate::workspace_paths::Layout;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::{Component, Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub(crate) const LEGACY_ID: &str = "cce9f54f-256c-4e2d-9f86-8f5f0ad251af";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Source {
    binding_version: u32,
    review_source: PathBuf,
    material: String,
    pub(crate) files: BTreeMap<PathBuf, String>,
}

impl Source {
    pub(crate) fn read(
        layout: &Layout,
        document: &Value,
        folder: &Path,
        id: &str,
        filename: &str,
    ) -> Result<Self> {
        let source = layout
            .map_source(serde_json::from_value(document["source"].clone())?, false)
            .ok_or("登记路径无效或越出工作区")?;
        let source: Self = serde_json::from_value(serde_json::to_value(source)?)?;
        if document["id"] != id
            || document["revision"] != 0
            || source.binding_version != 2
            || source.review_source != folder.join(filename)
            || !source.files.contains_key(&source.review_source)
        {
            return Err("示例模型登记文件无效".into());
        }
        for file in source.files.keys() {
            let relative = file
                .strip_prefix(folder)
                .map_err(|_| "示例模型输入越出生成目录")?;
            if relative.as_os_str().is_empty()
                || !relative
                    .components()
                    .all(|part| matches!(part, Component::Normal(_)))
            {
                return Err("示例模型输入越出生成目录".into());
            }
        }
        Ok(source)
    }

    pub(crate) fn legacy_viewport_key(&self, viewport: &Path) -> Result<String> {
        let metadata: Value = read_json(&viewport.join("metadata.json"))?;
        let expected = &self.files[&self.review_source];
        if metadata["uv_unchanged"] != true || metadata["source_sha256"] != expected.as_str() {
            return Err("旧版示例视口与登记模型不一致".into());
        }
        Ok(viewport_key(
            expected,
            LEGACY_VIEWPORT_FORMATS[0],
            self.material.clone(),
        )?)
    }
}

struct Package<'a> {
    root: &'a Path,
    output: &'a Path,
    layout: Layout,
    inputs: BTreeMap<String, String>,
}

fn write_json(path: &Path, value: &Value) -> Result<()> {
    let mut output = BufWriter::new(File::create(path)?);
    serde_json::to_writer_pretty(&mut output, value)?;
    output.write_all(b"\n")?;
    output.flush()?;
    Ok(())
}

impl Package<'_> {
    fn copy_input(&mut self, file: &Path, expected: Option<&str>) -> Result<()> {
        let relative = file.strip_prefix(self.root)?;
        let destination = self.output.join(relative);
        fs::create_dir_all(destination.parent().expect("package file has a parent"))?;
        let mut input = File::open(file)?;
        let mut writer = HashWriter::new(File::create(&destination)?);
        io::copy(&mut input, &mut writer)?;
        let digest = writer.finish()?;
        if expected.is_some_and(|expected| digest != expected) {
            fs::remove_file(&destination)?;
            return Err(format!("示例模型输入已改变：{}", relative.display()).into());
        }
        let key = relative
            .iter()
            .map(|part| part.to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        self.inputs.insert(key, digest);
        Ok(())
    }

    fn stage(
        &mut self,
        document: &Value,
        folder: &Path,
        id: &str,
        filename: &str,
    ) -> Result<Source> {
        let source = Source::read(&self.layout, document, folder, id, filename)?;
        for (file, expected) in &source.files {
            self.copy_input(file, Some(expected))?;
        }
        let project = self.output.join("workbench/console/seed/projects").join(id);
        fs::create_dir_all(&project)?;
        write_json(&project.join("project.json"), document)?;
        write_json(
            &project.join("history.json"),
            &json!({"undo": [], "redo": []}),
        )?;
        Ok(source)
    }

    fn stage_legacy(&mut self, folder: &Path) -> Result<()> {
        let document: Value = match File::open(folder.join("project.json")) {
            Ok(file) => serde_json::from_reader(file)?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error.into()),
        };
        let source = self.stage(&document, folder, LEGACY_ID, "demo.blend")?;
        let viewport = folder.join("viewport");
        let key = source.legacy_viewport_key(&viewport)?;
        let target = self
            .output
            .join("workbench/console/seed/viewport")
            .join(key);
        fs::create_dir_all(&target)?;
        for name in ["model.glb", "metadata.json"] {
            fs::copy(viewport.join(name), target.join(name))?;
        }
        Ok(())
    }
}

pub fn stage_release_demo(
    console: &Path,
    output: &Path,
    updated: &str,
    manifest: impl Write,
) -> Result<()> {
    let root = console
        .parent()
        .and_then(Path::parent)
        .ok_or("工作台路径无效")?;
    let mut package = Package {
        root,
        output,
        layout: Layout::for_workspace(root)?,
        inputs: BTreeMap::new(),
    };
    let native = read_native_demo(console, updated)?;
    let folder = console.join(".demo-native");
    let source = package.stage(&native, &folder, DEMO_ID, "model.glb")?;
    let topology = folder.join("topology.json");
    let data: Value = read_json(&topology)?;
    if data["modelSha256"] != source.files[&source.review_source].as_str() {
        return Err("示例模型拓扑与登记模型不一致".into());
    }
    package.copy_input(&topology, None)?;
    package.stage_legacy(&console.join(".demo"))?;
    serde_json::to_writer(manifest, &package.inputs)?;
    Ok(())
}

pub(crate) fn copy_directory(source: &Path, destination: &Path) -> Result<()> {
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let target = destination.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            fs::create_dir(&target)?;
            copy_directory(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

pub(crate) fn stage_directory(target: &Path) -> Result<StageDir> {
    let parent = target.parent().ok_or("示例工程目标目录无效")?;
    fs::create_dir_all(parent)?;
    StageDir::create(parent, ".release-demo-")
}

pub(crate) fn publish_directory(staged: &StageDir, target: &Path) -> Result<()> {
    match fs::rename(&staged.0, target) {
        Ok(()) => Ok(()),
        Err(_) if target.is_dir() => Ok(()),
        Err(error) => Err(error.into()),
    }
}

fn install_native_model(console: &Path, data: &Path, source: &mut Value) -> Result<()> {
    let prefix = "arachne-package:/workbench/console/.demo-native/";
    let mut files = Vec::with_capacity(CORE_FILES.len());
    let mut hash = Sha256::new();
    for name in CORE_FILES {
        let fingerprint = source["files"][format!("{prefix}{name}")]
            .as_str()
            .filter(|value| is_digest(value))
            .ok_or("内置 GLB 示例登记无效")?;
        hash.update(fingerprint.as_bytes());
        files.push((name, fingerprint));
    }
    let folder = data
        .join("model-sources")
        .join(format!("demo-{}", digest_hex(&hash.finalize()[..12])));
    if !folder.try_exists()? {
        let input = console.join(".demo-native");
        let staged = stage_directory(&folder)?;
        for (name, expected) in &files {
            if !copy_verified_file(&input.join(name), &staged.0.join(name), expected)? {
                return Err(format!("内置 GLB 示例校验失败：{name}").into());
            }
        }
        let topology = fs::read(input.join("topology.json"))?;
        let metadata: Value = serde_json::from_slice(&topology)?;
        if metadata["modelSha256"] != files[0].1 {
            return Err("内置 GLB 示例拓扑校验失败".into());
        }
        fs::write(staged.0.join("topology.json"), topology)?;
        publish_directory(&staged, &folder)?;
    }
    source["files"] = serde_json::to_value(
        files
            .iter()
            .map(|(name, fingerprint)| (folder.join(name), *fingerprint))
            .collect::<BTreeMap<_, _>>(),
    )?;
    source["reviewSource"] = json!(folder.join("model.glb"));
    source["baseImage"] = json!(folder.join("base.png"));
    source["bundle"] = json!(folder.join("surface").join("guides"));
    source["cacheRun"] = json!(folder.join("surface").join("cache"));
    Ok(())
}

fn install_project(
    console: &Path,
    data: &Path,
    template: &Path,
    target: &Path,
    id: &str,
) -> Result<()> {
    let project = target.join("project.json");
    if project.try_exists()? {
        return Ok(());
    }
    let staged = stage_directory(target)?;
    if id == DEMO_ID {
        let mut document: Value = read_json(&template.join("project.json"))?;
        if document["id"] != DEMO_ID || document["source"]["format"] != "glb" {
            return Err("内置 GLB 示例登记无效".into());
        }
        install_native_model(console, data, &mut document["source"])?;
        write_json(
            &staged.0.join("history.json"),
            &json!({"undo": [], "redo": []}),
        )?;
        write_json(&staged.0.join("project.json"), &document)?;
    } else {
        copy_directory(template, &staged.0)?;
    }
    finish_project_install(&staged, target)
}

pub(crate) fn finish_project_install(staged: &StageDir, target: &Path) -> Result<()> {
    let project = target.join("project.json");
    if !target.try_exists()? {
        publish_directory(staged, target)?;
    }
    if project.try_exists()? {
        return Ok(());
    }
    for entry in fs::read_dir(&staged.0)? {
        let entry = entry?;
        let destination = target.join(entry.file_name());
        if destination != project && !destination.try_exists()? {
            fs::rename(entry.path(), destination)?;
        }
    }
    if !project.try_exists()? {
        fs::rename(staged.0.join("project.json"), project)?;
    }
    Ok(())
}

pub fn install_release_demo(console: &Path, data: &Path, output: impl Write) -> Result<()> {
    let seed = console.join("seed");
    let mut default = None;
    for id in [DEMO_ID, LEGACY_ID] {
        let template = seed.join("projects").join(id);
        if template.join("project.json").try_exists()? {
            default.get_or_insert(id);
            install_project(
                console,
                data,
                &template,
                &data.join("projects").join(id),
                id,
            )?;
        }
    }
    let default = default.ok_or("示例工程未随应用打包，请重新解压完整发布包")?;
    let viewport = seed.join("viewport");
    if viewport.try_exists()? {
        for entry in fs::read_dir(&viewport)? {
            let entry = entry?;
            let target = data.join("viewport").join(entry.file_name());
            if !target.try_exists()? {
                let staged = stage_directory(&target)?;
                copy_directory(&entry.path(), &staged.0)?;
                publish_directory(&staged, &target)?;
            }
        }
    }
    serde_json::to_writer(output, default)?;
    Ok(())
}
