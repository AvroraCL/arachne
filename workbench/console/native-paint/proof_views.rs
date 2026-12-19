//! Orthographic contact sheets for checking UV placement without a render service.
//! The default previews base colour. An optional second row compares material highlights.
mod comparison;
mod inspection;
use comparison::{Comparison, Light};
use crate::{
    document_png::{document_png_info, encode_scanlines},
    glb_surface_cache::{load_model_surface, SurfaceSettings},
    mesh_vectors::{cross, dot, unit, Point},
    registered_glb::with_registered_geometry,
    registration_surface::{to_paint, Surface},
};
use serde_json::{json, Value};
use std::{collections::HashMap, path::Path};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

// The sampler records only the frontmost triangle at each pixel. Estimate
// screen axes from three small visible patches, omitting occluded markers.
struct Guide<'a> {
    slot: i32,
    boxes: Vec<(&'a str, [f64; 4])>,
    samples: Vec<u16>,
}

impl Guide<'_> {
    fn shade(&mut self, index: usize, slot: i32, u: f64, v: f64) -> Option<[u8; 3]> {
        self.samples[index] = 0;
        if slot != self.slot {
            return None;
        }
        let (i, (_, [l, t, r, b])) = self
            .boxes
            .iter()
            .enumerate()
            .find(|(_, (_, [l, t, r, b]))| *l <= u && u < *r && *t <= v && v < *b)?;
        let x = (u - l) / (r - l);
        let y = (v - t) / (b - t);
        let points = [(0.2, 0.2), (0.8, 0.2), (0.2, 0.8)];
        if let Some(j) = points
            .iter()
            .position(|(a, b)| (x - a).hypot(y - b) < 0.055)
        {
            self.samples[index] = (i * 3 + j + 1) as u16;
        }
        let arrow = |p: f64, q: f64| {
            let d = (q - 0.2).abs();
            (p >= 0.2 && p <= 0.72 && d < 0.037)
                || ((0.69..0.91).contains(&p) && d < (0.91 - p) * 0.58)
        };
        Some(if (x - 0.2).hypot(y - 0.2) < 0.067 {
            [255, 255, 255]
        } else if arrow(x, y) {
            [255, 69, 50]
        } else if arrow(y, x) {
            [49, 245, 144]
        } else if x.min(y).min(1. - x).min(1. - y) < 0.016 {
            [150, 190, 224]
        } else if ((x * 6.).floor() as i32 + (y * 6.).floor() as i32) % 2 == 0 {
            [49, 64, 87]
        } else {
            [33, 44, 61]
        })
    }
    fn angles(&self, size: usize) -> Value {
        let mut sums = vec![[0.; 3]; 3 * self.boxes.len()];
        for (idx, &sample) in self.samples.iter().enumerate() {
            if sample == 0 {
                continue;
            }
            let [x, y, n] = &mut sums[sample as usize - 1];
            *x += (idx % size) as f64;
            *y += (idx / size) as f64;
            *n += 1.;
        }
        let mut result = serde_json::json!({});
        for ((name, _), points) in self.boxes.iter().zip(sums.chunks_exact(3)) {
            if points.iter().any(|p| p[2] < 2.) {
                continue;
            }
            let center = |i: usize| [points[i][0] / points[i][2], points[i][1] / points[i][2]];
            let [x, y] = center(0);
            let angle = |[u, v]: [f64; 2]| (v - y).atan2(u - x).to_degrees().round() as i32;
            result[*name] = serde_json::json!([angle(center(1)), angle(center(2))]);
        }
        result
    }
}

pub struct ProofViews {
    mesh: Surface,
    focus: Option<i32>,
    objects: Vec<String>,
    slots: HashMap<String, i32>,
    colors: HashMap<i32, Vec<[u8; 3]>>,
    comparison: Option<Comparison>,
}

