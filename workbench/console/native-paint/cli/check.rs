//! Read-only acceptance against another registered project, at delivery resolution.
use super::regions::Regions;
use super::{media_cli::rgb, registered_scene::PaintSession, Error};
use arachne_paint::layer_geometry;
use clap::Args;
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Rect = [usize; 4];
const PACK: usize = 15;
const SOURCE: usize = 4096;

#[derive(Args)]
#[command(
    after_help = r##"区域文件示例 {"material":"Shell","regions":{"door":[0.1,0.2,0.6,0.5]}}
示例 check --project ID --baseline ORIGINAL_ID --regions regions.json --color '#60d9c5' --count door=2 --text door=V-53
区域外颜色与 PBR、全图自发光允许 1 级差异。基准区域已有文字时检查左边、下边与高度。
验收未通过仍输出报告，退出码 6。"##
)]
pub struct Check {
    /// 基准工程 ID，先用 project open 打开
    #[arg(long)]
    baseline: String,
    #[arg(long)]
    regions: PathBuf,
    #[command(flatten)]
    rules: Rules,
}

#[derive(Args, Default, serde::Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Rules {
    /// 只允许指定区域变化，默认允许区域文件中的所有区域
    #[arg(long, value_delimiter = ',')]
    only: Vec<String>,
    /// 色块颜色 #RRGGBB
    #[arg(long, requires = "count")]
    color: Option<String>,
    /// 区域名=色块数，可重复
    #[arg(long, requires = "color")]
    count: Vec<String>,
    /// 区域名=文字，可重复。每个指定区域须有一个可见可编辑的正向文字层
    #[arg(long)]
    text: Vec<String>,
    /// 交付尺寸，默认 2048，both 同时检查 2K 和 4K
    #[arg(long,value_parser=["2048","4096","both"])]
    size: Option<String>,
    #[arg(skip)]
    aspect: BTreeMap<String, [f64; 2]>,
    #[arg(skip)]
    seams: BTreeMap<String, Seam>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Seam {
    a: [f64; 4],
    b: [f64; 4],
    max_delta: u8,
}
impl Seam {
    fn valid(&self) -> bool {
        [self.a, self.b]
            .iter()
            .all(|line| line.iter().all(|x| (0.0..=1.0).contains(x)) && line[..2] != line[2..])
    }
    // Sample corresponding points on two user-specified paths just inside the UV islands.
    fn delta(&self, frame: &Frame) -> u8 {
        let n = frame.side;
        let pixel = |[x, y, u, v]: [f64; 4], t: f64| {
            let ix = |p: f64| ((p * n as f64) as usize).min(n - 1);
            (ix(y + (v - y) * t) * n + ix(x + (u - x) * t)) * PACK
        };
        let mut worst = 0;
        for i in 0..=n {
            let t = i as f64 / n as f64;
            let (a, b) = (pixel(self.a, t), pixel(self.b, t));
            for c in 0..3 {
                worst = worst.max(frame.packed[a + c].abs_diff(frame.packed[b + c]));
            }
        }
        worst
    }
}

fn usage(s: impl Into<String>) -> Error {
    Error::new("usage", s)
}

fn color(s: &str) -> Result<[u8; 3]> {
    if !rgb(s) {
        return Err(usage("颜色须为 #RRGGBB").into());
    }
    let [_, r, g, b] = u32::from_str_radix(&s[1..], 16)?.to_be_bytes();
    Ok([r, g, b])
}
fn pairs<'a>(args: &'a [String], regions: &Regions) -> Result<BTreeMap<&'a str, &'a str>> {
    let mut map = BTreeMap::new();
    for arg in args {
        let (key, value) = arg.split_once('=').ok_or_else(|| usage("需要 区域名=值"))?;
        if !regions.regions.contains_key(key)
            || value.is_empty()
            || map.insert(key, value).is_some()
        {
            return Err(usage(format!("区域不存在、重复或缺少值 {arg}")).into());
        }
    }
    Ok(map)
}

fn pixels(bounds: [f64; 4], side: usize) -> Rect {
    bounds.map(|v| (v * side as f64).round_ties_even().clamp(0., side as f64) as usize)
}

