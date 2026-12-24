//! Non-executable delivery recipes. Only the caller chooses output paths.
mod fleet;
mod skin;
mod sync;
use super::{
    check, coatings,
    delivery_cli::{self, Export, Output},
    regions::Regions,
    registered_scene::desktop_workbench,
};
use clap::Subcommand;
use serde::Deserialize;
use serde_json::{json, Value};

use std::{
    collections::BTreeSet,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Subcommand)]
pub enum Deliver {
    /// 全模型 UV 接缝比色，离线识别贴图上的旋转字母和编号。指定新目录可得到检查图、完整接缝坐标和报告
    Scan {
        #[arg(long)]
        output: Option<PathBuf>,
        #[arg(long)]
        if_revision: Option<u64>,
    },
    /// 创建四视图预设。--skin 使用主材质且不含浏览器保护规则，需要保护时请在战雷插件内保存预设
    Init {
        #[arg(long)]
        output: PathBuf,
        /// 战雷游戏贴图名称（不带 _c 或 _n），默认无损 2K
        #[arg(long)]
        skin: Option<String>,
        /// 另交付 GLB，填写贴图尺寸上限
        #[arg(long)]
        glb_size: Option<u32>,
    },
    /// 只读预检，执行已配置的区域验收并核对涂装计划，不编码或写文件
    Check {
        #[arg(long)]
        preset: PathBuf,
        #[arg(long)]
        if_revision: Option<u64>,
    },
    /// 交付到新目录，失败不会替换旧成品
    Run {
        #[command(flatten)]
        sync: sync::Options,
        #[arg(long)]
        preset: PathBuf,
        #[arg(long)]
        output: PathBuf,
        #[arg(long)]
        if_revision: Option<u64>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Preset {
    version: u32,
    uv_sha256: String,
    views: Vec<String>,
    view_size: u32,
    glb_size: Option<u32>,
    // The optional plugin owns its mapping schema, BLK parser and DDS codec.
    skin: Option<Value>,
    #[serde(default)]
    checks: Vec<Acceptance>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Acceptance {
    baseline: String,
    area: Regions,
    rules: check::Rules,
}

impl Preset {
    fn parse(bytes: &[u8]) -> Result<Self> {
        let plan: Self = serde_json::from_slice(bytes)?;
        let multi = plan.skin.as_ref().is_some_and(|s| s.get("fleet").is_some());
        if plan.version != if multi { 2 } else { 1 } {
            return Err("单车需要 v1，多车型需要 v2 交付预设".into());
        }
        if plan.uv_sha256.len() != 64 || !plan.uv_sha256.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err("需要原始 UV 指纹 uvSha256".into());
        }
        if !(128..=1024).contains(&plan.view_size)
            || !(1..=6).contains(&plan.views.len())
            || plan.views.iter().collect::<BTreeSet<_>>().len() != plan.views.len()
            || plan.views.iter().any(|v| {
                !matches!(
                    v.as_str(),
                    "left" | "right" | "front" | "back" | "top" | "bottom" | "hero"
                )
            })
        {
            return Err("需要 1–6 个不同视角，单格 128–1024 px".into());
        }
        if !matches!(plan.glb_size, None | Some(512 | 1024 | 2048 | 4096 | 8192)) {
            return Err("glbSize 须为 512、1024、2048、4096 或 8192".into());
        }
        for test in &plan.checks {
            Uuid::parse_str(&test.baseline).map_err(|_| "baseline 需要已登记的工程 ID")?;
            test.area.validate()?;
        }
        Ok(plan)
    }
}

fn unused(dest: &Path) -> Result<()> {
    match fs::symlink_metadata(dest) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
        Ok(_) => Err("交付目录已存在，请使用新的目录名".into()),
    }
}

struct Stage(PathBuf);
impl Stage {
    fn new(dest: &Path) -> Result<Self> {
        unused(dest)?;
        let dir = dest
            .parent()
            .ok_or("交付路径无效")?
            .join(format!(".arachne-delivery-{}", Uuid::new_v4()));
        fs::create_dir_all(dir.parent().unwrap())?;
        fs::create_dir(&dir)?;
        Ok(Self(dir))
    }
    fn publish(self, dest: &Path, report: &mut Value) -> Result<()> {
        let mut entries = fs::read_dir(&self.0)?.collect::<io::Result<Vec<_>>>()?;
        entries.sort_by_key(|e| e.file_name());
        let mut files = vec![];
        for entry in entries {
            let bytes = entry.metadata()?.len();
            let hash = arachne_paint::file_hash::file_sha256(&entry.path())?;
            if bytes == 0 {
                return Err("交付文件为空".into());
            }
            files.push(json!({"name":entry.file_name().to_str(),"bytes":bytes,"sha256":hash}));
        }
        report["files"] = json!(files);
        fs::write(
            self.0.join("report.json"),
            serde_json::to_vec_pretty(report)?,
        )?;
        unused(dest)?;
        fs::rename(&self.0, dest)?;
        Ok(())
    }
}
impl Drop for Stage {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn run(project: Option<&str>, configured: Option<PathBuf>, cmd: Deliver) -> Result<Value> {
    let (service, id, data) = desktop_workbench(project, configured)?;
    let root = format!("/api/projects/{id}");
    let doc = service.request(&root, None)?;
    let revision = doc["revision"].as_u64().ok_or("缺少工程修订")?;
    let uv = doc["source"]["uvSha256"]
        .as_str()
        .ok_or("需要带 UV 的模型工程")?;
    let mut targets = None;
    let (preset, output, expected) = match cmd {
        Deliver::Init {
            output,
            skin,
            glb_size,
        } => {
            let mut recipe = json!({"version":1,"uvSha256":uv,"views":["left","right","front","top"],"viewSize":512});
            if let Some(size) = glb_size {
                recipe["glbSize"] = json!(size);
            }
            let mut warnings = vec![];
            if let Some(name) = skin {
                if name.is_empty()
                    || !name
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
                {
                    return Err("游戏贴图名请使用英文、数字、横杠或下划线".into());
                }
                warnings.push("未包含浏览器原图保护规则。需要保护时请从战雷导出面板保存预设。");
                recipe["skin"] = json!({"sets":[{"slot":doc["source"]["material"],"name":name,"material":true}],
                    "size":2048,"wtSource":false,"flip":false,"bc3":false,"alpha":0,"protections":[]});
            }
            let bytes = serde_json::to_vec_pretty(&recipe)?;
            Preset::parse(&bytes)?;
            fs::File::create_new(&output)?.write_all(&bytes)?;
            return Ok(
                json!({"delivery":true,"passed":true,"project":id,"revision":revision,"preset":output,"warnings":warnings}),
            );
        }
        Deliver::Scan {
            output,
            if_revision,
        } => (
            None,
            output.map(std::path::absolute).transpose()?,
            if_revision,
        ),
        Deliver::Check {
            preset,
            if_revision,
        } => (Some(preset), None, if_revision),
        Deliver::Run {
            preset,
            output,
            if_revision,
            sync,
        } => {
            if sync.user_skins.is_some() {
                targets = Some(sync);
            }
            (
                Some(preset),
                Some(std::path::absolute(output)?),
                if_revision,
            )
        }
    };
    let mut report = json!({"delivery":true,"version":1,"project":id,"revision":revision,"uvSha256":uv,
        "mode":if preset.is_none(){"scan"}else if output.is_some(){"run"}else{"check"},"passed":false,"warnings":[],"acceptance":[]});
    let mut step = "preset";
    let result = (|| -> Result<()> {
        if let Some(path) = &output {
            unused(path)?;
        }
        step = "revision";
        if expected.is_some_and(|n| n != revision) {
            return Err("工程修订已变化".into());
        }
        step = "preset";
        let scan_only = preset.is_none();
        let mut sources = None;
        let plan = if let Some(preset) = preset {
            let (plan, assets) = fleet::load(&preset)?;
            sources = assets;
            report["version"] = json!(plan.version);
            report["presetSha256"] = json!(arachne_paint::file_hash::file_sha256(&preset)?);
            step = "uv";
            if plan.uv_sha256 != uv {
                return Err("UV 与预设不一致，请复核模型和贴图位置".into());
            }
            report["views"] = json!(plan.views);
            report["viewSize"] = json!(plan.view_size);
            if plan.checks.is_empty() {
                report["warnings"] = json!(["未配置基准工程和区域验收"]);
            }
            Some(plan)
        } else {
            None
        };
        step = "acceptance";
        for test in plan.iter().flat_map(|p| &p.checks) {
            if test.baseline == id
                || service.request(&format!("/api/projects/{}", test.baseline), None)?["source"]
                    ["uvSha256"]
                    != uv
            {
                return Err("基准须为具有相同 UV 的独立工程".into());
            }
            let item = check::prepare(
                Some(&test.baseline),
                Some(data.clone()),
                &test.area,
                &test.rules,
                false,
            )?
            .verify(Some(&id), Some(data.clone()), Some(revision))?;
            let passed = item["passed"] == true;
            report["acceptance"].as_array_mut().unwrap().push(item);
            if !passed {
                return Err("区域验收未通过".into());
            }
        }
        step = "stage";
        let stage = output.as_deref().map(Stage::new).transpose()?;
        if let Some(skin) = plan.as_ref().and_then(|p| p.skin.as_ref()) {
            step = "skin";
            let receipt = skin::deliver(
                &service,
                &id,
                revision,
                &doc,
                skin,
                stage.as_ref().map(|s| s.0.as_path()),
                sources.as_mut(),
            )?;
            if receipt["dds"].as_u64().unwrap_or(0) == 0
                || receipt["skin"]["archiveVerified"] != stage.is_some()
            {
                return Err("战雷导出组件未返回有效校验结果".into());
            }
            report["dds"] = receipt["dds"].clone();
            report["skin"] = receipt["skin"].clone();
            if let Some(warnings) = receipt["warnings"].as_array() {
                report["warnings"]
                    .as_array_mut()
                    .unwrap()
                    .extend(warnings.iter().cloned());
            }
        }
        step = "inspection";
        let mut sheet = arachne_paint::ProofViews::open(&doc)?;
        let inventory = service.request(&format!("{root}/paint/texture-sets"), None)?;
        if inventory["revision"] != revision {
            return Err("扫描期间工程已变化".into());
        }
        let names: BTreeSet<_> = inventory["textureSets"]
            .as_array()
            .ok_or("缺少纹理集列表")?
            .iter()
            .filter(|t| t["paintable"] == true)
            .filter_map(|t| t["name"].as_str())
            .collect();
        let mut pairs = stage
            .as_ref()
            .filter(|_| scan_only)
            .map(|s| fs::File::create_new(s.0.join("seams.json")).map(io::BufWriter::new))
            .transpose()?;
        let mut sampling_warnings = Vec::new();
        let (inspection, png) = sheet.inspect_delivery(
            &doc, stage.is_some(), pairs.as_mut().map(|p|p as &mut dyn Write),
            |slot,n| {
                if !names.contains(slot) {return Ok(None);}
                let body=json!({"textureSet":slot,"revision":revision,"format":if n==4096 {"legacy"} else {"pbr8"},"resolution":n,"tileBase":true});
                service.post_preview(&id,&body).map(Some)
            },
            |slot,ids|{
                let body=json!({"revision":revision,"channel":"color","textureSet":slot,"inspectionPixels":ids});
                let value=service.request(&format!("{root}/paint/texture-export"),body.as_object().cloned());
                let colors=value.and_then(|v|Ok(serde_json::from_value::<Vec<Option<[u8;3]>>>(v)?));
                if let Err(error)=&colors {
                    sampling_warnings.push(json!(format!("{slot} 无法补采 8K，已保留低分辨率结果。{error}")));
                }
                colors
            },
        )?;
        report["warnings"]
            .as_array_mut()
            .unwrap()
            .extend(sampling_warnings);
        if let Some(mut file) = pairs {
            file.flush()?;
        }
        if let (Some(dir), Some(png)) = (&stage, png) {
            fs::write(dir.0.join("inspection.png"), png)?;
        }
        if inspection["slots"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(|r| r["baseOnly"] == true))
        {
            report["warnings"].as_array_mut().unwrap().push(json!(
                "独立 UDIM 瓦片只检查网格与基础贴图，不验收跨瓦片色差"
            ));
        }
        if inspection["unavailable"]
            .as_array()
            .is_some_and(|slots| !slots.is_empty())
        {
            report["warnings"]
                .as_array_mut()
                .unwrap()
                .push(json!("部分材质没有可用贴图，仅检查网格与文字层"));
        }
        report["inspection"] = inspection;
        if let (Some(s), Some(plan)) = (&stage, plan) {
            step = "views";
            report["unpaintedSlots"] = json!(sheet.missing());
            let directions = coatings::view_directions(&plan.views);
            fs::write(
                s.0.join("views.png"),
                sheet.delivery_png(&directions, plan.view_size as usize)?,
            )?;
            drop(sheet);
            if let Some(size) = plan.glb_size {
                step = "glb";
                let file = Output {
                    output: s.0.join("model.glb"),
                    replace: false,
                };
                delivery_cli::export(
                    Some(&id),
                    Some(data.clone()),
                    Export::Glb {
                        file,
                        size,
                        if_revision: Some(revision),
                        timeout: 600,
                    },
                )?;
                report["glbSize"] = json!(size);
            }
        }
        step = "revision";
        if service.request(&format!("{root}?fields=revision"), None)?["revision"] != revision {
            return Err("交付期间工程已变化，请重试".into());
        }
        if let Some(options) = targets {
            step = "sync";
            let folder = &stage.as_ref().ok_or("交付目录缺失")?.0;
            report["sync"] = sync::deliver(&options, folder, &report, || {
                if service.request(&format!("{root}?fields=revision"), None)?["revision"]
                    != revision
                {
                    return Err("安装前工程已变化".into());
                }
                Ok(())
            })?;
        }
        report["passed"] = json!(true);
        if let (Some(stage), Some(dest)) = (stage, output) {
            step = "publish";
            stage.publish(&dest, &mut report)?;
            report["output"] = json!(dest);
        }
        Ok(())
    })();
    if let Err(err) = result {
        report["passed"] = json!(false);
        report["failedStep"] = json!(step);
        report["error"] = json!(err.to_string());
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recipe_cannot_inject_commands_or_paths() {
        let mut plan =
            json!({"version":1,"uvSha256":"b".repeat(64),"views":["left"],"viewSize":512});
        assert!(Preset::parse(&serde_json::to_vec(&plan).unwrap()).is_ok());
        for (field, value) in [
            ("output", json!("../x")),
            ("command", json!("tool")),
            ("views", json!(["unknown"])),
            ("version", json!(2)),
            ("glbSize", json!(7)),
        ] {
            let mut invalid = plan.clone();
            invalid[field] = value;
            assert!(Preset::parse(&serde_json::to_vec(&invalid).unwrap()).is_err());
        }
        plan["views"] = json!(["left", "left"]);
        assert!(Preset::parse(&serde_json::to_vec(&plan).unwrap()).is_err());
    }

    #[test]
    fn publish_keeps_previous_delivery_and_discards_partial_files() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let dest = root.join("out");
        let mut report = json!({});
        let partial = Stage::new(&dest).unwrap();
        fs::write(partial.0.join("skin.zip"), []).unwrap();
        assert!(partial.publish(&dest, &mut report).is_err());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        let first = Stage::new(&dest).unwrap();
        let second = Stage::new(&dest).unwrap();
        fs::write(first.0.join("views.png"), b"original").unwrap();
        fs::write(second.0.join("views.png"), b"other").unwrap();
        first.publish(&dest, &mut report).unwrap();
        assert!(second.publish(&dest, &mut report).is_err());
        assert_eq!(fs::read(dest.join("views.png")).unwrap(), b"original");
        assert!(Stage::new(&dest).is_err());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }
}