impl ProofViews {
    /// A local geometry preview, with neither external textures nor scene scripts.
    pub(crate) fn archive(bytes: &[u8], uv: &str) -> Result<Vec<u8>> {
        let model = crate::registered_glb::RegisteredGlb::parse_geometry(bytes)?;
        if model.uv_digest()? != uv {
            return Err("预览模型 UV 指纹不符".into());
        }
        let (mesh, _, objects) =
            load_model_surface(&model, None, &SurfaceSettings::default(), false)?;
        let view = Self {
            mesh,
            focus: None,
            objects,
            slots: HashMap::new(),
            colors: HashMap::new(),
            comparison: None,
        };
        view.png(&[[1.0, 0.69, 1.2]], 256)
    }

    pub fn open(doc: &Value) -> Result<Self> {
        Self::open_for_proof(doc, false)
    }

    pub fn open_for_proof(doc: &Value, compare: bool) -> Result<Self> {
        let source = &doc["source"];
        if source["format"] != "glb" {
            return Err("多视角预览需要已登记的 GLB 模型".into());
        }
        let file = source["reviewSource"].as_str().ok_or("缺少模型路径")?;
        let sha = source["files"][file].as_str().ok_or("未登记模型指纹")?;
        with_registered_geometry(
            Path::new(file),
            Some((sha, "模型指纹已改变")),
            |model| {
                if source["uvSha256"] != model.uv_digest()? {
                    return Err("模型 UV 已变化".into());
                }
                let modeling = serde_json::from_value(doc["modeling"].clone())?;
                let (mesh, slots, objects) =
                    load_model_surface(model, modeling, &SurfaceSettings::default(), false)?;
                Ok(Self {
                    mesh,
                    focus: None,
                    objects,
                    comparison: compare.then(|| Comparison::new(model, &slots, doc)).transpose()?,
                    slots: slots.into_iter().map(|(n, i)| (n.to_owned(), i)).collect(),
                    colors: HashMap::new(),
                })
            },
        )
    }
    /// World-space U/V scale at the label centre. A missing measurement cannot certify a print.
    pub fn surface_aspect(&self, slot: &str, point: [f64; 2]) -> Option<f64> {
        crate::text_uv::surface_aspect(&self.mesh, *self.slots.get(slot)?, point)
    }

    pub fn text_axes(doc: &Value) -> Result<Vec<[f64; 2]>> {
        let points: Vec<[f64; 2]> = serde_json::from_value(doc["points"].clone())?;
        let view = Self::open(doc)?;
        let name = doc["source"]["material"].as_str().ok_or("缺少文字材质槽")?;
        let slot = *view.slots.get(name).ok_or("找不到文字材质槽")?;
        Ok(points
            .into_iter()
            .map(|p| crate::text_uv::at(&view.mesh, slot, p))
            .collect())
    }

    /// Work in the current, evaluated mesh, including object scales and edits.
    pub fn panels(&self, slot: &str, regions: &[[f64; 4]], islands: usize) -> Result<Value> {
        let id = *self.slots.get(slot).ok_or("找不到标识材质槽")?;
        let mut info = crate::panel_measure::inspect(&self.mesh, id, regions, islands)?;
        if let Some(rows) = info["islands"].as_array_mut() {
            for row in rows {
                if let Some(name) = row["object"]
                    .as_u64()
                    .and_then(|i| self.objects.get(i as usize))
                {
                    row["name"] = Value::String(name.clone());
                }
            }
        }
        Ok(info)
    }

    pub fn opposite(&self, slot: &str, source: &Value, axis: &str) -> Result<Value> {
        let id = *self.slots.get(slot).ok_or("找不到标识材质槽")?;
        let mut matched = crate::panel_measure::opposite(&self.mesh, id, source, axis)?;
        if let Some(name) = matched["object"]
            .as_u64()
            .and_then(|i| self.objects.get(i as usize))
        {
            matched["name"] = Value::String(name.clone());
        }
        Ok(matched)
    }