// Match two separable BOX passes, including rounding after each pass.
fn half(frame: &[u8], side: usize) -> Vec<u8> {
    let avg = |a: u8, b: u8| (u16::from(a) + u16::from(b)).div_ceil(2) as u8;
    let mut out = Vec::with_capacity(frame.len() / 4);
    for lines in frame.chunks_exact(2 * side * PACK) {
        let (a, b) = lines.split_at(side * PACK);
        for x in (0..side * PACK).step_by(PACK * 2) {
            for k in x..x + PACK {
                out.push(avg(avg(a[k], a[k + PACK]), avg(b[k], b[k + PACK])));
            }
        }
    }
    out
}

struct Frame {
    id: String,
    revision: u64,
    side: usize,
    packed: Vec<u8>,
    paint: Value,
    primary: bool,
    surface: Option<arachne_paint::ProofViews>,
}
impl Frame {
    fn read(
        id: Option<&str>,
        data: Option<PathBuf>,
        slot: &str,
        side: usize,
        measure: bool,
    ) -> Result<Self> {
        let session = PaintSession::open(id, data, None)?;
        let mut doc = session.document()?;
        let surface = measure
            .then(|| arachne_paint::ProofViews::open(&doc))
            .transpose()?;
        let mut packed = None;
        session.previews(&[slot.into()], SOURCE as u32, |_, frame| {
            if frame.len() != SOURCE * SOURCE * PACK {
                return Err("预览像素不完整".into());
            }
            packed = Some(if side == SOURCE {
                frame.to_vec()
            } else {
                half(frame, SOURCE)
            });
            Ok(())
        })?;
        Ok(Self {
            id: session.id,
            revision: session.revision,
            packed: packed.ok_or("缺少预览")?,
            side,
            paint: doc["paint"].take(),
            surface,
            primary: doc["source"]["material"] == slot,
        })
    }
    fn near(&self, x: usize, y: usize, ink: [u8; 3], delta: u8) -> bool {
        let i = (y * self.side + x) * PACK;
        self.packed[i..i + 3]
            .iter()
            .zip(ink)
            .all(|(&v, c)| v.abs_diff(c) <= delta)
    }
    // Eight connected interiors, ignoring isolated antialias pixels.
    fn patches(&self, [l, t, r, b]: Rect, ink: [u8; 3]) -> usize {
        let (w, h) = (r - l, b - t);
        let mut hit = vec![false; w * h];
        for y in 0..h {
            for x in 0..w {
                hit[y * w + x] = self.near(x + l, y + t, ink, 2);
            }
        }
        let mut queue = Vec::new();
        let mut count = 0;
        for start in 0..hit.len() {
            if !std::mem::take(&mut hit[start]) {
                continue;
            }
            queue.push(start);
            let mut area = 0;
            while let Some(idx) = queue.pop() {
                area += 1;
                let (x, y) = (idx % w, idx / w);
                for j in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                    for i in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                        if std::mem::take(&mut hit[j * w + i]) {
                            queue.push(j * w + i);
                        }
                    }
                }
            }
            count += usize::from(area >= 4);
        }
        count
    }

    fn labels(&self, slot: &str, [l, t, r, b]: Rect) -> Vec<(&Value, Option<Rect>)> {
        let stack = if self.primary {
            &self.paint
        } else {
            &self.paint["textureSets"][slot]
        };
        let mut found = Vec::new();
        for layer in stack["layers"].as_array().into_iter().flatten() {
            if !layer["text"].is_object() {
                continue;
            }
            let Some(rect) = layer_geometry::bounds(layer, &self.paint["assets"]) else {
                continue;
            };
            let [x, y, u, v] = pixels(rect, self.side);
            if !(l..r).contains(&((x + u) / 2)) || !(t..b).contains(&((y + v) / 2)) {
                continue;
            }
            let ink = layer["text"]["color"].as_str().and_then(|s| color(s).ok());
            let bounds = ink.and_then(|c| {
                let mut a = [u, v, x, y];
                for j in y..v {
                    for i in x..u {
                        if self.near(i, j, c, 32) {
                            a = [a[0].min(i), a[1].min(j), a[2].max(i + 1), a[3].max(j + 1)];
                        }
                    }
                }
                (a[0] < a[2] && a[1] < a[3] && a[0] >= l && a[1] >= t && a[2] <= r && a[3] <= b)
                    .then_some(a)
            });
            found.push((layer, bounds));
        }
        found
    }
}

