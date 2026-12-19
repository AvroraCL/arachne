//! Exact source dimensions are useful only as long as the evaluated geometry agrees.
//! Rebuild just the generator payload, independent of UVs, labels, paint and normals.
use super::{worlds, Matrix, Result, ScenePlan};
use crate::{
    glb_binary::{split_glb, write_glb, AccessorDirectory, Rows},
    part_scene::{self, Material, Part, Shape},
};
use serde_json::{json, Value};
use std::{collections::HashMap, fs, path::Path};

fn index(v: &Value) -> Result<usize> {
    Ok(usize::try_from(v.as_u64().ok_or("缺少网格索引")?)?)
}

struct Geometry<'a> {
    doc: &'a Value,
    directory: AccessorDirectory,
    bin: &'a [u8],
}
impl<'a> Geometry<'a> {
    fn new(doc: &'a Value, bytes: &'a [u8]) -> Result<Self> {
        let (meta, bin) = split_glb(bytes).map_err(|_| "无效 GLB")?;
        Ok(Self {
            doc,
            directory: serde_json::from_slice(meta)?,
            bin,
        })
    }
    fn primitive(&self, n: usize) -> Result<&Value> {
        let m = index(&self.doc["nodes"][n]["mesh"])?;
        let p = &self.doc["meshes"][m]["primitives"];
        if p.as_array().map(Vec::len) != Some(1)
            || !p[0]["targets"].is_null()
            || !p[0]["mode"].is_null() && p[0]["mode"] != 4
        {
            return Err("部件包含多图元、形态键或非三角面".into());
        }
        Ok(&p[0])
    }
    fn rows(&self, i: &Value, width: usize) -> Result<Rows<'_>> {
        let entry = self
            .directory
            .accessors
            .get(index(i)?)
            .ok_or("无效访问器")?;
        Ok(Rows::read(self.bin, &self.directory, entry, width)?)
    }
}

fn generate(part: &Part) -> Result<(Value, Vec<u8>)> {
    let mut bytes = Vec::new();
    part_scene::write_sized(std::slice::from_ref(part), &mut bytes, true)?;
    let meta = split_glb(&bytes).map_err(|_| "生成几何失败")?.0;
    Ok((serde_json::from_slice(meta)?, bytes))
}

fn recipe(g: &Geometry, n: usize, mut pose: Matrix) -> Result<(Part, Value, [f64; 3])> {
    let node = &g.doc["nodes"][n];
    let spec = &node["extras"]["arachnePart"];
    if spec["version"] != 1
        || spec["units"] != "m"
        || !spec["id"]
            .as_str()
            .is_some_and(crate::file_hash::valid_sha256)
    {
        return Err("没有可核验的参数源稿".into());
    }
    if !node["skin"].is_null() || !node["extensions"]["EXT_mesh_gpu_instancing"].is_null() {
        return Err("不支持蒙皮或实例化网格".into());
    }
    let part = Part {
        name: node["name"].as_str().unwrap_or("Part").to_owned(),
        shape: serde_json::from_value(spec["shape"].clone())?,
        size: serde_json::from_value(spec["size"].clone())?,
        radius: serde_json::from_value(spec["radius"].clone())?,
        bevel: serde_json::from_value(spec["bevel"].clone())?,
        position: [0.; 3],
        rotation: [0.; 3],
        material: Material::default(),
    };
    if !matches!(part.shape, Shape::Cube | Shape::Cylinder | Shape::Ring)
        || (part.shape == Shape::Cylinder && part.size[0] != part.size[2])
    {
        return Err("仅支持长方体、正圆柱和带孔圆环".into());
    }
    let (doc, bytes) = generate(&part)?;
    let original = Geometry::new(&doc, &bytes)?;
    let a = g.primitive(n)?;
    let b = original.primitive(0)?;
    for (path, width) in [("/attributes/POSITION", 3), ("/indices", 1)] {
        let actual = g.rows(a.pointer(path).ok_or("缺少几何数据")?, width)?;
        let expected = original.rows(b.pointer(path).unwrap(), width)?;
        if actual.component != expected.component || !actual.rows().eq(expected.rows()) {
            return Err("顶点或拓扑已改变，原参数不再匹配".into());
        }
    }
    // Remove the GLB generator's normalization exactly once. A box/cylinder uses
    // a unit mesh while profiled primitives already contain physical dimensions.
    let scale: [f64; 3] = serde_json::from_value(doc["nodes"][0]["scale"].clone())?;
    for row in &mut pose {
        for c in 0..3 {
            row[c] /= scale[c];
        }
    }
    // Normalize ordinary object scaling, but never silently turn a cylinder
    // into an ellipse or a circular fillet into a varying-radius blend.
    let mut factors = [1.; 3];
    for c in 0..3 {
        let k = pose[0][c].hypot(pose[1][c]).hypot(pose[2][c]);
        if !k.is_finite() || k < 1e-12 {
            return Err("无效的缩放".into());
        }
        for row in &mut pose {
            row[c] /= k;
        }
        if (k - 1.).abs() > 1e-7 {
            factors[c] = k;
        }
    }
    let same = |x: f64, y: f64| (x - y).abs() <= 1e-7 * x.max(y);
    if (part.shape != Shape::Cube || part.bevel.is_some()) && !same(factors[0], factors[2])
        || part.bevel.is_some() && !same(factors[0], factors[1])
    {
        return Err("非等比缩放改变了圆形轮廓".into());
    }
    if part.shape != Shape::Cube {
        factors[2] = factors[0];
    }
    for a in 0..3 {
        for b in a..3 {
            let dot = (0..3).map(|r| pose[r][a] * pose[r][b]).sum::<f64>();
            if !dot.is_finite() || (dot - if a == b { 1. } else { 0. }).abs() > 1e-6 {
                return Err("部件有额外缩放或剪切，请用尺寸参数修改".into());
            }
        }
    }
    let mut checked = doc["nodes"][0]["extras"]["arachnePart"].clone();
    checked["id"] = spec["id"].clone();
    checked["node"] = json!(n);
    checked["name"] = json!(part.name);
    if factors != [1.; 3] {
        let size: [f64; 3] = std::array::from_fn(|i| part.size[i] * factors[i]);
        checked["size"] = json!(size);
        for key in ["radius", "bevel"] {
            if let Some(r) = checked[key].as_f64() {
                checked[key] = json!(r * factors[0]);
            }
        }
        checked["objectScale"] = json!(factors);
    }
    checked["placement"] = json!(pose);
    Ok((part, checked, scale))
}