    pub fn texture(&mut self, slot: &str, frame: &[u8]) -> Result<()> {
        if frame.len() != 512 * 512 * 15 {
            return Err("预览像素不完整".into());
        }
        if let Some(&id) = self.slots.get(slot) {
            if self.colors.len() >= 128 {
                return Err("预览最多支持 128 个纹理集".into());
            }
            if let Some(pair) = &mut self.comparison {
                pair.maps.insert(id, frame.chunks_exact(15).map(|p| [p[3], p[4]]).collect());
            }
            self.colors.insert(
                id,
                frame.chunks_exact(15).map(|p| [p[0], p[1], p[2]]).collect(),
            );
        }
        Ok(())
    }
    // Use the evaluated vertices, including edits, rather than primitive dimensions.
    pub fn studio_bounds(&self) -> Result<Value> {
        let mut boxes = vec![None; self.objects.len()];
        let mut scene = None;
        let mut subject = None;
        let mut excluded = vec![];
        let background: Vec<_> = self
            .objects
            .iter()
            .map(|name| {
                let backdrop = matches!(
                    name.to_lowercase().as_str(),
                    "cyclorama" | "sweep" | "无缝背景" | "弧形背景"
                );
                if backdrop {
                    excluded.push(name);
                }
                backdrop
            })
            .collect();
        fn extend(b: &mut Option<[Point; 2]>, p: Point) {
            let [lo, hi] = b.get_or_insert([p, p]);
            for i in 0..3 {
                lo[i] = lo[i].min(p[i]);
                hi[i] = hi[i].max(p[i]);
            }
        }
        fn describe([lo, hi]: [Point; 2]) -> Value {
            let size: Point = std::array::from_fn(|i| hi[i] - lo[i]);
            let center: Point = std::array::from_fn(|i| (hi[i] + lo[i]) * 0.5);
            let rounded = |v: f64| (v * 1e9).round() / 1e9;
            json!({"min":lo.map(rounded),"max":hi.map(rounded),"center":center.map(rounded),
                "size":size.map(rounded),"halfDiagonal":rounded(dot(size,size).sqrt()*0.5)})
        }
        for (tri, &id) in self.mesh.positions.iter().zip(&self.mesh.objects) {
            for &[x, y, z] in tri {
                let p = [x, z, -y];
                extend(&mut scene, p);
                if let Some(b) = boxes.get_mut(id as usize) {
                    extend(b, p);
                    if !background[id as usize] {
                        extend(&mut subject, p);
                    }
                }
            }
        }
        let full = describe(scene.ok_or("模型无可见范围")?);
        let objects: Vec<_> = self
            .objects
            .iter()
            .zip(boxes)
            .enumerate()
            .filter_map(|(node, (name, b))| {
                Some(json!({"node":node,"name":name,"bounds":describe(b?)}))
            })
            .collect();
        Ok(
            json!({"scene":full,"subject":subject.map(describe),"excluded":excluded,
            "objects":objects,"unit":"m","up":"Y",
            "lightOrigin":full["center"],"lightRadius":full["halfDiagonal"].as_f64().unwrap().max(0.001)}),
        )
    }

    pub fn focus(&mut self, name: &str) -> Result<()> {
        let mut ids = self
            .objects
            .iter()
            .enumerate()
            .filter(|(_, n)| n.as_str() == name);
        let (id, _) = ids
            .next()
            .ok_or("找不到指定物体，请用 studio inspect 查询原名")?;
        if ids.next().is_some() {
            return Err("存在同名物体，无法单独定位".into());
        }
        self.focus = Some(id as i32);
        Ok(())
    }

    pub fn missing(&self) -> Vec<&str> {
        let mut missing: Vec<_> = self
            .slots
            .iter()
            .filter(|(_, id)| !self.colors.contains_key(id))
            .map(|(s, _)| s.as_str())
            .collect();
        missing.sort_unstable();
        missing
    }
    pub fn png(&self, directions: &[Point], size: usize) -> Result<Vec<u8>> {
        Ok(self.sheet(directions, size, 3, None)?.0)
    }

