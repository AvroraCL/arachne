//! Native War Thunder delivery. Uses the same Rust codec and BLK plan as
//! the Chromove-derived web exporter, without an offscreen browser.
use super::Result;
use crate::local_workbench::Workbench;
use chromove_dds::native::{Original, Settings};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, BufReader, BufWriter, Read, Write},
    path::Path,
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

#[derive(Deserialize)]
struct Request {
    size: usize,
    flip: bool,
    alpha: u32,
    bc3: bool,
    #[serde(rename = "wtSource")]
    wt_source: bool,
    plan: Plan,
    original: Option<Model>,
}
#[derive(Deserialize)]
struct Plan {
    name: String,
    files: Vec<String>,
    groups: Vec<Group>,
    blk: String,
    maps: Value,
    warnings: Vec<String>,
    #[serde(default)]
    vehicles: Vec<Vehicle>,
    #[serde(default)]
    assets: Vec<super::fleet::Asset>,
    #[serde(rename = "installReady")]
    install_ready: Option<bool>,
}
#[derive(Deserialize, serde::Serialize)]
pub(super) struct Vehicle {
    #[serde(default, skip_serializing)]
    pub maps: Vec<super::fleet::Mapping>,
    id: String,
    blk: String,
    files: Vec<String>,
    confirmed: bool,
    pub model: Option<String>,
}
#[derive(Deserialize)]
struct Group {
    slot: String,
    files: Vec<String>,
    targets: Option<[[usize; 2]; 2]>,
    original: Option<Regions>,
    #[serde(default)]
    padding: Vec<Regions>,
}
#[derive(Deserialize)]
struct Model {
    key: String,
    sha: String,
    length: u64,
}
type Range = [usize; 2];
#[derive(Deserialize)]
struct Regions {
    images: Vec<Range>,
    meshes: Vec<(Range, Range, bool)>,
}

impl Regions {
    fn resolve<'a>(&self, model: &'a [u8]) -> Result<Original<'a>> {
        let region = |[start, len]: Range| -> Result<&[u8]> {
            model
                .get(start..start.checked_add(len).ok_or("原图范围溢出")?)
                .ok_or_else(|| "原图范围无效".into())
        };
        Ok(Original {
            meshes: self
                .meshes
                .iter()
                .map(|&(uv, idx, protected)| Ok((region(uv)?, region(idx)?, protected)))
                .collect::<Result<_>>()?,
            images: self
                .images
                .iter()
                .copied()
                .map(region)
                .collect::<Result<_>>()?,
        })
    }
}

struct Archive {
    writer: ZipWriter<BufWriter<File>>,
    entries: Vec<(String, u64)>,
}
impl Archive {
    fn create(dir: &Path) -> Result<Self> {
        Ok(Self {
            writer: ZipWriter::new(BufWriter::new(File::create_new(dir.join("skin.zip"))?)),
            entries: Vec::new(),
        })
    }
    fn add(&mut self, name: &str, bytes: &[u8]) -> Result<()> {
        if name.is_empty() || name.contains(['/', '\\', ':', '\0']) || matches!(name, "." | "..") {
            return Err("无效的涂装文件名".into());
        }
        self.writer.start_file(
            name,
            SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated)
                .compression_level(Some(6)),
        )?;
        self.writer.write_all(bytes)?;
        self.entries.push((name.to_string(), bytes.len() as u64));
        Ok(())
    }
    fn verify(self, dir: &Path) -> Result<()> {
        self.writer.finish()?.flush()?;
        let mut zip = ZipArchive::new(BufReader::new(File::open(dir.join("skin.zip"))?))?;
        if zip.len() != self.entries.len() {
            return Err("压缩包文件数量不符".into());
        }
        for (i, (name, len)) in self.entries.iter().enumerate() {
            let mut entry = zip.by_index(i)?;
            // Read through EOF so the ZIP reader verifies each CRC.
            if entry.name() != name
                || entry.size() != *len
                || io::copy(&mut entry, &mut io::sink())? != *len
            {
                return Err(format!("压缩包校验失败 {name}").into());
            }
        }
        Ok(())
    }
}