fn protected(before: &Frame, after: &Frame, allowed: &[Rect]) -> (usize, Value) {
    let mut mask = vec![false; after.side * after.side];
    for &[l, t, r, b] in allowed {
        for j in t..b {
            mask[j * after.side + l..j * after.side + r].fill(true);
        }
    }
    let mut changed = 0;
    let mut max = [0u8; PACK];
    for ((a, b), inside) in before
        .packed
        .chunks_exact(PACK)
        .zip(after.packed.chunks_exact(PACK))
        .zip(mask)
    {
        let mut diff = 0;
        // Byte 5 is atlas status. Emission is protected even inside a change region.
        for i in 0..PACK {
            if i == 5 || (inside && !(10..13).contains(&i)) {
                continue;
            }
            let d = a[i].abs_diff(b[i]);
            diff = diff.max(d);
            max[i] = max[i].max(d);
        }
        changed += usize::from(diff > 1);
    }
    let peak = |i: usize| max[i].max(max[i + 1]).max(max[i + 2]);
    (
        changed,
        json!({"color":peak(0),"metallic":max[3],"roughness":max[4],"normal":peak(6),
        "height":max[9],"emission":peak(10),"alpha":max[13],"ao":max[14]}),
    )
}

pub fn run(project: Option<&str>, data: Option<PathBuf>, args: Check) -> Result<Value> {
    let regions = Regions::load(&args.regions)?;
    let prepared = prepare(
        Some(&args.baseline),
        data.clone(),
        &regions,
        &args.rules,
        false,
    )?;
    prepared.verify(project, data, None)
}

impl Rules {
    pub fn specified(&self) -> bool {
        !self.only.is_empty()
            || self.color.is_some()
            || !self.text.is_empty()
            || self.size.is_some()
    }
}
pub struct Prepared<'a> {
    before: Frame,
    same_project: bool,
    regions: &'a Regions,
    rules: &'a Rules,
}

pub fn prepare<'a>(
    base: Option<&str>,
    data: Option<PathBuf>,
    regions: &'a Regions,
    rules: &'a Rules,
    same_project: bool,
) -> Result<Prepared<'a>> {
    let side = if rules.size.as_deref().unwrap_or("2048") == "2048" {
        2048
    } else {
        4096
    };
    // Catch malformed rules before opening a batch transaction.
    let _ = spec(
        regions,
        rules,
        if rules.size.as_deref() == Some("both") {
            2048
        } else {
            side
        },
    )?;
    let before = Frame::read(base, data, &regions.material, side, false)?;
    Ok(Prepared {
        before,
        same_project,
        regions,
        rules,
    })
}

struct Spec<'a> {
    boxes: BTreeMap<&'a str, Rect>,
    allowed: Vec<Rect>,
    ink: Option<[u8; 3]>,
    counts: Vec<(&'a str, usize)>,
    texts: BTreeMap<&'a str, &'a str>,
}
fn spec<'a>(regions: &'a Regions, args: &'a Rules, side: usize) -> Result<Spec<'a>> {
    let slot = &regions.material;
    if regions.regions.is_empty() || slot.trim().is_empty() {
        return Err(usage("缺少材质或区域").into());
    }
    let mut boxes = BTreeMap::new();
    for (name, &bounds) in &regions.regions {
        let rect = pixels(bounds, side);
        if name.trim().is_empty()
            || !super::draw::valid_bounds(bounds)
            || rect[0] >= rect[2]
            || rect[1] >= rect[3]
        {
            return Err(usage(format!("区域无效 {name}")).into());
        }
        boxes.insert(name.as_str(), rect);
    }
    if args.only.iter().any(|k| !boxes.contains_key(k.as_str())) {
        return Err(usage("--only 区域不存在").into());
    }
    let allowed: Vec<_> = boxes
        .iter()
        .filter(|(k, _)| args.only.is_empty() || args.only.iter().any(|n| n == **k))
        .map(|(_, r)| *r)
        .collect();
    let ink = args.color.as_deref().map(color).transpose()?;
    let counts = pairs(&args.count, regions)?
        .into_iter()
        .map(|(k, v)| {
            Ok((
                k,
                v.parse::<usize>()
                    .map_err(|_| usage("色块数须为非负整数"))?,
            ))
        })
        .collect::<Result<Vec<_>>>()?;
    let texts = pairs(&args.text, regions)?;
    if args.color.is_some() == args.count.is_empty()
        || !matches!(args.size.as_deref(), None | Some("2048" | "4096" | "both"))
    {
        return Err(usage("请同时指定 color 和 count，size 只支持 2048、4096 或 both").into());
    }
    for (name, [min, max]) in &args.aspect {
        if !texts.contains_key(name.as_str()) || *min <= 0. || max < min {
            return Err(usage(format!("编号比例需要对应的 text 和正数宽高比范围 {name}")).into());
        }
    }
    if args
        .seams
        .iter()
        .any(|(name, s)| name.trim().is_empty() || !s.valid())
    {
        return Err(usage("接缝两侧请指定 0–1 范围内的非零线段").into());
    }
    Ok(Spec {
        boxes,
        allowed,
        ink,
        counts,
        texts,
    })
}