pub(super) fn inspect(input: &Path, doc: &Value, plan: &ScenePlan) -> Result<Value> {
    let bytes = fs::read(input)?;
    let g = Geometry::new(doc, &bytes)?;
    let world = worlds(plan);
    let mut parts = Vec::new();
    let mut issues = Vec::new();
    let mut ids = HashMap::new();
    for n in &plan.nodes {
        if let Some(id) = doc["nodes"][n.id]["extras"]["arachnePart"]["id"].as_str() {
            *ids.entry(id).or_insert(0) += 1;
        }
    }
    let mut groups = Vec::new();
    for n in &plan.nodes {
        let node = &doc["nodes"][n.id];
        let parent = (n.parent >= 0).then_some(n.parent);
        if node["mesh"].is_null() {
            if node["children"].is_array() {
                groups.push(json!({"node":n.id,"parent":parent,"name":node["name"]}));
            }
            continue;
        }
        match recipe(&g, n.id, world[&n.id]) {
            Ok((_, mut part, _)) if ids[part["id"].as_str().unwrap()] == 1 => {
                part["parent"] = json!(parent);
                parts.push(part);
            }
            other => {
                let reason = other
                    .err()
                    .map_or_else(|| "部件标识重复".to_string(), |e| e.to_string());
                issues.push(json!({"node":n.id,"name":node["name"],"reason":reason}));
            }
        }
    }
    Ok(json!({"version":1,"units":"m","parts":parts,"issues":issues,"groups":groups}))
}

