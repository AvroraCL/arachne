//! Model-wide inspection. Geometry and colour are separate observations:
//! crossing a material boundary does not imply a painting error.
mod dds_check;
mod filter;
mod labels;
mod repair;
mod sampling;
use super::{document_png_info, encode_scanlines, ProofViews, Result};
use crate::registration_topology::{delivery_seams, FaceEdge};
use serde_json::{json, Value};
use std::{collections::HashMap, io::Write};

type Rgb = [u8; 3];
type Line = [f64; 4];
const PACK: usize = 15;
struct Frame {
    stride: usize,
    n: usize,
    bytes: Vec<u8>,
}
fn delta(a: Rgb, b: Rgb) -> u8 {
    a[0].abs_diff(b[0])
        .max(a[1].abs_diff(b[1]))
        .max(a[2].abs_diff(b[2]))
}
impl Frame {
    fn color(&self, index: usize) -> Rgb {
        let i = index * self.stride;
        [self.bytes[i], self.bytes[i + 1], self.bytes[i + 2]]
    }
    fn sample(&self, [x, y, u, v]: Line, t: f64) -> usize {
        let p = |q: f64| ((q * self.n as f64) as usize).min(self.n - 1);
        p(y + (v - y) * t) * self.n + p(x + (u - x) * t)
    }
    fn steps(&self, a: Line, b: Line) -> usize {
        let len = |[x, y, u, v]: Line| (x - u).hypot(y - v);
        ((len(a).max(len(b)) * self.n as f64).ceil() as usize).clamp(1, 512)
    }
    fn compare(&self, a: Line, b: Line) -> sampling::Comparison {
        let count = self.steps(a, b);
        let mut result = sampling::Comparison::default();
        for i in 0..count {
            let t = (i as f64 + 0.5) / count as f64;
            result.add(self, [self.sample(a, t), self.sample(b, t)]);
        }
        result
    }
}

fn edge_uv(uv: [[f64; 2]; 3], [i, j]: [usize; 2], n: usize) -> (Line, Option<Line>) {
    let [[x, y], [u, v], [s, t]] = [i, j, 3 - i - j].map(|k| [uv[k][0], 1. - uv[k][1]]);
    let line = [x, y, u, v];
    let length = (u - x).hypot(v - y);
    let height = ((u - x) * (t - y) - (v - y) * (s - x)).abs() / length;
    if length * (n as f64) < 2.
        || !height.is_finite()
        || height * (n as f64) < 3.
        || !line.iter().all(|p| (-1e-6..=1.000001).contains(p))
    {
        return (line, None);
    }
    // Offset both endpoints toward the third vertex. Unlike a fixed normal
    // offset, the segment is guaranteed to stay inside a narrow triangle.
    let k = 1. / (n as f64 * height);
    let inner = [
        x + k * (s - x),
        y + k * (t - y),
        u + k * (s - u),
        v + k * (t - v),
    ];
    (
        line,
        inner
            .iter()
            .all(|v| (0.0..=1.0).contains(v))
            .then_some(inner),
    )
}

// Both sample lines must cover the same interval along the welded edge.
// Independent insets otherwise compare shifted stripes near narrow corners.
fn align(edges: [Line; 2], insets: [Option<Line>; 2]) -> [Option<Line>; 2] {
    let [Some(a), Some(b)] = insets else {
        return [None, None];
    };
    let ranges = std::array::from_fn::<_, 2, _>(|i| {
        let [x, y, u, v] = edges[i];
        let [l, t, r, b] = insets[i].unwrap();
        let (dx, dy) = (u - x, v - y);
        let project = |p: f64, q: f64| ((p - x) * dx + (q - y) * dy) / (dx * dx + dy * dy);
        [project(l, t), project(r, b)]
    });
    let lo = 0f64.max(ranges[0][0]).max(ranges[1][0]);
    let hi = 1f64.min(ranges[0][1]).min(ranges[1][1]);
    if hi <= lo {
        return [None, None];
    }
    let segment = |[l, t, r, b]: Line, [start, end]: [f64; 2]| {
        let point = |u: f64| {
            let k = (u - start) / (end - start);
            [l + k * (r - l), t + k * (b - t)]
        };
        let [x, y] = point(lo);
        let [u, v] = point(hi);
        Some([x, y, u, v])
    };
    [segment(a, ranges[0]), segment(b, ranges[1])]
}