impl Prepared<'_> {
    // The baseline is rendered before the write lock is acquired. Never apply
    // the batch to a different working revision than the one we measured.
    pub fn validate_target(&self, session: &PaintSession) -> Result<()> {
        if self.same_project {
            if self.before.id != session.id || self.before.revision != session.revision {
                return Err(Error::new("conflict", "采集基准后工程已变化，请重新试绘").into());
            }
        } else if self.before.id == session.id {
            return Err(usage("独立基准与目标工程相同。如需对照提交前，请使用 --check").into());
        }
        Ok(())
    }
    pub fn verify(
        self,
        project: Option<&str>,
        data: Option<PathBuf>,
        revision: Option<u64>,
    ) -> Result<Value> {
        let mut before = self.before;
        let mut after = Frame::read(
            project,
            data,
            &self.regions.material,
            before.side,
            !self.rules.aspect.is_empty(),
        )?;
        if self.same_project {
            if before.id != after.id || before.revision >= after.revision || revision.is_none() {
                return Err(Error::new("conflict", "无法确认提交前后修订").into());
            }
        } else if before.id == after.id {
            return Err(usage("基准与待验工程须为两个独立工程").into());
        }
        if revision.is_some_and(|v| v != after.revision) {
            return Err(Error::new("conflict", "验收前工程已变化，请重新检查").into());
        }
        let report = compare(&before, &after, self.regions, self.rules)?;
        if self.rules.size.as_deref() != Some("both") {
            return Ok(report);
        }
        for frame in [&mut before, &mut after] {
            frame.packed = half(&frame.packed, frame.side);
            frame.side /= 2;
        }
        let small = compare(&before, &after, self.regions, self.rules)?;
        Ok(
            json!({"project":after.id,"revision":after.revision,"passed":report["passed"]==true&&small["passed"]==true,"reports":[small,report]}),
        )
    }
}
fn compare(before: &Frame, after: &Frame, regions: &Regions, rules: &Rules) -> Result<Value> {
    let side = before.side;
    let slot = &regions.material;
    let Spec {
        boxes,
        allowed,
        ink,
        counts,
        texts,
    } = spec(regions, rules, side)?;
    let (changed, max) = protected(before, after, &allowed);
    let mut passed = changed == 0;
    let mut checks = json!({});
    if let Some(ink) = ink {
        for (key, expected) in counts {
            let actual = after.patches(boxes[key], ink);
            checks[key]["patches"] =
                json!({"expected":expected,"actual":actual,"passed":actual==expected});
            passed &= actual == expected;
        }
    }
    for (key, expected) in texts {
        let labels = after.labels(slot, boxes[key]);
        let old = before.labels(slot, boxes[key]);
        let mut record = json!({"expected":expected,"layers":labels.len(),"passed":false});
        if let [(layer, Some(bounds))] = labels.as_slice() {
            let mut ok = layer["text"]["content"] == expected
                && layer["rotation"].as_f64().unwrap_or(0.) == 0.
                && layer["visible"] != false
                && layer["locked"] != true;
            record["actual"] = layer["text"]["content"].clone();
            record["bounds"] = json!(bounds);
            if let Some([min, max]) = rules.aspect.get(key) {
                let texture = (bounds[2] - bounds[0]) as f64 / (bounds[3] - bounds[1]) as f64;
                let actual = after.surface.as_ref().and_then(|surface| {
                    let point = [layer["x"].as_f64()?, layer["y"].as_f64()?];
                    surface
                        .surface_aspect(slot, point)
                        .map(|scale| texture * scale)
                });
                record["aspect"] = json!({"actual":actual,"texture":texture,"range":[min,max]});
                ok &= actual.is_some_and(|ratio| (*min..=*max).contains(&ratio));
            }
            if !old.is_empty() {
                if let [(_, Some(prev))] = old.as_slice() {
                    let delta = [
                        prev[0].abs_diff(bounds[0]),
                        prev[3].abs_diff(bounds[3]),
                        (prev[3] - prev[1]).abs_diff(bounds[3] - bounds[1]),
                    ];
                    ok &= delta.iter().all(|&d| d <= side / 1024);
                    record["deltaPx"] =
                        json!({"left":delta[0],"bottom":delta[1],"height":delta[2]});
                } else {
                    ok = false;
                }
            }
            record["passed"] = json!(ok);
        }
        passed &= record["passed"] == true;
        checks[key]["text"] = record;
    }
    let mut seams = json!({});
    for (name, seam) in &rules.seams {
        let delta = seam.delta(after);
        passed &= delta <= seam.max_delta;
        seams[name] = json!({"delta":delta,"limit":seam.max_delta,"passed":delta<=seam.max_delta});
    }
    let mut report = json!({"passed":passed,"project":after.id,"revision":after.revision,"baseline":before.id,"baselineRevision":before.revision,"slot":slot,"size":side,"protectedPixelsChanged":changed,"maxDelta":max,"checks":checks});
    if !rules.seams.is_empty() {
        report["seams"] = seams;
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blank(side: usize) -> Frame {
        Frame {
            id: String::new(),
            revision: 0,
            side,
            packed: vec![0; side * side * PACK],
            paint: Value::Null,
            primary: true,
            surface: None,
        }
    }

    #[test]
    fn checks_user_paired_seams_inclusive_of_edges() {
        let mut frame = blank(4);
        let seam = Seam {
            a: [0., 0., 0., 1.],
            b: [1., 0., 1., 1.],
            max_delta: 5,
        };
        assert!(seam.valid());
        assert_eq!(seam.delta(&frame), 0);
        frame.packed[(4 * 4 - 1) * PACK + 2] = 9;
        assert_eq!(seam.delta(&frame), 9);
        let areas = Regions {
            material: "Shell".into(),
            regions: BTreeMap::from([("id".into(), [0., 0., 1., 1.])]),
        };
        let mut rules = Rules::default();
        rules.aspect.insert("id".into(), [1., 2.]);
        assert!(spec(&areas, &rules, 4).is_err());
        rules.text.push("id=A".into());
        assert!(spec(&areas, &rules, 4).is_ok());
    }

    #[test]
    fn protection_ignores_status_but_catches_emission_inside() {
        let baseline = blank(2);
        let mut sample = blank(2);
        sample.packed[0] = 255;
        sample.packed[PACK + 5] = 255;
        sample.packed[PACK + 4] = 1;
        let allowed = [[0, 0, 1, 1]];
        assert_eq!(protected(&baseline, &sample, &allowed).0, 0);
        sample.packed[11] = 3;
        sample.packed[PACK + 4] = 23;
        let (count, max) = protected(&baseline, &sample, &allowed);
        assert_eq!(count, 2);
        assert_eq!(max["roughness"], 23);
        assert_eq!(max["emission"], 3);
    }

    #[test]
    fn two_pass_box_rounding_and_color_components() {
        let mut frame = blank(6);
        frame.packed[9] = 1;
        assert_eq!(half(&frame.packed, 6)[9], 1);
        for i in [0, 7, 14, 21, 5, 24, 25, 30, 31] {
            frame.packed[i * PACK] = 98;
        }
        assert_eq!(frame.patches([0, 0, 6, 6], [100, 0, 0]), 2);
        assert_eq!(frame.patches([0, 0, 6, 4], [100, 0, 0]), 1);
    }
}
