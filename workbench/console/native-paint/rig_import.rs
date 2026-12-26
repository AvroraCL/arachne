//! Convert glTF bindings into the editable animation document. The static
//! geometry pipeline still receives an ordinary GLB (no double skinning).
use crate::glb_binary::{split_glb, write_glb};
use crate::glb_registration::{names, Object};
use crate::model_matrix::{multiply, solve, Matrix, IDENTITY};
use crate::registered_glb::{GlbFile, RegisteredGlb};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::Path,
};

#[path = "rig_motion.rs"]
mod motion;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const BAD: &str = "角色绑定、权重或形态键数据无效";
fn index(v: &Value) -> Result<usize> {
    Ok(usize::try_from(v.as_u64().ok_or(BAD)?)?)
}
fn list(v: &Value) -> Result<&[Value]> {
    Ok(v.as_array().ok_or(BAD)?)
}
fn inv(m: Matrix) -> Result<Matrix> {
    Ok(solve(m, IDENTITY).ok_or(BAD)?)
}
fn column(m: Matrix) -> [f64; 3] {
    [m[0][3], m[1][3], m[2][3]]
}
fn up([x, y, z]: [f64; 3]) -> [f64; 3] {
    [x, -z, y]
}

#[derive(Default)]
struct Bone {
    inverse: Option<Matrix>,
    bindings: BTreeMap<String, BTreeMap<usize, f64>>,
    parent: Option<usize>,
}
struct Shape {
    node: usize,
    slot: usize,
    rest: f64,
    doc: Value,
}
struct Rig {
    bones: BTreeMap<usize, Bone>,
    shapes: Vec<Shape>,
    names: Vec<String>,
    world: Vec<Matrix>,
}

// Morph displacement accessors often have a zero base and only a handful of
// sparse overrides. Stream the ordered replacements without a full vertex copy.
fn shape_positions(
    model: &RegisteredGlb<'_>,
    src: &Value,
    id: usize,
    count: usize,
    mut visit: impl FnMut(usize, [f64; 3]) -> Result<()>,
) -> Result<()> {
    let spec = &src["accessors"][id];
    if index(&spec["count"])? != count || spec["type"] != "VEC3" {
        return Err(BAD.into());
    }
    if spec.get("sparse").is_none() && spec.get("bufferView").is_some() {
        let base = model.read(id, "VEC3", 3)?;
        for i in 0..count {
            visit(i, base.vector(i))?;
        }
        return Ok(());
    }
    if spec["componentType"] != 5126 || spec.get("normalized").is_some_and(|v| v != false) {
        return Err(BAD.into());
    }
    let stream = |view: &Value, len: usize, component: usize, columns: usize| -> Result<_> {
        let entry = serde_json::from_value(json!({
            "type":if columns == 3 { "VEC3" } else { "SCALAR" },
            "componentType":component, "count":len, "bufferView":index(&view["bufferView"])?,
            "byteOffset":view.get("byteOffset").map(index).transpose()?.unwrap_or(0)
        }))?;
        Ok(model.read_entry(&entry, columns)?)
    };
    let base = spec.get("bufferView").map(|_| stream(spec, count, 5126, 3)).transpose()?;
    let mut next = 0;
    if let Some(sparse) = spec.get("sparse") {
        let len = index(&sparse["count"])?;
        let code = index(&sparse["indices"]["componentType"])?;
        if len == 0 || len > count || !matches!(code, 5121 | 5123 | 5125) {
            return Err(BAD.into());
        }
        for field in ["indices", "values"] {
            let view = index(&sparse[field]["bufferView"])?;
            if src["bufferViews"][view].get("byteStride").is_some() {
                return Err(BAD.into());
            }
        }
        let ids = stream(&sparse["indices"], len, code, 1)?;
        let values = stream(&sparse["values"], len, 5126, 3)?;
        for row in 0..len {
            let i = ids.vertex_index(row).ok_or(BAD)?;
            if i < next || i >= count {
                return Err(BAD.into());
            }
            if let Some(base) = &base {
                for j in next..i {
                    visit(j, base.vector(j))?;
                }
            }
            visit(i, values.vector(row))?;
            next = i + 1;
        }
    }
    if let Some(base) = &base {
        for i in next..count {
            visit(i, base.vector(i))?;
        }
    }
    Ok(())
}