struct Atlas {
    pixels: Vec<Rgb>,
    cols: usize,
    tile: usize,
    rows: usize,
}
impl Atlas {
    fn new(slots: usize) -> Self {
        let cols = (slots.max(1) as f64).sqrt().ceil() as usize;
        let cols = if slots > 0 && slots % cols != 0 && slots % (cols + 1) == 0 {
            cols + 1
        } else {
            cols
        };
        let rows = slots.max(1).div_ceil(cols);
        let tile = (3072 / cols).clamp(1, 768);
        Self {
            pixels: vec![[26, 29, 32]; cols * rows * tile * tile],
            cols,
            tile,
            rows,
        }
    }
    fn offset(&self, i: usize) -> usize {
        (i / self.cols * self.tile * self.cols + i % self.cols) * self.tile
    }
    fn background(&mut self, i: usize, f: &Frame) {
        let start = self.offset(i);
        let w = self.tile * self.cols;
        for y in 1..self.tile - 1 {
            for x in 1..self.tile - 1 {
                let color = f.color((y * f.n / self.tile) * f.n + x * f.n / self.tile);
                self.pixels[start + y * w + x] = color.map(|v| 24 + v / 2);
            }
        }
    }
    fn line(&mut self, i: usize, uv: Line, color: Rgb) {
        if uv.iter().any(|v| !(-1e-6..=1.000001).contains(v)) {
            return;
        }
        let [x, y, u, v] = uv.map(|p| p.clamp(0., 1.) * (self.tile - 1) as f64);
        let n = (u - x).abs().max((v - y).abs()).ceil().max(1.) as usize;
        let start = self.offset(i);
        for j in 0..=n {
            let t = j as f64 / n as f64;
            let (x, y) = (
                (x + (u - x) * t).round() as usize,
                (y + (v - y) * t).round() as usize,
            );
            self.pixels[start + y * self.tile * self.cols + x] = color;
        }
    }
    fn rect(&mut self, i: usize, [l, t, r, b]: Line) {
        for px in [3., 4., 5.] {
            let pad = px / self.tile as f64;
            let [x, y, u, v] = [l - pad, t - pad, r + pad, b + pad].map(|q| q.clamp(0., 1.));
            for line in [[x, y, u, y], [x, v, x, y], [x, v, u, v], [u, v, u, y]] {
                self.line(i, line, [114, 255, 104]);
            }
        }
    }
    fn png(&self) -> Result<Vec<u8>> {
        let info = document_png_info(
            (self.cols * self.tile) as u32,
            (self.rows * self.tile) as u32,
            png::ColorType::Rgb,
            1,
            &[],
        );
        let mut out = Vec::new();
        encode_scanlines(info, &mut out, |s| s.write_all(self.pixels.as_flattened()))?;
        Ok(out)
    }
}

impl ProofViews {
    pub fn verify_dds(input: impl std::io::Read) -> Result<Value> {
        dds_check::verify(input)
    }