    pub fn delivery_png(&self, directions: &[Point], size: usize) -> Result<Vec<u8>> {
        let columns = if directions.len() == 4 { 2 } else { 3 };
        Ok(self.sheet(directions, size, columns, None)?.0)
    }

    pub fn guided_png(
        &self,
        directions: &[Point],
        size: usize,
        slot: &str,
        regions: &std::collections::BTreeMap<String, [f64; 4]>,
    ) -> Result<(Vec<u8>, Vec<Value>)> {
        let slot = *self.slots.get(slot).ok_or("区域文件的材质槽不存在")?;
        if !(1..=128).contains(&regions.len()) {
            return Err("方向图支持 1–128 个区域".into());
        }
        let boxes = regions.iter().map(|(k, b)| (k.as_str(), *b)).collect();
        self.sheet(
            directions,
            size,
            3,
            Some(Guide {
                slot,
                boxes,
                samples: Vec::new(),
            }),
        )
    }

    fn sheet(
        &self,
        directions: &[Point],
        size: usize,
        max_columns: usize,
        mut guide: Option<Guide>,
    ) -> Result<(Vec<u8>, Vec<Value>)> {
        let mut angles = Vec::new();
        if !(1..=6).contains(&directions.len()) || !(128..=1024).contains(&size) {
            return Err("视图数量或尺寸无效".into());
        }
        let columns = directions.len().min(max_columns);
        let width = columns * size;
        let row_height = size * if self.comparison.is_some() { 2 } else { 1 };
        let height = directions.len().div_ceil(columns) * row_height;
        let mut pixels = vec![[36, 39, 44]; width * height];
        for (index, &eye) in directions.iter().enumerate() {
            let offset = (index / columns) * row_height * width + index % columns * size;
            if let Some(g) = &mut guide {
                g.samples.resize(size * size, 0);
                g.samples.fill(0);
            }
            self.draw(
                unit(eye),
                size,
                width,
                &mut pixels[offset..],
                guide.as_mut(),
            )?;
            if let Some(g) = &guide {
                angles.push(g.angles(size));
            }
        }
        let info = document_png_info(width as u32, height as u32, png::ColorType::Rgb, 1, &[]);
        let mut png = Vec::new();
        encode_scanlines(info, &mut png, |stream| {
            stream.write_all(pixels.as_flattened())
        })?;
        Ok((png, angles))
    }

