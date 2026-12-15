//! Convert top-left UV shapes to editable material fills with native selection masks.
use super::{check, regions, registered_scene::PaintSession, Error};
use clap::Args;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, path::PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Point = [f64; 2];
type Bounds = [f64; 4];
#[path = "draw_pattern.rs"]
mod pattern;

#[derive(Args)]
#[command(
    after_help = r##"一次提交、一次撤销。--from 数组示例（--regions regions.json 指定材质及命名区域）：
[{"region":"door","name":"底色","rect":[0,0,1,1],"color":"#172530","roughness":0.8},
 {"region":"door","name":"带","stripe":[[0.1,0.8],[0.9,0.8]],"width":0.05,"color":"#60d9c5"},
 {"region":"door","name":"切角框","color":"#dfeffe","mark":{"kind":"frame","unit":"mm","size":[80,40],"cut":6,"line":2}},
 {"region":"door","text":"A12","fit":[0.1,0.1,0.9,0.6],"tracking":4,"font":"plexMono","weight":700,"color":"#ffffff"}]
局部坐标 0..1，框为左上右下。region 也可用框。命名区域默认向内对齐 2048。文字跟随 --slot，fit 默认整区，按 GLB 表面比例适配。
刻度 ticks、网格 grid、正弦波 waveform 和阵列 array 见 studio schema draw，每组使用一个图层。
图形也支持 polygon 多边形、path 折线，点为 [x,y]，width 相对短边。color、roughness、metallic 按需填。
mark 类型 plate/frame/bands/ellipse/ring/arrow/chevron/ticks，size 为宽高。unit 默认 %（可印面优先），也可用 mm 或 4K px。
可选 align、margin、offset、rotate、flipX/Y。切角 cut、线宽 line、数量 count、间隔 gap、条纹倾角 slant。
在 mark 同级加 "pair":"x" 可按模型 X=0 镜像到对侧平面，自动修正 UV 方向，创建两个独立层。也支持 y、z。
原位改尺寸用 {"layerId":"ID","mark":{"size":[60,30]}}。替换普通单一 UV 选区时另加 convert:true 与完整 mark。
试绘用 --preview draft.png，再次试绘可加 --replace-preview。确认时改用 --confirm 确认码。
加 --check 或 --baseline BASE，并配 --count door=1 --color '#60d9c5' --text door=A12 --size both 可提交后验收。失败返回 6，保留可撤销草稿。"##
)]
pub struct Draw {
    /// 材质槽，默认取区域文件中的 material
    #[arg(long, required_unless_present = "regions")]
    slot: Option<String>,
    /// 命名区域文件
    #[arg(long)]
    regions: Option<PathBuf>,
    /// 生成目标材质槽的模型试绘图，不写入图层或历史。返回确认码
    #[arg(long, conflicts_with_all=["confirm","baseline","check"])]
    preview: Option<PathBuf>,
    /// 允许原子替换已有试绘 PNG
    #[arg(long, requires = "preview")]
    replace_preview: bool,
    /// 试绘视角，默认 left,right,hero
    #[arg(long,requires="preview",value_delimiter=',',value_parser=super::coatings::view_names())]
    views: Vec<String>,
    /// 试绘的单个视角边长，默认 512
    #[arg(long,requires="preview",value_parser=clap::value_parser!(u32).range(128..=1024))]
    tile: Option<u32>,
    /// 只提交与试绘匹配的工程、修订和绘制内容
    #[arg(long)]
    confirm: Option<String>,
    /// 直接以本次提交前的工程为基准验收
    #[arg(long, requires = "regions", conflicts_with = "baseline")]
    check: bool,
    /// 提交后对照独立基准工程验收
    #[arg(long, requires = "regions")]
    baseline: Option<String>,
    #[command(flatten)]
    rules: check::Rules,
    /// 单个 JSON 图形
    #[arg(long, required_unless_present = "from", conflicts_with = "from")]
    shape: Option<String>,
    /// 指定交付贴图边长，将每项 region 向内对齐到完整像素，避免缩图串色（例如 2048）
    #[arg(long, value_parser=clap::value_parser!(u32).range(1..=4096))]
    region_grid: Option<u32>,
    /// JSON 图形数组，单槽总计最多 128 层（包括已有图层）
    #[arg(long)]
    from: Option<PathBuf>,
    #[arg(long)]
    if_revision: Option<u64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Shape {
    name: String,
    color: Option<String>,
    roughness: Option<f64>,
    metallic: Option<f64>,
    region: Option<Bounds>,
    rect: Option<Bounds>,
    stripe: Option<[Point; 2]>,
    polygon: Option<Vec<Point>>,
    path: Option<Vec<Point>>,
    grid: Option<pattern::Grid>,
    ticks: Option<pattern::Ticks>,
    waveform: Option<pattern::Wave>,
    array: Option<pattern::Array>,
    width: Option<f64>,
}

pub fn valid_bounds([x, y, r, b]: Bounds) -> bool {
    [x, y, r, b].iter().all(|n| (0.0..=1.0).contains(n))
        && r - x >= 1. / 4096.
        && b - y >= 1. / 4096.
}

fn bounds(points: &[Point]) -> Bounds {
    points
        .iter()
        .fold([1., 1., 0., 0.], |[l, t, r, b], &[x, y]| {
            [l.min(x), t.min(y), r.max(x), b.max(y)]
        })
}

// Each segment becomes a square-ended band. Consecutive segments share a
// bevel at each bend. Store the union as one multi-region UV selection.
fn bands(points: &[Point], width: f64) -> Result<Vec<Vec<Point>>> {
    if !(2..=23).contains(&points.len()) || !(0.0..=1.0).contains(&width) || width == 0. {
        return Err("path 需 2–23 个点，width 应在 (0,1]".into());
    }
    let mut rings = Vec::new();
    let mut last: Option<(f64, f64)> = None;
    for pair in points.windows(2) {
        let [x, y] = pair[0];
        let [u, v] = pair[1];
        let len = (u - x).hypot(v - y);
        if len == 0. {
            return Err("stripe/path 相邻点不能重合".into());
        }
        let a = (y - v) * width / (2. * len);
        let b = (u - x) * width / (2. * len);
        if let Some((c, d)) = last {
            if (a * d - b * c).abs() > 1e-15 {
                for sign in [-1., 1.] {
                    rings.push(vec![
                        [x, y],
                        [x + c * sign, y + d * sign],
                        [x + a * sign, y + b * sign],
                    ]);
                }
            }
        }
        rings.push(vec![
            [x + a, y + b],
            [u + a, v + b],
            [u - a, v - b],
            [x - a, y - b],
        ]);
        last = Some((a, b));
    }
    Ok(rings)
}

pub(super) fn fill_patch(
    name: &str,
    color: Option<&str>,
    roughness: Option<f64>,
    metallic: Option<f64>,
) -> Result<Value> {
    let name = name.trim();
    if name.is_empty() || name.encode_utf16().count() > 100 {
        return Err("name 需 1–100 个字符".into());
    }
    if color.is_none() && roughness.is_none() && metallic.is_none() {
        return Err("至少提供 color、roughness 或 metallic".into());
    }
    if color.is_some_and(|s| !super::media_cli::rgb(s)) {
        return Err("color 应为 #RRGGBB".into());
    }
    for (key, value) in [("roughness", roughness), ("metallic", metallic)] {
        if value.is_some_and(|n| !(0.0..=1.0).contains(&n)) {
            return Err(format!("{key} 应在 0..1").into());
        }
    }
    let patch = json!({"name":name,"maskEnabled":true,"maskBase":0,
            "channels":{"color":color.is_some(),"roughness":roughness.is_some(),"metallic":metallic.is_some()},
            "values":{"color":color.unwrap_or("#ffffff"),"roughness":roughness.unwrap_or(0.5),"metallic":metallic.unwrap_or(0.)}});
    Ok(patch)
}

impl Shape {
    fn operation(self, slot: &str, grid: Option<u32>) -> Result<(Value, Bounds)> {
        let patch = fill_patch(
            &self.name,
            self.color.as_deref(),
            self.roughness,
            self.metallic,
        )?;
        let [l, t, r, b] = regions::frame(self.region, grid)?;
        let map = |[x, y]: Point| [l + x * (r - l), t + y * (b - t)];
        if self.width.is_some_and(|w| !(0.0..=1.0).contains(&w)) {
            return Err("width 应在 (0,1]".into());
        }
        let width = self.width.unwrap_or(0.) * (r - l).min(b - t);
        let mut rings = Vec::new();
        let patterned = self.ticks.is_some() || self.grid.is_some() || self.waveform.is_some();
        let mut rect = match (self.rect, self.polygon, self.stripe, self.path, self.width) {
            (None, None, None, None, _) if patterned => {
                rings = pattern::pattern(self.ticks, self.grid, self.waveform, width, map)?;
                bounds(&rings.iter().flatten().copied().collect::<Vec<_>>())
            }
            _ if patterned => return Err("刻度、网格、波形不能与其他图形混用".into()),
            (Some(rect), None, None, None, None) => {
                let [x, y, u, v] = rect;
                let [x, y] = map([x, y]);
                let [u, v] = map([u, v]);
                [x, y, u, v]
            }
            (None, poly, stripe, path, w) => {
                match (poly, stripe, path, w) {
                    (Some(points), None, None, None) if (3..=256).contains(&points.len()) => {
                        let points: Vec<_> = points.into_iter().map(map).collect();
                        let area: f64 = points
                            .iter()
                            .zip(points.iter().cycle().skip(1))
                            .map(|(a, b)| a[0] * b[1] - a[1] * b[0])
                            .sum();
                        if area.abs() < 1e-15 {
                            return Err("polygon 面积为零".into());
                        }
                        rings.push(points);
                    }
                    (None, Some(pair), None, Some(_)) => rings = bands(&pair.map(map), width)?,
                    (None, None, Some(points), Some(_)) => {
                        rings = bands(&points.into_iter().map(map).collect::<Vec<_>>(), width)?
                    }
                    _ => return Err("polygon 为 3–256 点，stripe 和 path 还需 width".into()),
                }
                bounds(&rings.iter().flatten().copied().collect::<Vec<_>>())
            }
            _ => return Err("rect、stripe、polygon、path 只能选一项，rect 不含 width".into()),
        };
        if let Some(array) = self.array {
            if rings.is_empty() {
                let [x, y, u, v] = rect;
                if !valid_bounds(rect) {
                    return Err("阵列的原始矩形无效".into());
                }
                rings.push(vec![[x, y], [u, y], [u, v], [x, v]]);
            }
            rings = array.repeat(rings, [r - l, b - t])?;
            rect = bounds(&rings.iter().flatten().copied().collect::<Vec<_>>());
        }
        let [x, y, u, v] = rect;
        if !valid_bounds(rect) || x < l - 1e-12 || y < t - 1e-12 || u > r + 1e-12 || v > b + 1e-12 {
            return Err("图形超出 region 或宽高不足 1/4096，请检查坐标与 width".into());
        }
        // UV mask commands use the same top-left convention as glTF textures.
        let mut stroke = json!({"uv":true,"rect":rect,"value":1,"opacity":1});

        if rings.len() == 1 {
            stroke["polygon"] = json!(rings[0]);
        } else if !rings.is_empty() {
            stroke["regions"] = json!(rings.into_iter().map(|ring| [ring]).collect::<Vec<_>>());
        }
        Ok((
            json!({"op":"textureSet","name":slot,"edit":{"op":"addMasked","kind":"fill","patch":patch,"stroke":stroke}}),
            rect,
        ))
    }
}

pub(super) fn operation(
    mut item: Value,
    slot: &str,
    map: Option<&regions::Regions>,
    grid: Option<u32>,
    ruler: Option<&mut super::layout::Ruler>,
) -> Result<(Value, Bounds, Value)> {
    let mut grid = grid;
    if let Some(name) = item["region"].as_str() {
        let bounds = map.ok_or("命名 region 需要 --regions")?.get(name)?;
        item["region"] = json!(bounds);
        grid = grid.or(Some(2048));
    }
    if item.get("mark").is_some() {
        return ruler.ok_or("缺少表面标尺")?.operation(item, slot, grid);
    }
    if item.get("text").is_none() {
        let (op, rect) = serde_json::from_value::<Shape>(item)?.operation(slot, grid)?;
        return Ok((op, rect, Value::Null));
    }
    let obj = item.as_object_mut().ok_or("需要 JSON 对象")?;
    let region = obj
        .remove("region")
        .map(serde_json::from_value)
        .transpose()?;
    let frame = regions::frame(region, grid)?;
    let local = obj
        .remove("fit")
        .map(serde_json::from_value)
        .transpose()?
        .unwrap_or([0., 0., 1., 1.]);
    let placement = regions::placement(frame, local)?;
    let name = obj.remove("name");
    if name.as_ref().is_some_and(|v| {
        v.as_str()
            .is_none_or(|s| s.trim().is_empty() || s.encode_utf16().count() > 100)
    }) {
        return Err("文字层名称需 1–100 个字符".into());
    }
    let content = obj
        .remove("text")
        .filter(|v| v.as_str().is_some_and(|s| !s.trim().is_empty()))
        .ok_or("text 需非空字符串")?;
    if let Some(k) = obj.keys().find(|k| {
        !matches!(
            k.as_str(),
            "color" | "font" | "fontSize" | "weight" | "tracking" | "leading" | "align"
        )
    }) {
        return Err(format!("未知文字参数 {k}").into());
    }
    obj.insert("content".into(), content);
    Ok((
        json!({"op":"fittedText","slot":slot,"name":name,"placement":placement,"text":item}),
        frame,
        Value::Null,
    ))
}

// No server-side draft or persistent scratch project. Bind a confirmation to
// the resolved operations (including UV frames) and the locked project revision.
fn confirmation(id: &str, revision: u64, operations: &[Value]) -> Result<String> {
    let hash = Sha256::digest(serde_json::to_vec(&("draw-v2", id, revision, operations))?);
    Ok(arachne_paint::file_hash::digest_hex(&hash[..16]))
}

pub fn run(project: Option<&str>, data: Option<PathBuf>, args: Draw) -> Result<Value> {
    let entries: Vec<Value> = if let Some(path) = args.from {
        serde_json::from_slice(&fs::read(path)?)
            .map_err(|e| Error::new("usage", format!("--from 需要 JSON 数组：{e}")))?
    } else {
        vec![serde_json::from_str(args.shape.as_deref().unwrap_or(""))
            .map_err(|e| Error::new("usage", format!("--shape 需要 JSON 对象：{e}")))?]
    };
    let map = args
        .regions
        .as_deref()
        .map(regions::Regions::load)
        .transpose()?;
    let slot = args
        .slot
        .as_deref()
        .or_else(|| map.as_ref().map(|m| m.material.as_str()))
        .unwrap_or_default();
    if map.as_ref().is_some_and(|m| m.material != slot) {
        return Err(Error::new("usage", "区域文件与目标材质槽不一致").into());
    }
    if !(1..=arachne_paint::LAYER_LIMIT).contains(&entries.len()) || slot.trim().is_empty() {
        return Err(Error::new("usage", "请提供材质槽和 1–128 个图形").into());
    }
    let check = match (&args.baseline, &map) {
        (_, Some(map)) if args.check => Some(check::prepare(
            project,
            data.clone(),
            map,
            &args.rules,
            true,
        )?),
        (Some(base), Some(map)) => Some(check::prepare(
            Some(base),
            data.clone(),
            map,
            &args.rules,
            false,
        )?),
        _ if args.rules.specified() => {
            return Err(Error::new(
                "usage",
                "提交时验收需 --regions 及 --check 或 --baseline，试绘时请去掉验收参数",
            )
            .into())
        }
        _ => None,
    };
    let session = PaintSession::open(project, data.clone(), args.if_revision)?;
    if let Some(c) = &check {
        c.validate_target(&session)?;
    }
    let mut ruler = entries
        .iter()
        .any(|entry| entry.get("mark").is_some())
        .then(|| super::layout::Ruler::open(&session))
        .transpose()?;
    let mut operations = vec![];
    let mut boxes = vec![];
    let mut added = 0;
    for (i, mut item) in entries.into_iter().enumerate() {
        let fail = |e: Box<dyn std::error::Error>| {
            Error::new("usage", format!("图形 #{}: {e}（见 draw --help）", i + 1))
        };
        let pair = item.as_object_mut().and_then(|obj| obj.remove("pair"));
        if pair.is_some() && (item.get("mark").is_none() || item.get("layerId").is_some()) {
            return Err(fail("pair 仅用于新建 mark 图形".into()).into());
        }
        let (op, rect, details) =
            operation(item, slot, map.as_ref(), args.region_grid, ruler.as_mut()).map_err(fail)?;
        let second = if let Some(pair) = pair {
            let axis = pair
                .as_str()
                .ok_or_else(|| fail("pair 应为 x、y 或 z".into()))?;
            Some(
                ruler
                    .as_mut()
                    .unwrap()
                    .mirror(slot, &op, axis)
                    .map_err(fail)?,
            )
        } else {
            None
        };
        let edited = op["edit"]["op"] == "updateMark";
        if !edited {
            added += 1;
        }
        operations.push(op);
        boxes.push((rect, details, edited));
        if let Some((op, rect, details)) = second {
            added += 1;
            operations.push(op);
            boxes.push((rect, details, false));
        }
    }
    if operations.len() > arachne_paint::LAYER_LIMIT {
        return Err(Error::new("usage", "含镜像在内每批最多 128 个图形").into());
    }
    drop(ruler);
    if args.preview.is_some() || args.confirm.is_some() {
        let token = confirmation(&session.id, session.revision, &operations)?;
        if args.confirm.as_ref().is_some_and(|v| v != &token) {
            return Err(Error::new(
                "conflict",
                "确认码不匹配，工程修订或绘制内容可能已变，请重新试绘",
            )
            .into());
        }
        if let Some(output) = args.preview {
            session.ensure_capacity(Some(slot), added)?;
            let views = if args.views.is_empty() {
                vec!["left".into(), "right".into(), "hero".into()]
            } else {
                args.views
            };
            let proof = super::coatings::View::draft(output, views, args.tile.unwrap_or(512));
            let mut receipt = super::coatings::render_sheet(
                &session,
                proof,
                Some((slot, &operations)),
                args.replace_preview,
            )?;
            receipt["project"] = json!(session.id);
            receipt["confirm"] = json!(token);
            receipt["committed"] = json!(false);
            receipt["layerCount"] = json!(operations.len());
            if boxes.iter().any(|(_, plan, _)| !plan.is_null()) {
                receipt["placements"] =
                    json!(boxes.iter().map(|(_, plan, _)| plan).collect::<Vec<_>>());
            }
            return Ok(receipt);
        }
    }
    session.ensure_capacity(Some(slot), added)?;
    let result = session.submit(
        "commands",
        serde_json::Map::from_iter([("operations".into(), Value::Array(operations))]),
    )?;
    let layers = result["createdLayers"]
        .as_array()
        .filter(|l| l.len() == boxes.len())
        .ok_or("缺少绘制图层回执")?;
    let rows: Vec<_> = layers
        .iter()
        .zip(boxes)
        .map(|(layer,(rect,plan,edited))|{
            let mut row=json!({"id":layer["id"],"name":layer["name"],"bounds":layer.get("bounds").cloned().unwrap_or_else(||json!(rect))});
            if !plan.is_null(){row["layout"]=plan;}
            if edited{row["updated"]=json!(true);}
            row
        })
        .collect();
    let id = session.id.clone();
    drop(session);
    let mut receipt = json!({"project":id,"revision":result["revision"],"slot":slot,"drawn":rows});
    if args.confirm.is_some() {
        receipt["confirmed"] = json!(true);
    }
    if let Some(check) = check {
        let report = check
            .verify(Some(&id), data, result["revision"].as_u64())
            .map_err(|e| {
                Error::new(
                    "verification",
                    format!("绘制已提交，验收未完成，请勿重复绘制：{e}"),
                )
            })?;
        receipt["passed"] = report["passed"].clone();
        receipt["reports"] = report
            .get("reports")
            .cloned()
            .unwrap_or_else(|| json!([report]));
    }
    Ok(receipt)
}
