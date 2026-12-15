//! Inspect UV panels and resolve editable markings in the same revision that
//! will be previewed or saved. A recipe never supplies its own model scale.
use super::{
    media_cli,
    regions::{self, Bounds, Regions},
    registered_scene::PaintSession,
    Error,
};
use arachne_paint::{marking, ProofViews};
use clap::Args;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    path::PathBuf,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Args)]
#[command(
    after_help = "测量基于 GLB 模型的实际尺寸。mm 为空表示无法保证换算精度。--islands 的 JSON 可直接保存作 draw 的 --regions 文件。"
)]
pub struct Layout {
    /// 默认取命名区域文件的材质或工程主材质
    #[arg(long)]
    slot: Option<String>,
    /// 一次测量命名区域文件中的多个区域
    #[arg(long, conflicts_with = "islands")]
    regions: Option<PathBuf>,
    /// 区域名或左,上,右,下（归一化 UV），可重复
    #[arg(long, conflicts_with = "islands")]
    region: Vec<String>,
    /// 列出可用 UV 岛，默认取面积最大的 20 块
    #[arg(long)]
    islands: bool,
    /// 按物体名称筛选（原名或大纲显示名）
    #[arg(long, requires = "islands")]
    object: Option<String>,
    #[arg(long,requires="islands",default_value_t=20,value_parser=clap::value_parser!(u32).range(1..=128))]
    limit: u32,
    /// 与 draw 一致，命名区域默认向内对齐 2048
    #[arg(long,conflicts_with="islands",value_parser=clap::value_parser!(u32).range(1..=4096))]
    region_grid: Option<u32>,
}
pub fn run(project: Option<&str>, data: Option<PathBuf>, args: Layout) -> Result<Value> {
    let map = args.regions.as_deref().map(Regions::load).transpose()?;
    let session = PaintSession::open(project, data, None)?;
    let doc = session.document()?;
    let slot = args
        .slot
        .as_deref()
        .or_else(|| map.as_ref().map(|m| m.material.as_str()))
        .or_else(|| doc["source"]["material"].as_str())
        .ok_or("缺少主材质槽")?;
    if map.as_ref().is_some_and(|m| m.material != slot) {
        return Err(Error::new("usage", "区域文件与目标材质槽不一致").into());
    }
    let view = ProofViews::open(&doc)?;
    let mut panels = BTreeMap::<String, Bounds>::new();
    let mut out = json!({"project":session.id,"revision":session.revision,"material":slot});
    if args.islands || (map.is_none() && args.region.is_empty()) {
        let info = view.panels(slot, &[], 512)?;
        let mut names = BTreeMap::new();
        let filter = args.object.as_deref().unwrap_or("").to_lowercase();
        for (index, island) in info["islands"].as_array().unwrap().iter().enumerate() {
            let raw = island["name"].as_str().unwrap_or("UV");
            let name = doc["paint"]["objectNames"][raw].as_str().unwrap_or(raw);
            if !raw.to_lowercase().contains(&filter) && !name.to_lowercase().contains(&filter) {
                continue;
            }
            let key = format!("{}-{:03}", raw, index + 1);
            panels.insert(
                key.clone(),
                serde_json::from_value(island["region"].clone())?,
            );
            names.insert(key, json!({"name":name,"faces":island["faces"]}));
            if panels.len() >= args.limit as usize {
                break;
            }
        }
        out["islandCount"] = info["islandCount"].clone();
        out["islands"] = json!(names);
    } else if args.region.is_empty() {
        for (name, &rect) in &map.as_ref().unwrap().regions {
            panels.insert(
                name.clone(),
                regions::frame(Some(rect), args.region_grid.or(Some(2048)))?,
            );
        }
    } else {
        for (i, item) in args.region.iter().enumerate() {
            let (name, rect, grid) =
                if let Some(rect) = map.as_ref().and_then(|m| m.regions.get(item)) {
                    (item.clone(), *rect, args.region_grid.or(Some(2048)))
                } else {
                    (
                        format!("UV-{:03}", i + 1),
                        media_cli::parse_box(item)?,
                        args.region_grid,
                    )
                };
            panels.insert(name, regions::frame(Some(rect), grid)?);
        }
    }
    let rects: Vec<_> = panels.values().copied().collect();
    let info = view.panels(slot, &rects, 0)?;
    let measurements: BTreeMap<_, _> = panels
        .keys()
        .zip(info["regions"].as_array().unwrap())
        .map(|(key, entry)| {
            let mut item = entry.clone();
            item.as_object_mut().unwrap().remove("region");
            // Keep legacy Z-up values for pairing and existing --regions files.
            let world = |v: &Value| json!([v[0], v[2], -v[1].as_f64().unwrap()]);
            if entry["shape"] == "disk" {
                item["mm"] = entry["diameterMm"].clone();
                item["reason"] = Value::Null;
            }
            if entry["centerMm"].is_array() {
                item["world"] = json!({"centerMm":world(&entry["centerMm"]),
                    "normal":world(&entry["normal"]),
                    "axes":[world(&entry["axes"][0]),world(&entry["axes"][1])]});
            }
            (key, item)
        })
        .collect();
    out["coordinates"] = json!({"world":"Y-up, front +Z","legacy":"Z-up [x,y,z] -> world [x,z,-y]",
        "uv":"top-left, +U right, +V down","clock":"local angle = twelveDeg + clockwiseSign * degrees from 12; right=0, down=90",
        "disk":"mm = diameters, not a printable rectangle"});
    out["panels"] = json!(measurements);
    out["regions"] = json!(panels);
    Ok(out)
}

