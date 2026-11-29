//! Convert an explicitly uploaded OBJ/MTL bundle to a registered-ready GLB.

use crate::glb_binary::write_glb;
use crate::mesh_vectors::{cross, difference, dot, Point};
use crate::obj_material::{read_materials, write_material};
use encoding_rs::GB18030;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Value};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const DEFAULT_MATERIAL: &str = "默认材质";
const DEFAULT_OBJECT: &str = "物体";
const MAX_GLB: usize = 128 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    obj: PathBuf,
    out: PathBuf,
    material: Option<String>,
    attachments: Vec<Attachment>,
    up_axis: String,
    #[serde(default = "preserve_by_default")]
    preserve_textures: bool,
}

#[derive(Deserialize)]
struct Attachment {
    name: String,
    path: PathBuf,
}

fn preserve_by_default() -> bool { true }

fn decode(bytes: &[u8]) -> Result<Cow<'_, str>> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let prefix = &bytes[..bytes.len().min(256 * 1024)];
    match std::str::from_utf8(prefix) {
        Err(error) if error.error_len().is_some_and(|n| error.valid_up_to() + n < prefix.len()) => {
            GB18030.decode_without_bom_handling_and_without_replacement(bytes)
                .ok_or_else(|| "OBJ／MTL 不是有效的 GB18030 文本".into())
        }
        _ => Ok(Cow::Borrowed(std::str::from_utf8(bytes)
            .map_err(|_| "OBJ／MTL 不是有效的 UTF-8 文本")?)),
    }
}

fn without_comment(line: &str) -> &str {
    // A literal "#" belongs to a mesh name or a quoted texture path.
    let (mut quoted, mut previous) = (false, ' ');
    for (index, char) in line.char_indices() {
        if char == '"' && previous != '\\' {
            quoted = !quoted;
        } else if char == '#' && !quoted && previous.is_whitespace() {
            return &line[..index];
        }
        previous = char;
    }
    line
}

pub(crate) fn statements(path: &Path, mut apply: impl FnMut(&str, &str) -> Result<()>) -> Result<()> {
    let data = fs::read(path)?;
    let source = decode(&data)?;
    let mut continued = String::new();
    for (index, line) in source.lines().flat_map(|line| line.split('\r')).enumerate() {
        let joined;
        let line = if continued.is_empty() { line } else {
            joined = format!("{continued}{line}");
            &joined
        };
        let line = without_comment(line).trim();
        if line.len() > 65536 && line.chars().count() > 65536 {
            return Err(format!("OBJ／MTL 第 {} 行过长", index + 1).into());
        }
        if let Some(next) = line.strip_suffix('\\') {
            continued = format!("{next} ");
            continue;
        }
        continued.clear();
        if !line.is_empty() {
            let (kind, rest) = line.split_once(char::is_whitespace).unwrap_or((line, ""));
            apply(kind, rest.trim()).map_err(|error| -> Box<dyn std::error::Error> {
                format!("OBJ／MTL 第 {} 行：{error}", index + 1).into()
            })?;
        }
    }
    if !continued.is_empty() {
        return Err("OBJ／MTL 的续行不完整".into());
    }
    Ok(())
}

pub(crate) fn values(text: &str, count: usize) -> Result<Vec<f64>> {
    let values: Vec<_> = text.split_whitespace().map(str::parse::<f64>).collect::<std::result::Result<_, _>>()
        .map_err(|_| "坐标或材质数值无效")?;
    if values.len() < count || values.iter().any(|value| !value.is_finite() || value.abs() > 1e12) {
        return Err("坐标或材质数值无效".into());
    }
    Ok(values)
}

fn obj_index(text: &str, count: usize) -> Result<usize> {
    let index: i64 = text.parse().map_err(|_| "顶点、UV 或法线编号无效")?;
    let index = if index > 0 { index - 1 } else if index < 0 { count as i64 + index } else { -1 };
    if !(0..count as i64).contains(&index) {
        return Err("顶点、UV 或法线编号超出范围".into());
    }
    Ok(index as usize)
}

#[derive(Clone, Copy)]
struct Corner {
    vertex: usize,
    uv: Option<usize>,
    normal: Option<usize>,
}