    pub fn inspect_delivery(
        &mut self,
        doc: &Value,
        draw: bool,
        mut pairs: Option<&mut dyn Write>,
        mut load: impl FnMut(&str, u32) -> Result<Option<Vec<u8>>>,
        mut sample_8k: impl FnMut(&str, &[usize]) -> Result<Vec<Option<Rgb>>>,
    ) -> Result<(Value, Option<Vec<u8>>)> {
        let mesh = &self.mesh;
        let mut slots: Vec<_> = self.slots.iter().map(|(k, v)| (*v, k.as_str())).collect();
        slots.sort_by_key(|&(id, name)| (doc["source"]["material"] != name, id, name));
        let index: HashMap<_, _> = slots.iter().copied().collect();
        let mut grouped = HashMap::<i32, Vec<[FaceEdge; 2]>>::new();
        let mut boundary = 0;
        let mut total = 0;
        let skipped = delivery_seams(
            &mesh.positions,
            &mesh.objects,
            &mesh.uv,
            &mesh.materials,
            &mesh.valid,
            |[a, b]| {
                let (s, t) = (mesh.materials[a.face], mesh.materials[b.face]);
                grouped.entry(s).or_default().push([a, b]);
                total += 1;
                if s != t {
                    boundary += 1;
                    grouped.entry(t).or_default().push([b, a]);
                }
            },
        );
        let mut faces = HashMap::<i32, Vec<usize>>::new();
        for (face, &id) in mesh.materials.iter().enumerate() {
            if mesh.valid[face] != 0 {
                faces.entry(id).or_default().push(face);
            }
        }
        let mut atlas = draw.then(|| Atlas::new(slots.len()));
        let (mut measured, mut reviews, mut label_count, mut editable) =
            (0usize, 0usize, 0usize, 0usize);
        let (mut extra, mut sparse) = (0usize, 0usize);
        let mut fine = 0usize;
        let mut sparse_contrast = 0usize;
        let mut filtered_risk = 0usize;
        let mut issues = Vec::new();
        let mut ultra = 0usize;
        let mut recognized = 0usize;
        let mut partial = 0usize;
        let mut readings = std::collections::BTreeSet::new();
        let mut rows = vec![];
        let mut highlights = vec![];
        let mut unavailable = vec![];
        if let Some(w) = pairs.as_mut() {
            w.write_all(b"[")?;
        }
        if slots.is_empty() {
            return Err("模型缺少可检查的材质".into());
        }
        let mut written = 0;
        for (i, &(slot, name)) in slots.iter().enumerate() {
            let stack = if doc["source"]["material"] == name {
                &doc["paint"]
            } else {
                &doc["paint"]["textureSets"][name]
            };
            let tiled = doc["paint"]["textureLayout"][name]["tiles"]
                .as_array()
                .is_some_and(|a| !a.is_empty());
            let n = 2048;
            let bytes = load(name, n as u32)?;
            let mut frame = if let Some(bytes) = bytes {
                if bytes.len() != n * n * PACK {
                    return Err(format!("纹理集 {name} 预览不完整").into());
                }
                let f = Frame {
                    n,
                    bytes,
                    stride: PACK,
                };
                if let Some(a) = atlas.as_mut() {
                    a.background(i, &f);
                    let rgb = (0..512 * 512)
                        .map(|k| {
                            let mut channels = [0u16; 3];
                            let start = k / 512 * 4 * n + k % 512 * 4;
                            for y in 0..4 {
                                for x in 0..4 {
                                    let sample = f.color(start + y * n + x);
                                    for c in 0..3 {
                                        channels[c] += sample[c] as u16;
                                    }
                                }
                            }
                            channels.map(|v| ((v + 8) / 16) as u8)
                        })
                        .collect();
                    self.colors.insert(slot, rgb);
                }
                Some(f)
            } else {
                unavailable.push(name);
                None
            };
            let edges = grouped.remove(&slot).unwrap_or_default();
            let start = reviews;
            let start_fine = fine;
            let start_issues = issues.len();
            let mut secondary = Vec::new();
            let mut issue_count = 0;
            let start_ultra = ultra;
            let mut high = None;
            let lines = |[a, b]: [FaceEdge; 2]| {
                let (left, sa) = edge_uv(mesh.uv[a.face], a.corners, n);
                let (right, sb) = edge_uv(mesh.uv[b.face], b.corners, n);
                ([left, right], align([left, right], [sa, sb]))
            };
            let tips = |pair: [FaceEdge; 2]| {
                pair.map(|e| mesh.uv[e.face][3 - e.corners[0] - e.corners[1]])
            };
            // The first unresolved pair triggers a single sparse plan per
            // material. Avoid retaining sample vectors for the whole mesh.
            let mut load_high = || -> Result<HashMap<usize, Rgb>> {
                let mut ids = std::collections::BTreeSet::new();
                for &pair in &edges {
                    if mesh.materials[pair[1].face] != slot {
                        continue;
                    }
                    let (uv, [a, b]) = lines(pair);
                    if a.is_some() && b.is_some() {
                        continue;
                    }
                    if let Ok((8192, sites)) = sampling::plan(n, uv, tips(pair)) {
                        ids.extend(sites.pixels());
                    }
                }
                let ids: Vec<_> = ids.into_iter().collect();
                let mut map = HashMap::new();
                for chunk in ids.chunks(16384) {
                    let colors = sample_8k(name, chunk)?;
                    if colors.len() != chunk.len() {
                        return Err("8K 补采返回像素数不符".into());
                    }
                    map.extend(
                        chunk
                            .iter()
                            .copied()
                            .zip(colors)
                            .filter_map(|(i, c)| Some((i, c?))),
                    );
                }
                Ok(map)
            };
            let mut detail = None;
            let mut load_detail = || -> Result<Option<Frame>> {
                let Some(bytes) = load(name, 4096)? else {
                    return Ok(None);
                };
                if bytes.len() != 4096 * 4096 * 6 {
                    return Err(format!("纹理集 {name} 4K 预览不完整").into());
                }
                Ok(Some(Frame {
                    n: 4096,
                    bytes,
                    stride: 6,
                }))
            };
            let mut skipped_reasons = std::collections::BTreeMap::new();
            let (start_extra, start_sparse) = (extra, sparse);
            let mut tested = 0;
            let mut marked = vec![];
            for &[a, b] in &edges {
                let other = mesh.materials[b.face];
                let ([left, right], [sa, sb]) = lines([a, b]);
                let mut result = sampling::Comparison::default();
                let mut resolution = n;
                let mut missing = if slot != other {
                    "materialBoundary"
                } else if tiled {
                    "udim"
                } else {
                    "unavailable"
                };
                if let Some(f) = frame.as_ref().filter(|_| slot == other && !tiled) {
                    if let (Some(x), Some(y)) = (sa, sb) {
                        result = f.compare(x, y);
                    } else {
                        match sampling::plan(n, [left, right], tips([a, b])) {
                            Ok((8192, sites)) => {
                                let samples = high.get_or_insert_with(|| load_high().ok());
                                if let Some(colors) = samples {
                                    resolution = 8192;
                                    result = sites.compare_with(|i| colors.get(&i).copied());
                                    if result.count == 0 {
                                        missing = "noCoverage8k";
                                    } else {
                                        ultra += 1;
                                        extra += 1;
                                    }
                                } else {
                                    missing = "unavailable8k";
                                }
                            }
                            Ok((side, sites)) => {
                                resolution = side;
                                let source = if side == n {
                                    f
                                } else {
                                    if detail.is_none() {
                                        detail = load_detail()?;
                                    }
                                    fine += 1;
                                    detail.as_ref().ok_or("缺少 4K 材质预览")?
                                };
                                result = sites.compare(source);
                                extra += 1;
                            }
                            Err(reason) => missing = reason,
                        }
                    }
                }
                if result.count == 0 {
                    *skipped_reasons.entry(missing).or_insert(0usize) += 1;
                }
                let review = result.review;
                let uncertain = result.independent < 3 && result.peak.is_some_and(|d| d > 48);
                let filtered = frame
                    .as_ref()
                    .filter(|_| result.count > 0)
                    .map(|f| filter::Filtered::inspect(f, [left, right]));
                let risk = filtered.as_ref().is_some_and(|d| d.stable());
                sparse_contrast += usize::from(uncertain);
                filtered_risk += usize::from(risk);
                reviews += usize::from(review);
                tested += usize::from(result.count > 0);
                sparse += usize::from((1..3).contains(&result.independent));
                if let Some(a) = atlas.as_mut() {
                    let color = if review {
                        marked.extend([left, right]);
                        [255, 121, 38]
                    } else if uncertain || risk {
                        [252, 201, 69]
                    } else if slot != other {
                        [206, 135, 255]
                    } else {
                        [66, 192, 220]
                    };
                    a.line(i, left, color);
                    if slot == other {
                        a.line(i, right, color);
                    }
                }
                if slot > other {
                    continue;
                }
                if pairs.is_some() || review || uncertain || risk {
                    let obj = mesh.objects[a.face];
                    let mut row = json!({"object":self.objects.get(obj as usize),"objectIndex":obj,"faces":[a.face,b.face],
                        "slots":[name,index.get(&other)],"edges":[left,right],"samples":[sa,sb],"samplePairs":result.count,"independentPairs":result.independent,"maxDelta":result.peak,"review":review});
                    if let Some(metric) = filtered {
                        row["filtered2k"] = metric.summary();
                    }
                    if review || uncertain || risk {
                        row["sparseContrast"] = json!(uncertain);
                        row["triangles"] = json!([mesh.positions[a.face], mesh.positions[b.face]]);
                        row["uvFaces"] = json!([mesh.uv[a.face], mesh.uv[b.face]]
                            .map(|tri| tri.map(|[u, v]| [u, 1. - v])));
                        issue_count += 1;
                        // Keep repairs and strong warnings ahead of filtering-only rows.
                        if review && issues.len() - start_issues < 256 {
                            issues.push(row.clone());
                        } else if !review && secondary.len() < 256 {
                            secondary.push(row.clone());
                        }
                    }
                    if result.count == 0 {
                        row["skipped"] = json!(missing);
                    }
                    if !result.pixels.is_empty() {
                        row["sampleResolution"] = json!(resolution);
                        row["pixelPairs"] = json!(result.pixels);
                    }
                    if let Some(w) = pairs.as_mut() {
                        if written != 0 {
                            w.write_all(b",\n")?;
                        }
                        serde_json::to_writer(&mut **w, &row)?;
                        written += 1;
                    }
                    if review && highlights.len() < 12 {
                        highlights.push(row);
                    }
                }
            }
            if let Some(atlas) = atlas.as_mut() {
                for [x, y, u, v] in marked {
                    atlas.line(i, [x, y, u, v], [255, 121, 38]);
                    let d = 1. / atlas.tile as f64;
                    let (dx, dy) = if (u - x).abs() > (v - y).abs() {
                        (0., d)
                    } else {
                        (d, 0.)
                    };
                    for s in [-1., 1.] {
                        atlas.line(
                            i,
                            [x + dx * s, y + dy * s, u + dx * s, v + dy * s],
                            [255, 121, 38],
                        );
                    }
                }
            }
            measured += tested;
            let mut regions = vec![];
            let mut found = labels::find(stack, &doc["paint"]["assets"], frame.as_ref());
            labels::locate(
                self,
                slot,
                &mut found,
                faces.get(&slot).map_or(&[], Vec::as_slice),
            );
            issues.extend(
                secondary
                    .into_iter()
                    .take(256 - (issues.len() - start_issues)),
            );
            if let Some(f) = frame.as_mut() {
                let slot_faces = faces.get(&slot).map_or(&[][..], Vec::as_slice);
                let candidates = issues[start_issues..]
                    .iter_mut()
                    .filter(|r| {
                        r["review"] == true
                            && r["sparseContrast"] != true
                            && r["samples"][0].is_array()
                            && r["samples"][1].is_array()
                    })
                    .take(32);
                // Narrow triangles may already have loaded this slot at 4K.
                let mut requested = detail.is_some();
                for issue in candidates {
                    if !requested {
                        detail = load_detail()?;
                        requested = true;
                    }
                    if let Some(patch) =
                        repair::suggest(f, detail.as_mut(), issue, &found, slot_faces, &mesh.uv)
                    {
                        issue["repair"] = patch;
                    }
                }
            }
            for (bounds, mut label) in found {
                if let Some(a) = atlas.as_mut() {
                    a.rect(i, bounds);
                }
                label_count += 1;
                editable += usize::from(label["source"] == "text");
                if label["source"] == "raster" {
                    partial += usize::from(label["partial"].is_string());
                    if let Some(content) = label["content"].as_str() {
                        recognized += 1;
                        if readings.len() < 12 {
                            readings.insert(content.to_owned());
                        }
                    }
                }
                label["bounds"] = json!(bounds);
                regions.push(label);
            }
            rows.push(json!({"slot":name,"tile":i,"issueCount":issue_count,"baseOnly":tiled,"seamEdges":edges.len(),"sampled":tested,"sampled8k":ultra-start_ultra,"fineSampled":fine-start_fine,"skipped":skipped_reasons,"supplemental":extra-start_extra,"sparse":sparse-start_sparse,"review":reviews-start,"labels":regions}));
        }
        if let Some(w) = pairs {
            if written != total {
                return Err("模型接缝材质索引不完整".into());
            }
            w.write_all(b"]\n")?;
        }
        let mut report = json!({"resolution":2048,"slots":rows,"objects":self.objects.len(),"triangles":mesh.positions.len(),
            "seamEdges":total,"notSampled":total-measured-boundary,"materialBoundaries":boundary,"sampled":measured,"sampled8k":ultra,"fineSampled":fine,"supplemental":extra,"sparse":sparse,"review":reviews,"examples":highlights,
            "sparseContrast":sparse_contrast,"filteredRisk":filtered_risk,"issues":issues,
            "recognized":recognized,"partial":partial,"readings":readings,"labels":label_count,"editable":editable,"candidates":label_count-editable,"unavailable":unavailable,
            "openEdges":skipped[0],"nonManifold":skipped[1],"invalidPairs":skipped[2]});
        if let Some(a) = &atlas {
            report["atlas"] = json!({"columns":a.cols,"tileSize":a.tile});
        }
        Ok((report, atlas.as_ref().map(Atlas::png).transpose()?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn offset_samples_share_the_same_edge_parameters() {
        let [a, b] = align(
            [[0., 0., 1., 0.], [0., 0., 0., 1.]],
            [Some([0.2, 0.1, 1., 0.1]), Some([0.1, 0., 0.1, 0.7])],
        );
        assert_eq!(a.unwrap(), [0.2, 0.1, 0.7, 0.1]);
        assert_eq!(b.unwrap(), [0.1, 0.2, 0.1, 0.7]);
    }

    #[test]
    fn corresponding_edges_sample_inward_and_ignore_isolated_noise() {
        let (edge, a) = edge_uv([[0., 1.], [0.5, 1.], [0., 0.]], [0, 1], 64);
        let (_, b) = edge_uv([[0.5, 0.], [1., 0.], [1., 1.]], [0, 1], 64);
        assert_eq!(edge, [0., 0., 0.5, 0.]);
        let (a, b) = (a.unwrap(), b.unwrap());
        assert!(a[1] > 0. && b[1] < 1.);
        let mut frame = Frame {
            stride: PACK,
            n: 64,
            bytes: vec![0; 64 * 64 * PACK],
        };
        frame.bytes[(63 * 64 + 46) * PACK] = 255;
        let c = frame.compare(a, b);
        assert_eq!((c.peak, c.review), (Some(255), false));
        frame.bytes[63 * 64 * PACK..].fill(255);
        assert!(frame.compare(a, b).review);
        for tip in [[0., 1.], [0.2, 0.9999]] {
            assert!(edge_uv([[0., 1.], [0.5, 1.], tip], [0, 1], 64).1.is_none());
        }
    }
    #[test]
    fn same_object_pairs_keep_endpoint_order_and_exclude_nonmanifold() {
        let a = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]];
        let b = [[1., 0., 0.], [1., 1., 0.], [0., 1., 0.]];
        let mut uv = [a, b, b].map(|tri| tri.map(|[x, y, _]| [x, y]));
        let count = |uv: &[[[f64; 2]; 3]], objects: [i32; 3], materials: [i32; 3]| {
            let mut found = vec![];
            let skipped = delivery_seams(&[a, b, b], &objects, uv, &materials, &[1; 3], |[x, y]| {
                found.push([x.corners, y.corners])
            });
            (found, skipped)
        };
        assert!(count(&uv, [0, 0, 1], [0, 0, 0]).0.is_empty());
        assert_eq!(count(&uv, [0, 0, 1], [0, 1, 1]).0, vec![[[2, 1], [2, 0]]]);
        uv[1][0][0] = 0.25;
        assert_eq!(count(&uv, [0, 0, 1], [0; 3]).0.len(), 1);
        assert_eq!(count(&uv, [0; 3], [0; 3]).1[1], 1);
        assert!(count(&uv, [0, 1, 2], [0; 3]).0.is_empty());
    }
    #[test]
    fn aligned_ink_is_a_candidate_but_stripes_are_not_and_hidden_text_is_ignored() {
        let mut frame = Frame {
            stride: PACK,
            n: 64,
            bytes: vec![0; 64 * 64 * PACK],
        };
        for x in [10, 22] {
            for y in 12..28 {
                for dx in 0..9 {
                    if y < 14 || y >= 26 || dx < 2 || dx >= 7 {
                        frame.bytes[(y * 64 + x + dx) * PACK] = 255;
                    }
                }
                for dx in 0..3 {
                    frame.bytes[(y * 64 + 20 + x + dx + y / 3) * PACK] = 255;
                }
            }
        }
        let assets = json!({"img":{"width":20,"height":16}});
        let mut stack = json!({"layers":[{"id":"T","kind":"decal","parentId":"g","text":{"content":"00"},"image":"img","space":"uv","x":0.31,"y":0.31,"scale":0.35},{"id":"g","visible":false}]});
        let raster = labels::find(&stack, &assets, Some(&frame));
        assert_eq!(raster.len(), 1);
        assert_eq!(raster[0].1["source"], "raster");
        stack["layers"][1]["visible"] = json!(true);
        let live = labels::find(&stack, &assets, Some(&frame));
        assert_eq!(live.len(), 1);
        assert_eq!(live[0].1["content"], "00");
    }
}