    fn draw(
        &self,
        eye: Point,
        size: usize,
        stride: usize,
        pixels: &mut [[u8; 3]],
        mut guide: Option<&mut Guide>,
    ) -> Result<()> {
        let up = if eye[1].abs() > 0.999 {
            [0., 0., -1.]
        } else {
            [0., 1., 0.]
        };
        // Surface positions and normals are Z-up, CLI directions use glTF Y-up.
        let (eye, up) = (to_paint(eye), to_paint(up));
        let right = unit(cross(up, eye));
        let down = cross(right, eye);
        let project = |p| [dot(p, right), dot(p, down), dot(p, eye)];
        let mut lo = [f64::INFINITY; 2];
        let mut hi = [f64::NEG_INFINITY; 2];
        let visible = |i: usize| self.focus.is_none_or(|id| self.mesh.objects[i] == id);
        for &p in self
            .mesh
            .positions
            .iter()
            .enumerate()
            .filter(|(i, _)| visible(*i))
            .flat_map(|(_, t)| t)
        {
            let q = project(p);
            for i in 0..2 {
                lo[i] = lo[i].min(q[i]);
                hi[i] = hi[i].max(q[i]);
            }
        }
        let span = (hi[0] - lo[0]).max(hi[1] - lo[1]);
        if !span.is_finite() || span <= 0. {
            return Err("模型无可见范围".into());
        }
        let scale = 0.91 * size as f64 / span;
        let screen = |p| {
            let mut q = project(p);
            for i in 0..2 {
                q[i] = (q[i] - (hi[i] + lo[i]) * 0.5) * scale + size as f64 * 0.5;
            }
            q
        };
        let mut depth = vec![f64::NEG_INFINITY; size * size];
        let light = unit(std::array::from_fn(|i| {
            eye[i] - 0.55 * down[i] - 0.3 * right[i]
        }));
        let lighting = Light::new(eye, light);
        for (face, triangle) in self.mesh.positions.iter().enumerate() {
            if !visible(face) {
                continue;
            }
            let [a, b, c] = triangle.map(screen);
            let det = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
            if det.abs() < 1e-10 {
                continue;
            }
            let range = |i: usize| {
                let start = a[i].min(b[i]).min(c[i]).floor() as usize;
                let end = a[i].max(b[i]).max(c[i]).ceil() as usize;
                start..end.min(size)
            };
            let colors = self
                .colors
                .get(&self.mesh.materials[face])
                .filter(|_| self.mesh.valid[face] != 0);
            let uv = self.mesh.uv[face];
            let slot = self.mesh.materials[face];
            let surface = self.comparison.as_ref().map(|pair| {
                let fallback = pair.factors.get(&slot).copied().unwrap_or([145,148,153,0,160]);
                (pair.maps.get(&slot), fallback)
            });
            let lights = self.mesh.shading[face].map(|n| 0.54 + 0.52 * dot(n, light).max(0.));
            for y in range(1) {
                for x in range(0) {
                    let dx = x as f64 + 0.5 - a[0];
                    let dy = y as f64 + 0.5 - a[1];
                    let u = (dx * (c[1] - a[1]) - dy * (c[0] - a[0])) / det;
                    let v = (dy * (b[0] - a[0]) - dx * (b[1] - a[1])) / det;
                    if u < -1e-9 || v < -1e-9 || u + v > 1.000000001 {
                        continue;
                    }
                    let weights = [1. - u - v, u, v];
                    let z = dot(weights, [a[2], b[2], c[2]]);
                    if z <= depth[y * size + x] {
                        continue;
                    }
                    depth[y * size + x] = z;
                    if let Some(g) = guide.as_mut() {
                        let slot = if self.mesh.valid[face] != 0 {
                            self.mesh.materials[face]
                        } else {
                            -1
                        };
                        if let Some(color) = g.shade(
                            y * size + x,
                            slot,
                            dot(weights, uv.map(|p| p[0])),
                            1. - dot(weights, uv.map(|p| p[1])),
                        ) {
                            pixels[y * stride + x] = color;
                            continue;
                        }
                    }
                    let sample = colors.map(|tex| {
                        let at = |n: f64| {
                            let local = if (0.0..=1.0).contains(&n) { n } else { n.rem_euclid(1.) };
                            ((local * 512.) as usize).min(511)
                        };
                        let s = at(dot(weights, uv.map(|p| p[0])));
                        let t = at(1. - dot(weights, uv.map(|p| p[1])));
                        let index = t * 512 + s;
                        (tex[index], index)
                    });
                    let pixel = y * stride + x;
                    if let Some((map, fallback)) = surface {
                        let material = match (sample, map) {
                            (Some(([r, g, b], index)), Some(map)) => {
                                let [m, s] = map[index];
                                [r, g, b, m, s]
                            }
                            _ => fallback,
                        };
                        let normals = self.mesh.shading[face];
                        let normal = std::array::from_fn(|i| dot(weights, normals.map(|n| n[i])));
                        let [clay, shaded] = lighting.pair(normal, material);
                        pixels[pixel] = clay;
                        pixels[pixel + size * stride] = shaded;
                    } else {
                        let rgb = sample.map_or([145, 148, 153], |(rgb, _)| rgb);
                        let strength = dot(weights, lights);
                        pixels[pixel] = rgb.map(|c| (c as f64 * strength).round() as u8);
                    }
                }
            }
        }
        Ok(())
    }
}