pub(super) fn deliver(
    service: &Workbench,
    id: &str,
    revision: u64,
    doc: &Value,
    skin: &Value,
    output: Option<&Path>,
    mut sources: Option<&mut super::fleet::Sources>,
) -> Result<Value> {
    let root = format!("/api/projects/{id}");
    let pad_images = skin["padding"]
        .as_bool()
        .unwrap_or(skin["size"] == "source");
    let body = serde_json::Map::from_iter([
        ("revision".into(), revision.into()),
        ("skin".into(), skin.clone()),
    ]);
    let req: Request =
        serde_json::from_value(service.post(&format!("{root}/delivery/plan"), body)?)?;
    let Request {
        size,
        flip,
        alpha,
        bc3,
        wt_source,
        mut plan,
        original,
    } = req;
    let model = if let Some(m) = original {
        if m.key.is_empty()
            || !m
                .key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err("模型缓存标识无效".into());
        }
        let bytes = service.get_bytes(
            &format!("{root}/viewport/files/model.glb?key={}", m.key),
            m.length.saturating_add(1),
        )?;
        if bytes.len() as u64 != m.length
            || arachne_paint::file_hash::digest_hex(Sha256::digest(&bytes)) != m.sha
        {
            return Err("原图模型指纹不符".into());
        }
        bytes
    } else {
        Vec::new()
    };
    let mut archive = output.map(Archive::create).transpose()?;
    let mut checks = Vec::new();
    let mut protected = Vec::new();
    let mut padded = Vec::new();
    if !plan
        .groups
        .iter()
        .flat_map(|g| &g.files)
        .chain(plan.assets.iter().map(|a| &a.file))
        .eq(&plan.files)
    {
        return Err("涂装清单顺序错误".into());
    }
    for group in &plan.groups {
        let slot = &group.slot;
        if !(1..=2).contains(&group.files.len()) {
            return Err("涂装通道数量错误".into());
        }
        let region = group
            .original
            .as_ref()
            .map(|r| r.resolve(&model))
            .transpose()?;
        if region.is_some() {
            protected.push(slot)
        }
        let padding = group
            .padding
            .iter()
            .map(|r| r.resolve(&model))
            .collect::<Result<Vec<_>>>()?;
        if !padding.is_empty() {
            padded.push(slot);
        }
        let targets = group.targets.unwrap_or([[size, size]; 2]);
        // The live compositor streams only 512, 2048 or 4096 for export.
        let size = match targets.iter().flatten().copied().max().unwrap() {
            0..=512 => 512,
            513..=2048 => 2048,
            _ => 4096,
        };
        let settings = Settings {
            targets,
            size,
            material: group.files.len() == 2,
            flip,
            alpha,
            bc3,
            wt_source,
        };
        let Some(zip) = archive.as_mut() else {
            settings.encode(None, region.as_ref(), &padding)?;
            continue;
        };
        let params = json!({"revision":revision,"textureSet":slot,"tileBase":true,"resolution":size,"format":"pbr8"});
        let encoded = service
            .stream_material(id, "live", &params, |stream| {
                settings.encode(Some(stream), region.as_ref(), &padding)
            })?
            .ok_or("DDS 编码失败")?;
        for (index, file) in group.files.iter().enumerate() {
            let color = index == 0;
            let (bytes, rgb): (&[u8], &[u8]) = if color {
                (&encoded.color, &encoded.reference)
            } else {
                (&encoded.material, &[])
            };
            let [width, height] = targets[index];
            let meta = serde_json::to_vec(
                &json!({"size":width.max(height),"width":width,"height":height,"slot":slot,"color":color,"bc3":bc3,"reference":!rgb.is_empty(),
                "source":color.then_some(&doc["source"]),"modeling":color.then_some(&doc["modeling"])}),
            )?;
            let len = u32::try_from(meta.len())?.to_le_bytes();
            let input = len
                .as_slice()
                .chain(meta.as_slice())
                .chain(rgb)
                .chain(bytes);
            let mut check =
                arachne_paint::ProofViews::verify_dds(input).map_err(|e| e.to_string())?;
            check["file"] = json!(file);
            checks.push(check);
            zip.add(file, bytes)?;
        }
    }
    let mut changed = Vec::new();
    let mut padded_images = Vec::new();
    for asset in &plan.assets {
        let (mut bytes, [width, height]) =
            asset.original(sources.as_deref_mut().ok_or("缺少专用 DDS")?)?;
        if let Some(document) = &asset.document_id {
            let params = json!({"revision":revision,"documentId":document,"pngDepth":8});
            let updated = service.stream_material(id, "image-export", &params, |stream| {
                let mut png = Vec::new();
                stream.take(96 * 1024 * 1024).read_to_end(&mut png)?;
                asset.update(&mut bytes, &png)
            })?;
            if updated {
                if pad_images {
                    super::fleet::pad(
                        sources.as_deref_mut().ok_or("缺少参考模型")?,
                        &plan.vehicles,
                        &asset.file,
                        &mut bytes,
                    )?;
                    padded_images.push(&asset.file);
                }
                changed.push(&asset.file);
                plan.warnings.push(format!(
                    "{} 已更新，请复核 N 图、Alpha 与 UV 边缘",
                    asset.file
                ));
            }
        }
        checks.push(json!({"file":asset.file,"width":width,"height":height,"document":asset.document_id,"sha256":super::fleet::digest(&bytes)}));
        if let Some(zip) = archive.as_mut() {
            zip.add(&asset.file, &bytes)?;
        }
    }
    if let (Some(mut zip), Some(dir)) = (archive, output) {
        zip.add(&format!("{}.blk", plan.name), plan.blk.as_bytes())?;
        for v in &plan.vehicles {
            zip.add(&format!("{}.blk", v.id), v.blk.as_bytes())?;
        }
        zip.verify(dir)?;
    }
    Ok(
        json!({"dds":plan.files.len(),"warnings":plan.warnings,"skin":{
            "bundle":plan.name,"size":size,"mipChecks":checks,"files":plan.files,"mappings":plan.maps,
            "vehicles":plan.vehicles,"installReady":plan.install_ready,"changedImages":changed,"paddedImages":padded_images,
            "protectedSlots":protected,"paddedSlots":padded,"normal":if wt_source{"wt"}else{"chromove"},
            "flip":flip,"alpha":alpha,"bc3":bc3,"archiveVerified":output.is_some()
        }}),
    )
}