fn collect(model: &RegisteredGlb<'_>, src: &Value, names: Vec<String>) -> Result<Rig> {
    let mut world = vec![IDENTITY; names.len()];
    let mut parents = vec![None; names.len()];
    for n in &model.plan.nodes {
        parents[n.id] = usize::try_from(n.parent).ok();
        world[n.id] = multiply(parents[n.id].map_or(IDENTITY, |i| world[i]), n.local);
    }
    let mut bones = BTreeMap::<usize, Bone>::new();
    let mut shapes = Vec::<Shape>::new();
    let mut morphs = HashMap::new();
    let mut offsets = HashMap::<usize, usize>::new();
    let mut total = 0usize;
    for p in &model.plan.primitives {
        let node = &src["nodes"][p.node];
        let mesh = &src["meshes"][p.mesh];
        let prim = &mesh["primitives"][p.primitive];
        let attrs = &prim["attributes"];
        let name = &names[p.node];
        let count = model.primitive(p)?.positions.shape.count;
        let offset = offsets.entry(p.node).or_default();
        if let Some(id) = node.get("skin") {
            let skin = &src["skins"][index(id)?];
            let joints = list(&skin["joints"])?;
            let ibm = skin
                .get("inverseBindMatrices")
                .map(|id| -> Result<_> { Ok(model.read(index(id)?, "MAT4", 16)?) })
                .transpose()?;
            if joints.is_empty()
                || joints.len() > crate::capacity::BONES
                // As in ScenePlan, only the joint-indexed prefix is required.
                || ibm.as_ref().is_some_and(|m| m.shape.count < joints.len())
            {
                return Err(BAD.into());
            }
            let mut ids = Vec::new();
            let local = inv(world[p.node])?;
            for (i, joint) in joints.iter().enumerate() {
                let id = index(joint)?;
                if id >= names.len() {
                    return Err(BAD.into());
                }
                let matrix = if let Some(m) = &ibm {
                    let v = m.vector::<16>(i);
                    std::array::from_fn(|r| std::array::from_fn(|c| v[c * 4 + r]))
                } else {
                    IDENTITY
                };
                let inverse = multiply(matrix, local);
                let bone = bones.entry(id).or_default();
                if let Some(other) = bone.inverse {
                    if other
                        .iter()
                        .flatten()
                        .zip(inverse.iter().flatten())
                        .any(|(a, b)| (a - b).abs() > 1e-5)
                    {
                        return Err("共享骨骼有不同绑定空间，请先统一绑定姿态".into());
                    }
                }
                bone.inverse = Some(inverse);
                bone.bindings.entry(name.clone()).or_default();
                ids.push(id);
            }
            let sets = attrs
                .as_object()
                .ok_or(BAD)?
                .keys()
                .filter(|k| k.starts_with("JOINTS_"))
                .count();
            if sets == 0 || sets > 32 {
                return Err(BAD.into());
            }
            for k in 0..sets {
                let js = model.read(index(&attrs[format!("JOINTS_{k}")])?, "VEC4", 4)?;
                let ws = model.read(index(&attrs[format!("WEIGHTS_{k}")])?, "VEC4", 4)?;
                if js.shape.count != count || ws.shape.count != count {
                    return Err(BAD.into());
                }
                for v in 0..count {
                    for (j, w) in js.vector::<4>(v).into_iter().zip(ws.vector::<4>(v)) {
                        if !(0.0..=1.).contains(&w) || j < 0. || j.fract() != 0. {
                            return Err(BAD.into());
                        }
                        let id = *ids.get(j as usize).ok_or(BAD)?;
                        if w == 0. {
                            continue;
                        }
                        total += 1;
                        if total > crate::capacity::WEIGHTS {
                            return Err("蒙皮权重超出工程容量".into());
                        }
                        let binding = bones
                            .get_mut(&id)
                            .and_then(|b| b.bindings.get_mut(name))
                            .ok_or(BAD)?;
                        *binding.entry(*offset + v).or_default() += w;
                    }
                }
            }
        }
        if let Some(items) = prim.get("targets") {
            for (slot, t) in list(items)?.iter().enumerate() {
                let key = *morphs.entry((p.node, slot)).or_insert_with(|| {
                    let label = mesh["extras"]["targetNames"][slot].as_str()
                        .map(str::to_owned).unwrap_or_else(|| format!("Shape {}",slot+1));
                    let rest = node["weights"][slot].as_f64()
                        .or(mesh["weights"][slot].as_f64()).unwrap_or(0.);
                    let doc = json!({
                        "id":format!("shape-{}-{slot}",p.node),"object":name,"name":label,"deltas":{}
                    });
                    shapes.push(Shape{node:p.node,slot,rest,doc});
                    shapes.len()-1
                });
                if shapes.len() > 256 {
                    return Err("形态键数量超过 256".into());
                }
                let values = &mut shapes[key].doc["deltas"];
                shape_positions(model, src, index(&t["POSITION"])?, count, |i, d| {
                    if d != [0.; 3] {
                        total += 1;
                        if total > crate::capacity::WEIGHTS {
                            return Err("形态键超出工程容量".into());
                        }
                        values[(*offset + i).to_string()] = json!(d);
                    }
                    Ok(())
                })?;
            }
        }
        *offset += count;
    }
    for (&id, bone) in &mut bones {
        if !model.plan.nodes.iter().any(|n| n.id == id) {
            return Err("骨骼不在当前场景中".into());
        }
        bone.parent = parents[id];
    }
    // Fold helper nodes into their children's sampled transforms.
    let ids: std::collections::HashSet<_> = bones.keys().copied().collect();
    for b in bones.values_mut() {
        while let Some(i) = b.parent {
            if ids.contains(&i) {
                break;
            }
            b.parent = parents[i];
        }
    }
    Ok(Rig {
        bones,
        shapes,
        names,
        world,
    })
}