pub(super) struct Ruler {
    doc: Value,
    view: Option<ProofViews>,
    measures: Vec<(Bounds, Value)>,
    pairs: Vec<(Bounds, String, Value)>,
    edits: HashSet<String>,
}
impl Ruler {
    pub fn open(session: &PaintSession) -> Result<Self> {
        let doc = session.document()?;
        let view = (doc["source"]["format"] == "glb")
            .then(|| ProofViews::open(&doc))
            .transpose()?;
        Ok(Self {
            doc,
            view,
            measures: Vec::new(),
            pairs: Vec::new(),
            edits: HashSet::new(),
        })
    }
    fn measure(&mut self, slot: &str, region: Bounds) -> Result<Value> {
        if let Some((_, m)) = self.measures.iter().find(|(r, _)| *r == region) {
            return Ok(m.clone());
        }
        let metric = match self.view.as_ref() {
            Some(view) => view.panels(slot, &[region], 0)?["regions"][0].clone(),
            None => json!({"region":region,"reason":"no_model"}),
        };
        self.measures.push((region, metric.clone()));
        Ok(metric)
    }
    pub fn mirror(&mut self, slot: &str, op: &Value, axis: &str) -> Result<(Value, Bounds, Value)> {
        let from = &op["edit"]["stroke"]["marking"];
        if op["edit"]["op"] != "addMasked" || !from["mm"].is_array() {
            return Err("pair 只适用于在可测量的平面上新建的 mm 或 % 图形".into());
        }
        let region: Bounds = serde_json::from_value(from["region"].clone())?;
        let target = if let Some((_, _, v)) = self
            .pairs
            .iter()
            .find(|(r, a, _)| *r == region && a == axis)
        {
            v.clone()
        } else {
            let measurement = self.measure(slot, region)?;
            let found = self.view.as_ref().ok_or("镜像需要 GLB 模型")?.opposite(
                slot,
                &measurement,
                axis,
            )?;
            if found.is_null() {
                return Err(format!(
                    "找不到关于 {}=0 对称的同材质平面，请手动指定另一区域",
                    axis.to_uppercase()
                )
                .into());
            }
            self.pairs.push((region, axis.into(), found.clone()));
            found
        };
        let mut mirrored = op.clone();
        let mut mark = from["mark"].clone();
        for key in ["flipX", "flipY"] {
            if target[key] == true {
                mark[key] = json!(mark[key] != true);
            }
        }
        let name = op["edit"]["patch"]["name"].as_str().ok_or("缺少图形名称")?;
        let mut prefix = name.to_owned();
        let suffix = " · 对侧";
        while prefix.encode_utf16().count() + suffix.encode_utf16().count() > 100 {
            prefix.pop();
        }
        mirrored["edit"]["patch"]["name"] = json!(prefix + suffix);
        let (rect, mut plan) = place(&mut mirrored["edit"], &target, mark)?;
        plan["pair"] = json!(axis);
        Ok((mirrored, rect, plan))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Definition {
    name: Option<String>,
    layer_id: Option<String>,
    #[serde(default)]
    convert: bool,
    region: Option<Bounds>,
    mark: Value,
    color: Option<String>,
    metallic: Option<f64>,
    roughness: Option<f64>,
}

impl Ruler {
    pub fn operation(
        &mut self,
        raw: Value,
        slot: &str,
        grid: Option<u32>,
    ) -> Result<(Value, Bounds, Value)> {
        let Definition {
            name,
            layer_id,
            convert,
            region,
            mut mark,
            color,
            metallic,
            roughness,
        } = serde_json::from_value(raw)?;
        if mark.as_object().is_none_or(|v| v.is_empty()) {
            return Err("mark 需为包含图形参数的对象".into());
        }
        let paint = &self.doc["paint"];
        let mut area = region;
        let mut previous_mm = false;
        let mut edit = if let Some(id) = layer_id {
            if !self.edits.insert(id.clone()) {
                return Err("同一批不能重复修改一个图形层".into());
            }
            let stack = if self.doc["source"]["material"] == slot {
                paint
            } else {
                &paint["textureSets"][slot]
            };
            let layer = stack["layers"]
                .as_array()
                .and_then(|arr| arr.iter().find(|l| l["id"] == id && l["kind"] == "fill"))
                .ok_or("找不到目标填充层，请检查材质槽和 layerId")?;
            let first = &layer["maskStrokes"][0];
            let previous = &first["marking"];
            let original = if convert {
                if !previous.is_null() {
                    return Err("编辑已有图形时请去掉 convert".into());
                }
                &first["rect"]
            } else {
                let Some(mut old) = previous["mark"].as_object().cloned() else {
                    return Err("目标不是参数化图形，若要替换单一 UV 选区需 convert:true".into());
                };
                previous_mm = previous["mm"].is_array() && previous["mark"]["unit"] != "px";
                if mark
                    .get("kind")
                    .is_none_or(|kind| *kind == previous["mark"]["kind"])
                {
                    old.extend(mark.as_object_mut().unwrap().clone());
                    mark = Value::Object(old);
                }
                &previous["region"]
            };
            if area.is_none() {
                area = Some(
                    serde_json::from_value(original.clone())
                        .map_err(|_| "原图层没有可转换的 UV 区域")?,
                );
            }
            let mut patch = json!({});
            if let Some(title) = name {
                patch["name"] = json!(title.trim());
            }
            for (key, value) in [
                ("color", json!(color)),
                ("metallic", json!(metallic)),
                ("roughness", json!(roughness)),
            ] {
                if value.is_null() {
                    continue;
                }
                if layer["channels"][key] != true {
                    return Err(format!("目标图层未启用 {key} 通道").into());
                }
                patch["values"][key] = value;
            }
            let mut edit = json!({"op":"updateMark","id":id,"convert":convert});
            if !patch.as_object().unwrap().is_empty() {
                edit["patch"] = patch;
            }
            edit
        } else {
            if convert {
                return Err("转换图形需要 layerId".into());
            }
            let patch = super::draw::fill_patch(
                name.as_deref().unwrap_or(""),
                color.as_deref(),
                roughness,
                metallic,
            )?;
            json!({"op":"addMasked","kind":"fill","patch":patch})
        };
        let frame = regions::frame(area, grid)?;
        let m = self.measure(slot, frame)?;
        if previous_mm && mark["unit"] != "px" && !m["mm"].is_array() {
            return Err("当前表面不支持原毫米标尺，请指定新的平整区域或显式使用 px".into());
        }
        let (rect, plan) = place(&mut edit, &m, mark)?;
        Ok((
            json!({"op":"textureSet","name":slot,"edit":edit}),
            rect,
            plan,
        ))
    }
}

fn place(edit: &mut Value, m: &Value, mark: Value) -> Result<(Bounds, Value)> {
    let mut request = json!({"region":m["region"],"mark":mark});
    if m["mm"].is_array() && request["mark"]["unit"] != "px" {
        request["mm"] = m["mm"].clone();
        if let Some(surface) = m.get("surface") {
            request["surface"] = surface.clone();
        }
    }
    let mut plan = marking::layout(&request)?;
    let rect = serde_json::from_value(plan["stroke"]["rect"].clone())?;
    let details = plan.as_object_mut().unwrap();
    edit["stroke"] = details.remove("stroke").unwrap();
    details.remove("paper");
    details.remove("design");
    if m["reason"].is_string() && request["mark"]["unit"] != "px" {
        details.insert("fallback".to_owned(), m["reason"].clone());
    }
    Ok((rect, plan))
}