pub(super) fn resize(
    input: &Path,
    output: &Path,
    mut doc: Value,
    plan: &ScenePlan,
    id: usize,
    size: Option<[f64; 3]>,
    radius: Option<f64>,
    bevel: Option<f64>,
) -> Result<Value> {
    if !doc["asset"]["extras"]["arachneHardSurface"].is_null() {
        return Err("工程已有建模操作栈，不能直接覆盖基础几何".into());
    }
    let bytes = fs::read(input)?;
    let g = Geometry::new(&doc, &bytes)?;
    let (mut part, before, scale) = recipe(&g, id, worlds(plan)[&id])?;
    if !before["objectScale"].is_null() {
        return Err("请先还原物体缩放，再修改源尺寸".into());
    }
    if size.is_none() && radius.is_none() && bevel.is_none() {
        return Err("请指定尺寸、内孔半径或圆角".into());
    }
    if let Some(s) = size {
        part.size = s;
    }
    if let Some(r) = radius {
        part.radius = Some(r);
    }
    if let Some(b) = bevel {
        part.bevel = Some(b);
    }
    let (new, generated) = generate(&part)?;
    let other = Geometry::new(&new, &generated)?;
    let mut prim = g.primitive(id)?.clone();
    let fresh = other.primitive(0)?;
    if !g
        .rows(&prim["indices"], 1)?
        .rows()
        .eq(other.rows(&fresh["indices"], 1)?.rows())
    {
        return Err("改变拓扑会影响已有 UV，请在参数源稿中调整".into());
    }
    let node = &doc["nodes"][id];
    if node["children"].is_array() || !doc["animations"].is_null() {
        return Err("暂不调整带子节点或动画的部件".into());
    }
    let mesh = index(&node["mesh"])?;
    let mut binary = g.bin.to_vec();
    let mut next = new["nodes"][0]["extras"]["arachnePart"].clone();
    next["id"] = before["id"].clone();
    let new_scale: [f64; 3] = serde_json::from_value(new["nodes"][0]["scale"].clone())?;
    let mut local = plan.nodes.iter().find(|n| n.id == id).unwrap().local;
    for row in &mut local {
        for j in 0..3 {
            row[j] *= new_scale[j] / scale[j];
        }
    }
    let packed: [f64; 16] = std::array::from_fn(|i| local[i % 4][i / 4]);
    let n = doc["nodes"][id].as_object_mut().unwrap();
    for k in ["rotation", "translation", "scale"] {
        n.remove(k);
    }
    n.insert("matrix".into(), json!(packed));
    doc["nodes"][id]["extras"]["arachnePart"] = next;
    // Copy on write: equal parts may share the original accessor payload.
    for key in ["POSITION", "NORMAL"] {
        let mut a = new["accessors"][index(&fresh["attributes"][key])?].clone();
        let mut v = new["bufferViews"][index(&a["bufferView"])?].clone();
        let start = v["byteOffset"].as_u64().unwrap_or(0) as usize;
        let len = index(&v["byteLength"])?;
        v["byteOffset"] = json!(binary.len());
        binary.extend_from_slice(&other.bin[start..start + len]);
        let views = doc["bufferViews"].as_array_mut().unwrap();
        a["bufferView"] = json!(views.len());
        views.push(v);
        let acc = doc["accessors"].as_array_mut().unwrap();
        prim["attributes"][key] = json!(acc.len());
        acc.push(a);
    }
    if doc["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| n["mesh"] == mesh)
        .count()
        != 1
    {
        return Err("多个物体共用这个网格，请先创建独立副本".into());
    }
    doc["meshes"][mesh]["primitives"][0] = prim;
    doc["buffers"][0]["byteLength"] = json!(binary.len());
    write_glb(output, &serde_json::to_vec(&doc)?, &binary)?;
    let report = inspect(
        output,
        &doc,
        &ScenePlan::parse(&serde_json::to_vec(&doc)?, false)?,
    )?;
    let after = report["parts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["node"] == id)
        .ok_or("新几何回读校验失败")?;
    Ok(json!({"before":before,"after":after,"nodeIds":[id],"selection":[part.name]}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    #[test]
    fn editor_templates_have_verified_dimensions() {
        for shape in ["cube", "cylinder"] {
            let mut bytes = Vec::new();
            crate::write_editor_primitive_glb(shape, shape, &mut bytes).unwrap();
            let doc: Value = serde_json::from_slice(split_glb(&bytes).unwrap().0).unwrap();
            let geometry = Geometry::new(&doc, &bytes).unwrap();
            let mut scale = super::super::IDENTITY;
            scale[1][1] = 2.;
            let (_, part, _) = recipe(&geometry, 0, scale).unwrap();
            assert_eq!(part["size"][1], 4.);
            assert_eq!(part["shape"], shape);
        }
    }
    fn fixture() -> (Value, Vec<u8>, PathBuf) {
        let part:Part=serde_json::from_value(json!({"name":"Ring","shape":"ring","size":[0.03,0.004,0.03],"radius":0.005,"rotation":[23,37,69],"position":[0.023,0.034,-0.018]})).unwrap();
        let mut other = part.clone();
        other.name = "Sibling".into();
        let mut bytes = Vec::new();
        part_scene::write_sized(&[part, other], &mut bytes, true).unwrap();
        let doc = serde_json::from_slice(split_glb(&bytes).unwrap().0).unwrap();
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        (doc, bytes, path)
    }
    #[test]
    fn shared_geometry_is_detached_and_source_validated() {
        let (doc, bytes, path) = fixture();
        let plan = ScenePlan::parse(split_glb(&bytes).unwrap().0, false).unwrap();
        fs::write(&path, &bytes).unwrap();
        let out = path.with_extension("glb");
        assert!(resize(&path, &out, doc.clone(), &plan, 0, None, Some(0.016), None).is_err());
        assert!(!out.exists());
        let changed = resize(&path, &out, doc, &plan, 0, None, Some(0.006), None).unwrap();
        assert_eq!(changed["before"]["id"], changed["after"]["id"]);
        assert_eq!(
            changed["before"]["placement"],
            changed["after"]["placement"]
        );
        let (_, plan, doc) = super::super::read_scene(&out).unwrap();
        let report = inspect(&out, &doc, &plan).unwrap();
        assert_eq!(report["parts"][0]["radius"], 0.006);
        assert_eq!(report["parts"][1]["radius"], 0.005);
        assert_eq!(fs::read(&path).unwrap(), bytes);
        let mut stale = fs::read(&out).unwrap();
        let offset = stale.len() - split_glb(&stale).unwrap().1.len();
        let accessor = index(&doc["meshes"][0]["primitives"][0]["attributes"]["POSITION"]).unwrap();
        let view = index(&doc["accessors"][accessor]["bufferView"]).unwrap();
        stale[offset + index(&doc["bufferViews"][view]["byteOffset"]).unwrap()] ^= 1;
        fs::write(&out, stale).unwrap();
        let report = inspect(&out, &doc, &plan).unwrap();
        assert_eq!(report["issues"][0]["name"], "Ring");
        assert_eq!(report["parts"][0]["name"], "Sibling");
        fs::remove_file(out).unwrap();
        fs::remove_file(path).unwrap();
    }
}