impl Rig {
    fn head(&self, id: usize) -> Result<[f64; 3]> {
        Ok(up(column(inv(self.bones[&id].inverse.ok_or(BAD)?)?)))
    }
    fn bindings(&self, model: &RegisteredGlb<'_>) -> Result<Vec<Value>> {
        let mut result = Vec::new();
        for n in &model.plan.nodes {
            let id = n.id;
            let Some(b) = self.bones.get(&id) else {
                continue;
            };
            let head = self.head(id)?;
            let tail = self
                .bones
                .iter()
                .find(|(_, b)| b.parent == Some(id))
                .map(|(&child, _)| self.head(child))
                .transpose()?
                .filter(|p| p.iter().zip(head).any(|(x, y)| (x - y).abs() > 1e-7))
                .unwrap_or([head[0], head[1], head[2] + 0.1]);
            let mut bindings = b.bindings.iter();
            let (object, weights) = bindings.next().ok_or(BAD)?;
            let mut extra = json!({});
            for (name, w) in bindings {
                extra[name] = json!({"weight":0,"weights":w});
            }
            result.push(json!({"id":format!("bone-{id}"),"name":self.names[id],"object":object,
                "head":head,"tail":tail,"parent":b.parent.map(|i|format!("bone-{i}")).unwrap_or_default(),
                "weight":0,"weights":weights,"bindings":extra}));
        }
        Ok(result)
    }
}

pub(super) fn extract(input: &Path, out: &Path) -> Result<Option<Value>> {
    let file = GlbFile::open(input)?;
    // Avoid reading the binary chunk of ordinary static imports twice.
    if !file
        .metadata
        .windows(7)
        .any(|s| s == br#""skins""# || s == b"targets")
    {
        return Ok(None);
    }
    let mut doc: Value = serde_json::from_slice(&file.metadata)?;
    if !doc["skins"].as_array().is_some_and(|s| !s.is_empty())
        && !list(&doc["meshes"])?.iter().any(|m| {
            m["primitives"]
                .as_array()
                .is_some_and(|ps| ps.iter().any(|p| p.get("targets").is_some()))
        })
    {
        return Ok(None);
    }
    if list(&doc["nodes"])?.len() > 10000 {
        return Err("角色节点数量超过 10000".into());
    }
    let mut nodes: Vec<Object> = serde_json::from_value(doc["nodes"].take())?;
    let labels = names(&mut nodes, "物体", false)?;
    doc["nodes"] = serde_json::to_value(nodes)?;
    let source = doc.clone();
    let obj = doc.as_object_mut().ok_or(BAD)?;
    obj.remove("skins");
    obj.remove("animations");
    for node in doc["nodes"].as_array_mut().ok_or(BAD)? {
        let n = node.as_object_mut().ok_or(BAD)?;
        n.remove("skin");
        n.remove("weights");
    }
    for mesh in doc["meshes"].as_array_mut().ok_or(BAD)? {
        mesh.as_object_mut().ok_or(BAD)?.remove("weights");
        if let Some(e) = mesh["extras"].as_object_mut() {
            e.remove("targetNames");
        }
        for p in mesh["primitives"].as_array_mut().ok_or(BAD)? {
            p.as_object_mut().ok_or(BAD)?.remove("targets");
            p["attributes"]
                .as_object_mut()
                .ok_or(BAD)?
                .retain(|k, _| !k.starts_with("JOINTS_") && !k.starts_with("WEIGHTS_"));
        }
    }
    let bytes = fs::read(input)?;
    let (_, bin) = split_glb(&bytes).map_err(|_| BAD)?;
    let metadata = serde_json::to_vec(&doc)?;
    let model = RegisteredGlb::parse_chunks(&metadata, bin, true, true)?;
    let rig = collect(&model, &source, labels)?;
    // Unused resources and alternate scenes can contain rigs even when the
    // active scene is static. Register the original GLB intact in that case.
    if rig.bones.is_empty() && rig.shapes.is_empty() {
        return Ok(None);
    }
    let clip = motion::bake(&model, &source, &rig)?;
    crate::animation::Clip::read(clip.clone())?;
    write_glb(out, &metadata, bin)?;
    Ok(Some(clip))
}