fn corners(text: &str, counts: [usize; 3]) -> Result<Vec<Corner>> {
    let mut vertices = HashSet::new();
    let mut corners = Vec::new();
    for entry in text.split_whitespace() {
        let mut fields = entry.split('/');
        let vertex = obj_index(fields.next().unwrap(), counts[0])?;
        let optional = |text: Option<&str>, count| {
            text.filter(|s| !s.is_empty()).map(|s| obj_index(s, count)).transpose()
        };
        let uv = optional(fields.next(), counts[1])?;
        let normal = optional(fields.next(), counts[2])?;
        if fields.next().is_some() { return Err("面角引用格式无效".into()); }
        if !vertices.insert(vertex) || corners.len() == 256 {
            return Err("每个面须包含 3–256 个不同顶点".into());
        }
        corners.push(Corner { vertex, uv, normal });
    }
    if corners.len() < 3 { return Err("每个面须包含 3–256 个不同顶点".into()); }
    if corners.iter().any(|corner| corner.uv.is_some() != corners[0].uv.is_some()) {
        return Err("同一个面的 UV 引用不完整".into());
    }
    Ok(corners)
}

fn cross2([ax, ay]: [f64; 2], [bx, by]: [f64; 2], [cx, cy]: [f64; 2]) -> f64 {
    (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
}

fn triangulate(points: &[Point]) -> Result<(Vec<[usize; 3]>, Point)> {
    let local: Vec<_> = points.iter().map(|&point| difference(point, points[0])).collect();
    let mut normal = [0.; 3];
    for (&a, &b) in local.iter().zip(local.iter().cycle().skip(1)) {
        for (output, value) in normal.iter_mut().zip(cross(a, b)) { *output += value; }
    }
    let extent = local.as_flattened().iter().map(|n| n.abs()).fold(0.0, f64::max);
    let epsilon = (extent * extent * 1e-12).max(1e-28);
    if dot(normal, normal).sqrt() <= epsilon {
        return Err("面退化或自交".into());
    }
    if points.len() == 3 { return Ok((vec![[0, 1, 2]], normal)); }
    let mut plane_axis = 0;
    for axis in 1..3 {
        if normal[axis].abs() > normal[plane_axis].abs() { plane_axis = axis; }
    }
    let plane: Vec<_> = local.iter().map(|&[x, y, z]| match plane_axis {
        0 => [y, z], 1 => [x, z], _ => [x, y],
    }).collect();
    let signed: f64 = plane.iter().zip(plane.iter().cycle().skip(1))
        .map(|(a, b)| a[0] * b[1] - b[0] * a[1]).sum();
    let winding = if signed > 0. { 1. } else { -1. };
    let turn = |a, b, c| winding * cross2(plane[a], plane[b], plane[c]);
    let mut remaining: Vec<_> = (0..plane.len()).collect();
    let mut triangles = Vec::with_capacity(points.len() - 2);
    while remaining.len() > 3 {
        let count = remaining.len();
        let ear = remaining.iter().enumerate().find_map(|(index, &b)| {
            let (a, c) = (remaining[(index + count - 1) % count], remaining[(index + 1) % count]);
            let triangle = [a, b, c];
            if turn(a, b, c) <= epsilon { return None; }
            let inside = remaining.iter().copied().filter(|other| !triangle.contains(other)).any(|p| {
                turn(a, b, p) >= -epsilon && turn(b, c, p) >= -epsilon && turn(c, a, p) >= -epsilon
            });
            (!inside).then_some((index, triangle))
        }).ok_or("无法三角化面，请检查自交或重叠边")?;
        triangles.push(ear.1);
        remaining.remove(ear.0);
    }
    let [a, b, c] = remaining[..] else { unreachable!() };
    if turn(a, b, c) <= epsilon { return Err("三角化产生退化面".into()); }
    triangles.push([a, b, c]);
    Ok((triangles, normal))
}

struct Face {
    corners: Vec<Corner>,
    triangles: Vec<[usize; 3]>,
    normal: Point,
    material: usize,
    smoothing: Option<usize>,
}

struct Object {
    name: String,
    faces: Vec<Face>,
}

struct Obj {
    points: Vec<Point>,
    uv: Vec<[f64; 2]>,
    normals: Vec<Point>,
    objects: Vec<Object>,
    libraries: Vec<String>,
    materials: IndexMap<String, ()>,
}

fn name_or<'a>(name: &'a str, default: &'a str) -> &'a str {
    if name.is_empty() { default } else { name }
}

impl Obj {
    fn read(file: &Path) -> Result<Self> {
        let mut model = Self {
            points: Vec::new(), uv: Vec::new(), normals: Vec::new(),
            objects: vec![Object { name: DEFAULT_OBJECT.into(), faces: Vec::new() }],
            libraries: Vec::new(), materials: IndexMap::from([(DEFAULT_MATERIAL.into(), ())]),
        };
        let mut smoothing_names = IndexMap::<String, ()>::new();
        let (mut explicit_object, mut smoothing, mut material, mut count) = (false, None, 0, 0);
        statements(file, |kind, text| {
            match kind {
                "v" => {
                    let coords = values(text, 3)?;
                    let w = if coords.len() == 4 { coords[3] } else { 1.0 };
                    if w == 0.0 { return Err("齐次顶点的 w 不能为零".into()); }
                    let point = [coords[0] / w, coords[1] / w, coords[2] / w];
                    if point.iter().any(|value| !value.is_finite()) {
                        return Err("OBJ 顶点或 UV 超出可表示范围".into());
                    }
                    model.points.push(point);
                }
                "vt" => {
                    let uv = values(text, 2)?;
                    model.uv.push([uv[0], 1.0 - uv[1]]);
                }
                "vn" => {
                    let n = values(text, 3)?;
                    model.normals.push([n[0], n[1], n[2]]);
                }
                "o" | "g" if kind == "o" || !explicit_object => {
                    explicit_object |= kind == "o";
                    let name = name_or(text, DEFAULT_OBJECT).chars().take(250).collect();
                    let object = model.objects.last_mut().unwrap();
                    if object.faces.is_empty() {
                        object.name = name;
                    } else {
                        model.objects.push(Object { name, faces: Vec::new() });
                    }
                }
                "usemtl" => {
                    let label = name_or(text.trim_matches('"'), DEFAULT_MATERIAL);
                    if label.chars().count() > 250 { return Err("材质名称超过 250 字".into()); }
                    material = model.materials.insert_full(label.into(), ()).0;
                }
                "mtllib" if !text.is_empty() => model.libraries.push(text.to_owned()),
                "s" => {
                    smoothing = (!text.is_empty() && text != "0" && !text.eq_ignore_ascii_case("off"))
                        .then(|| smoothing_names.insert_full(text.to_owned(), ()).0);
                }
                "f" => {
                    let corners = corners(text, [model.points.len(), model.uv.len(), model.normals.len()])?;
                    let points: Vec<_> = corners.iter().map(|corner| model.points[corner.vertex]).collect();
                    let (triangles, normal) = triangulate(&points)?;
                    count += triangles.len();
                    if count > 1_000_000 { return Err("最多支持 100 万个三角形".into()); }
                    model.objects.last_mut().unwrap().faces.push(Face { corners, triangles, normal, material, smoothing });
                }
                _ => {}
            }
            if model.points.len().max(model.uv.len()).max(model.normals.len()) > 3_000_000 || model.objects.len() > 10_000 {
                return Err("OBJ 的顶点、UV、法线或物体数量过多".into());
            }
            Ok(())
        })?;
        if count == 0 { return Err("OBJ 中没有网格面".into()); }
        Ok(model)
    }
}

#[derive(Default)]
pub(crate) struct GlbBuilder {
    binary: Vec<u8>,
    views: Vec<Value>,
    accessors: Vec<Value>,
    nodes: Vec<Value>,
    meshes: Vec<Value>,
    materials: Vec<Value>,
    images: Vec<Value>,
    textures: Vec<Value>,
}

impl GlbBuilder {
    fn view(&mut self, bytes: &[u8], target: Option<u32>) -> Result<usize> {
        let index = self.views.len();
        let mut view = json!({"buffer":0, "byteOffset":self.binary.len(), "byteLength":bytes.len()});
        if let Some(target) = target { view["target"] = json!(target); }
        let length = self.binary.len().checked_add(bytes.len().next_multiple_of(4))
            .filter(|n| *n <= MAX_GLB).ok_or("转换后的模型超过 128 MiB")?;
        self.binary.extend_from_slice(bytes);
        self.binary.resize(length, 0);
        self.views.push(view);
        Ok(index)
    }

    fn vectors<const N: usize>(&mut self, vectors: &[[f32; N]], groups: Option<&[u32]>) -> Result<usize> {
        let mut bytes = Vec::with_capacity(size_of_val(vectors));
        let (mut low, mut high) = ([f32::INFINITY; N], [f32::NEG_INFINITY; N]);
        for vector in vectors {
            for (axis, &value) in vector.iter().enumerate() {
                if !value.is_finite() { return Err("OBJ 顶点或 UV 超出可表示范围".into()); }
                bytes.extend_from_slice(&value.to_le_bytes());
                if groups.is_some() {
                    if value < low[axis] { low[axis] = value; }
                    if value > high[axis] { high[axis] = value; }
                }
            }
        }
        let mut entry = json!({"bufferView":self.view(&bytes,Some(34962))?, "componentType":5126,
            "count":vectors.len(), "type":format!("VEC{N}")});
        if let Some(groups) = groups {
            entry["extras"] = json!({"arachneVertexGroups":groups});
            entry["min"] = json!(&low[..]);
            entry["max"] = json!(&high[..]);
        }
        let index = self.accessors.len();
        self.accessors.push(entry);
        Ok(index)
    }

    fn indices(&mut self, indices: &[u32]) -> Result<usize> {
        let bytes: Vec<_> = indices.iter().flat_map(|index| index.to_le_bytes()).collect();
        let view = self.view(&bytes, Some(34963))?;
        let index = self.accessors.len();
        self.accessors.push(json!({"bufferView":view, "componentType":5125, "count":indices.len(), "type":"SCALAR"}));
        Ok(index)
    }

    pub(crate) fn texture(&mut self, label: String, bytes: &[u8]) -> Result<Value> {
        let view = self.view(bytes, None)?;
        let id = self.textures.len();
        self.textures.push(json!({"source":self.images.len()}));
        self.images.push(json!({"name":label, "bufferView":view, "mimeType":"image/png"}));
        Ok(json!({"index":id}))
    }

    fn write(self, path: &Path) -> Result<()> {
        let roots: Vec<_> = (0..self.nodes.len()).collect();
        let mut scene = json!({"asset":{"version":"2.0","generator":"Arachne OBJ Import"}, "scene":0,
            "scenes":[{"nodes":roots}], "nodes":self.nodes, "meshes":self.meshes, "materials":self.materials,
            "buffers":[{"byteLength":self.binary.len()}], "bufferViews":self.views, "accessors":self.accessors});
        if !self.images.is_empty() {
            scene["images"] = json!(self.images);
            scene["textures"] = json!(self.textures);
        }
        let metadata = serde_json::to_vec(&scene)?;
        if metadata.len().next_multiple_of(4) + self.binary.len() + 28 > MAX_GLB {
            return Err("转换后的模型超过 128 MiB".into());
        }
        write_glb(path, &metadata, &self.binary)?;
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum SplitNormal {
    Authored(usize), Smooth(usize), Flat(usize),
}

#[derive(Default)]
struct Group {
    indices: Vec<u32>,
    faces: Vec<usize>,
}

struct BuiltMesh {
    positions: Vec<[f32; 3]>,
    uv: Vec<[f32; 2]>,
    normals: Vec<[f32; 3]>,
    welded: Vec<u32>,
    primitives: IndexMap<(usize, bool), Group>,
}

fn mesh(model: &Obj, object: &Object, z_up: bool) -> BuiltMesh {
    let orient = |[x, y, z]: Point| if z_up { [x, z, -y] } else { [x, y, z] }.map(|part| part as f32);
    let mut smooth = HashMap::<(usize, usize), Point>::new();
    for face in &object.faces {
        if let Some(group) = face.smoothing {
            for corner in &face.corners {
                let normal = smooth.entry((corner.vertex, group)).or_default();
                for (slot, amount) in normal.iter_mut().zip(face.normal) { *slot += amount; }
            }
        }
    }
    let mut result = BuiltMesh { positions: Vec::new(), uv: Vec::new(), normals: Vec::new(),
        welded: Vec::new(), primitives: IndexMap::new() };
    let (mut vertices, mut welded) = (HashMap::new(), HashMap::new());
    for (face_id, face) in object.faces.iter().enumerate() {
        let has_uv = face.corners[0].uv.is_some();
        let primitive = result.primitives.entry((face.material, has_uv)).or_default();
        let polygon = primitive.indices.len() / 3;
        primitive.faces.extend(std::iter::repeat_n(polygon, face.triangles.len()));
        let references: Vec<_> = face.corners.iter().map(|&Corner { vertex, uv, normal }| {
            let split = if let Some(normal) = normal { SplitNormal::Authored(normal) }
                else if let Some(group) = face.smoothing { SplitNormal::Smooth(group) }
                else { SplitNormal::Flat(face_id) };
            *vertices.entry((vertex, uv, split)).or_insert_with(|| {
                let index = result.positions.len() as u32;
                result.positions.push(orient(model.points[vertex]));
                result.uv.push(uv.map_or([0.; 2], |index| model.uv[index].map(|v| v as f32)));
                let mut value = match split {
                    SplitNormal::Authored(n) => model.normals[n],
                    SplitNormal::Smooth(group) => smooth[&(vertex, group)],
                    SplitNormal::Flat(_) => face.normal,
                };
                let mut length = dot(value, value).sqrt();
                if length < 1e-20 {
                    value = face.normal;
                    length = dot(value, value).sqrt();
                }
                result.normals.push(orient(value.map(|part| part / length)));
                result.welded.push(*welded.entry(vertex).or_insert(index));
                index
            })
        }).collect();
        primitive.indices.extend(face.triangles.iter().flatten().map(|&index| references[index]));
    }
    result
}

pub fn import_obj(config: &Path) -> Result<Option<usize>> {
    let Config { obj, out, material, attachments, up_axis, preserve_textures } =
        serde_json::from_slice(&fs::read(config)?)?;
    let z_up = match up_axis.as_str() {
        "y" => false, "z" => true, _ => return Err("请选择 OBJ 的竖直轴".into()),
    };
    let model = Obj::read(&obj)?;
    let files = crate::obj_material::attachment_paths(
        attachments.into_iter().map(|file| (file.name, file.path)))?;
    let properties = read_materials(&model.libraries, &files, preserve_textures)?;
    let paintable: HashSet<_> = model.objects.iter().flat_map(|object| &object.faces)
        .filter_map(|face| face.corners[0].uv.is_some().then_some(face.material)).collect();
    if paintable.is_empty() {
        return Err("OBJ 没有可用的 UV，请先在建模软件中展开 UV".into());
    }
    let selected = material.as_ref().map(|name| model.materials.get_index_of(name)
        .filter(|key| paintable.contains(key)).ok_or("所选 OBJ 材质没有可用的 UV")).transpose()?;
    let mut output = GlbBuilder::default();
    let mut slots = HashMap::new();
    for object in model.objects.iter().filter(|object| !object.faces.is_empty()) {
        let mesh = mesh(&model, object, z_up);
        let position = output.vectors(&mesh.positions, Some(&mesh.welded))?;
        let normal = output.vectors(&mesh.normals, None)?;
        let uv = output.vectors(&mesh.uv, None)?;
        let mut primitives = Vec::new();
        for ((key, has_uv), group) in mesh.primitives {
            let mut attributes = json!({"POSITION":position, "NORMAL":normal});
            if has_uv { attributes["TEXCOORD_0"] = json!(uv); }
            let indices = output.indices(&group.indices)?;
            let slot = if let Some(&slot) = slots.get(&(key, has_uv)) { slot } else {
                let name = model.materials.get_index(key).unwrap().0;
                let label = if !has_uv && paintable.contains(&key) { format!("{name} · 无 UV") }
                    else { name.to_owned() };
                let slot = output.materials.len();
                let data = write_material(&mut output, &label, properties.get(name), &files, preserve_textures && has_uv)?;
                output.materials.push(data);
                slots.insert((key, has_uv), slot);
                slot
            };
            primitives.push(json!({"attributes":attributes, "indices":indices, "material":slot,
                "extras":{"arachneFaceGroups":group.faces}}));
        }
        output.nodes.push(json!({"name":object.name,"mesh":output.meshes.len()}));
        output.meshes.push(json!({"primitives":primitives}));
    }
    output.write(&out)?;
    Ok(selected.map(|key| slots[&(key, true)]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document_png::glb_png_rgba;
    use crate::glb_binary::split_glb;
    use crate::registered_glb::RegisteredGlb;

    #[test]
    fn legacy_obj_keeps_concave_polygon_identity_and_resolves_named_mtl_maps() {
        let folder = std::env::temp_dir().join(format!("arachne-obj-{}", std::process::id()));
        fs::create_dir(&folder).unwrap();
        let (obj, mtl, texture, out) = (folder.join("in.obj"), folder.join("side.mtl"),
            folder.join("side.png"), folder.join("out.glb"));
        let source = concat!("mtllib STRASSE.mtl\r\n", "o 弯翼#01\r\n", "s 1\r\n",
            "v -1 -1 0\r\nv 1 -1 0\r\nv 1 1 0\r\nv 0 0 0\r\nv -1 1 0\r\n",
            "vt 0 0\r\nvt 1 0\r\nvt 1 1\r\nvt .5 .5\r\nvt 0 1\r\n",
            "usemtl 外壳\r\n", "f -5/-5 -4/-4 -3/-3 \\\r\n -2/-2 -1/-1 # 续行\r\n",
            "o 内支架\r\n", "f 1 2 4\r\n");
        let (object_bytes, _, failed) = encoding_rs::GBK.encode(source);
        assert!(!failed);
        fs::write(&obj, object_bytes).unwrap();
        fs::write(&mtl, "\u{feff}newmtl 外壳\nmap_Kd \"表面 E\u{301}.PNG\"\n").unwrap();
        let mut info = png::Info::with_size(2, 1);
        info.color_type = png::ColorType::Rgba;
        let row = [100, 20, 10, 255, 12, 150, 40, 64];
        let png = crate::document_png::encode(info, false, |_| &row).unwrap();
        fs::write(&texture, png).unwrap();

        let file = folder.join("input.json");
        let attach = json!([{"name":"Straße.mtl","path":&mtl},{"name":"表面 É.png","path":&texture}]);
        fs::write(&file, serde_json::to_vec(&json!({"obj":obj,"out":out,"material":"外壳",
            "upAxis":"z","attachments":attach})).unwrap()).unwrap();
        assert_eq!(import_obj(&file).unwrap(), Some(0));
        let bytes = fs::read(out).unwrap();
        fs::remove_dir_all(folder).unwrap();

        let model = RegisteredGlb::parse(&bytes).unwrap();
        let part = model.primitive(&model.plan.primitives[0]).unwrap();
        assert_eq!(part.positions.vector::<3>(0), [-1., 0., 1.]);
        assert_eq!(part.uv.as_ref().unwrap().vector::<2>(3), [0.5, 0.5]);
        assert_eq!(part.triangle_indices(), [[1, 2, 3], [0, 1, 3], [0, 3, 4]]);
        let (metadata, binary) = split_glb(&bytes).unwrap();
        let scene: Value = serde_json::from_slice(metadata).unwrap();
        assert_eq!(scene["nodes"][0]["name"], "弯翼#01");
        assert_eq!(scene["meshes"][0]["primitives"][0]["extras"]["arachneFaceGroups"], json!([0,0,0]));
        assert_eq!(scene["materials"][1]["name"], "外壳 · 无 UV");
        assert!(scene["materials"][1]["pbrMetallicRoughness"].get("baseColorTexture").is_none());
        let view = &scene["bufferViews"][scene["images"][0]["bufferView"].as_u64().unwrap() as usize];
        let start = view["byteOffset"].as_u64().unwrap() as usize;
        let end = start + view["byteLength"].as_u64().unwrap() as usize;
        assert_eq!(glb_png_rgba(&binary[start..end]).unwrap().1.as_flattened(), row);
    }
}
