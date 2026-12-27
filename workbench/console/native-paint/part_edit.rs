//! Edit the registered GLB in place at the JSON-chunk level. Mesh buffers,
//! cameras, lights, animations and other unedited properties remain intact.
#[path = "part_design.rs"]
mod design;
use crate::{
    glb_scene::ScenePlan,
    model_matrix::{multiply, solve, Matrix, IDENTITY},
    registered_glb::GlbFile,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    path::Path,
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Edit {
    List,
    Design,
    Resize {
        names: Vec<String>,
        size: Option<[f64; 3]>,
        radius: Option<f64>,
        bevel: Option<f64>,
    },
    Translate {
        names: Vec<String>,
        delta: [f64; 3],
        reference: Option<String>,
        #[serde(default)]
        locks: HashSet<usize>,
    },
    Rotate {
        names: Vec<String>,
        pivot: String,
        axis: String,
        degrees: f64,
        #[serde(default)]
        locks: HashSet<usize>,
    },
    Material {
        names: Vec<String>,
        color: Option<String>,
        metallic: Option<f64>,
        roughness: Option<f64>,
    },
}

fn find(doc: &Value, plan: &ScenePlan, name: &str) -> Result<usize> {
    let mut matches = plan
        .nodes
        .iter()
        .filter(|n| doc["nodes"][n.id]["name"].as_str() == Some(name));
    let id = matches
        .next()
        .ok_or_else(|| format!("找不到物体 {name}"))?
        .id;
    if matches.next().is_some() {
        return Err(format!("物体重名 {name}").into());
    }
    Ok(id)
}

fn selection(doc: &Value, plan: &ScenePlan, names: &[String]) -> Result<Vec<usize>> {
    if names.is_empty() {
        return Err("请指定物体".into());
    }
    if let [name] = names {
        return Ok(vec![find(doc, plan, name)?]);
    }
    // Index only requested labels. Scan active nodes once even when a model
    // contains thousands of instances. Resolve in request order so ambiguous
    // and missing names still fail on the same first argument.
    enum Hit {
        Missing,
        Unique(usize),
        Ambiguous,
    }
    let mut requested: HashMap<_, _> = names.iter().map(|n| (n.as_str(), Hit::Missing)).collect();
    for node in &plan.nodes {
        let Some(name) = doc["nodes"][node.id]["name"].as_str() else { continue };
        if let Some(hit) = requested.get_mut(name) {
            *hit = match hit {
                Hit::Missing => Hit::Unique(node.id),
                _ => Hit::Ambiguous,
            };
        }
    }
    let mut ids = Vec::with_capacity(names.len());
    for name in names {
        match requested[name.as_str()] {
            Hit::Unique(id) => ids.push(id),
            Hit::Missing => return Err(format!("找不到物体 {name}").into()),
            Hit::Ambiguous => return Err(format!("物体重名 {name}").into()),
        }
    }
    if requested.len() != names.len() {
        return Err("重复选择了同一物体".into());
    }
    Ok(ids)
}

fn worlds(plan: &ScenePlan) -> HashMap<usize, Matrix> {
    let mut world = HashMap::new();
    for node in &plan.nodes {
        let parent = world
            .get(&(node.parent as usize))
            .copied()
            .unwrap_or(IDENTITY);
        world.insert(node.id, multiply(parent, node.local));
    }
    world
}

fn translate(
    doc: &mut Value,
    plan: &ScenePlan,
    names: &[String],
    delta: [f64; 3],
    reference: Option<&str>,
) -> Result<Value> {
    let node_ids = selection(doc, plan, names)?;
    let selected: HashSet<_> = node_ids.iter().copied().collect();
    let world = worlds(plan);
    let axes = match reference {
        Some(name) => world[&find(doc, plan, name)?],
        None => IDENTITY,
    };
    let mut shift = [0.; 3];
    for col in 0..3 {
        let norm = axes[0][col].hypot(axes[1][col]).hypot(axes[2][col]);
        if norm == 0. {
            return Err("参照坐标轴退化".into());
        }
        for row in 0..3 {
            shift[row] += delta[col] * axes[row][col] / norm
        }
    }
    let mut moved = HashSet::new();
    let mut changes = Vec::new();
    for node in &plan.nodes {
        let inherited = moved.contains(&(node.parent as usize));
        if !selected.contains(&node.id) && !inherited {
            continue;
        }
        moved.insert(node.id);
        if inherited {
            continue;
        }
        let parent = world
            .get(&(node.parent as usize))
            .copied()
            .unwrap_or(IDENTITY);
        let inv = solve(parent, IDENTITY).ok_or("父物体的变换不可逆")?;
        let before = node.local.map(|row| row[3]);
        let after: [f64; 3] =
            std::array::from_fn(|r| before[r] + (0..3).map(|c| inv[r][c] * shift[c]).sum::<f64>());
        if !after.iter().all(|x| x.is_finite()) {
            return Err("位移超出范围".into());
        }
        let target = &mut doc["nodes"][node.id];
        if let Some(matrix) = target.get_mut("matrix").and_then(Value::as_array_mut) {
            for i in 0..3 {
                matrix[12 + i] = json!(after[i]);
            }
        } else {
            target["translation"] = json!(after)
        }
        changes.push(json!({"name":target["name"],"before":&before[..3],"after":after}));
    }
    Ok(json!({"changes":changes,"worldDelta":shift,"selected":names,"nodeIds":node_ids}))
}

fn pivot_matrix(frame: Matrix, axis: &str, degrees: f64) -> Result<Matrix> {
    let column = match axis {
        "x" => 0,
        "y" => 1,
        "z" => 2,
        _ => return Err("轴须为 x、y 或 z".into()),
    };
    let length = frame[0][column]
        .hypot(frame[1][column])
        .hypot(frame[2][column]);
    if length == 0. || !degrees.is_finite() {
        return Err("支点坐标轴或角度无效".into());
    }
    let (sin, cos) = (degrees.to_radians() * 0.5).sin_cos();
    let rot = crate::model_matrix::rotation([
        frame[0][column] / length * sin,
        frame[1][column] / length * sin,
        frame[2][column] / length * sin,
        cos,
    ]);
    let mut result = IDENTITY;
    for i in 0..3 {
        result[i][..3].copy_from_slice(&rot[i]);
        result[i][3] = frame[i][3] - (0..3).map(|j| rot[i][j] * frame[j][3]).sum::<f64>();
    }
    Ok(result)
}

fn rotate(
    doc: &mut Value,
    plan: &ScenePlan,
    names: &[String],
    pivot: &str,
    axis: &str,
    degrees: f64,
) -> Result<Value> {
    let node_ids = selection(doc, plan, names)?;
    let selected: HashSet<_> = node_ids.iter().copied().collect();
    let world = worlds(plan);
    let turn = pivot_matrix(world[&find(doc, plan, pivot)?], axis, degrees)?;
    let mut moved = HashSet::new();
    for n in &plan.nodes {
        if moved.contains(&(n.parent as usize)) {
            moved.insert(n.id);
            continue;
        }
        if !selected.contains(&n.id) {
            continue;
        }
        moved.insert(n.id);
        if doc["animations"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|a| a["channels"].as_array().into_iter().flatten())
            .any(|c| c["target"]["node"] == n.id && c["target"]["path"] != "weights")
        {
            return Err("此部件有变换动画，不能替换其局部矩阵".into());
        }
        let parent = world.get(&(n.parent as usize)).copied().unwrap_or(IDENTITY);
        let local = solve(parent, multiply(turn, world[&n.id])).ok_or("父物体的变换不可逆")?;
        // A glTF node matrix must be decomposable into translation, rotation and scale.
        for a in 0..3 {
            for b in a + 1..3 {
                let len = |j: usize| local[0][j].hypot(local[1][j]).hypot(local[2][j]);
                let dot = (0..3).map(|i| local[i][a] * local[i][b]).sum::<f64>();
                if dot.abs() > 1e-7 * len(a) * len(b) {
                    return Err("父级非均匀缩放会产生剪切，无法存成 glTF 节点".into());
                }
            }
        }
        let node = doc["nodes"][n.id].as_object_mut().ok_or("缺少节点")?;
        for key in ["translation", "rotation", "scale"] {
            node.remove(key);
        }
        let packed: [f64; 16] = std::array::from_fn(|i| local[i % 4][i / 4]);
        node.insert("matrix".into(), json!(packed));
    }
    Ok(json!({"selected":names,"nodeIds":node_ids,"pivot":pivot,"axis":axis,"degrees":degrees}))
}

fn matching_metadata(input: &Path, output: &Path, changed: &str) -> Result<(Vec<u8>, Vec<u8>)> {
    let mut before = GlbFile::open(input)?;
    let mut after = GlbFile::open(output)?;
    if !before.same_payload(&mut after)? {
        return Err(changed.to_owned().into());
    }
    Ok((before.metadata, after.metadata))
}

pub fn verify_rotation(
    input: &Path,
    output: &Path,
    names: &[String],
    pivot: &str,
    axis: &str,
    degrees: f64,
) -> Result<Value> {
    let (a, b) = matching_metadata(input, output, "网格缓冲区发生变化")?;
    let (a, b) = (a.as_slice(), b.as_slice());
    let old: Value = serde_json::from_slice(a)?;
    let mut new: Value = serde_json::from_slice(b)?;
    let plan = ScenePlan::parse(a, false)?;
    let initial = worlds(&plan);
    let actual = worlds(&ScenePlan::parse(b, false)?);
    let selected: HashSet<_> = selection(&old, &plan, names)?.into_iter().collect();
    let turn = pivot_matrix(initial[&find(&old, &plan, pivot)?], axis, degrees)?;
    let mut moved = HashSet::new();
    let mut positions = Vec::new();
    for n in &plan.nodes {
        let inherited = moved.contains(&(n.parent as usize));
        if !inherited && !selected.contains(&n.id) {
            continue;
        }
        moved.insert(n.id);
        let expected = multiply(turn, initial[&n.id]);
        let measured = actual.get(&n.id).ok_or("回读部件丢失")?;
        for (a, b) in expected.iter().flatten().zip(measured.iter().flatten()) {
            if (a - b).abs() > 1e-10 * (1. + a.abs()) {
                return Err("回读旋转与指定轴或角度不符".into());
            }
        }
        positions.push(
            json!({"name":old["nodes"][n.id]["name"],"inherited":inherited,"worldMatrix":measured}),
        );
        if !inherited {
            let node = new["nodes"][n.id].as_object_mut().ok_or("回读节点无效")?;
            node.remove("matrix");
            for key in ["matrix", "rotation", "translation", "scale"] {
                if let Some(value) = old["nodes"][n.id].get(key) {
                    node.insert(key.into(), value.clone());
                }
            }
        }
    }
    if new != old {
        return Err("发现绕轴变换以外的修改".into());
    }
    Ok(
        json!({"reopened":true,"positions":positions,"otherSceneDataUnchanged":true,"meshBuffersUnchanged":true,"paintUnchanged":true}),
    )
}

/// Compare the registered input and independently restored output. Only the selected
/// roots may change their local translation. Descendants must follow exactly once.
pub fn verify_translation(
    input: &Path,
    output: &Path,
    names: &[String],
    delta: [f64; 3],
) -> Result<Value> {
    let (old_json, new_json) =
        matching_metadata(input, output, "回读模型的网格或贴图数据发生变化")?;
    let (old_json, new_json) = (old_json.as_slice(), new_json.as_slice());
    let old: Value = serde_json::from_slice(old_json)?;
    let mut restored: Value = serde_json::from_slice(new_json)?;
    let plan = ScenePlan::parse(old_json, false)?;
    let new_plan = ScenePlan::parse(new_json, false)?;
    let initial = worlds(&plan);
    let actual = worlds(&new_plan);
    let selected: HashSet<_> = selection(&old, &plan, names)?.into_iter().collect();
    let mut moved = HashSet::new();
    let mut measured = Vec::new();
    let mut unchanged_nodes = Vec::new();
    let mut cameras = Vec::new();
    let mut lights = Vec::new();
    for node in &plan.nodes {
        let id = node.id;
        let inherited = moved.contains(&(node.parent as usize));
        let root = !inherited && selected.contains(&id);
        let affected = root || inherited;
        let name = &old["nodes"][id]["name"];
        if affected {
            moved.insert(id);
            let new_world = actual.get(&id).ok_or("回读工程丢失部件")?;
            let from: [f64; 3] = std::array::from_fn(|i| initial[&id][i][3]);
            let to: [f64; 3] = std::array::from_fn(|i| new_world[i][3]);
            let shift: [f64; 3] = std::array::from_fn(|i| to[i] - from[i]);
            for i in 0..3 {
                // Matrix products and subtraction incur rounding at the world-coordinate scale.
                let tolerance = 64.0 * f64::EPSILON * from[i].abs().max(to[i].abs()).max(1.);
                if (shift[i] - delta[i]).abs() > tolerance {
                    return Err(format!("部件 {name} 回读位移不匹配").into());
                }
            }
            measured.push(json!({"name":name,"inherited":inherited,"before":from,"after":to,"worldDelta":shift}));
        }
        if !affected {
            unchanged_nodes.push(name);
        }
        if root {
            let original = &old["nodes"][id];
            let target = restored["nodes"]
                .get_mut(id)
                .and_then(Value::as_object_mut)
                .ok_or("回读节点丢失")?;
            if let Some(matrix) = original["matrix"].as_array() {
                let m = target
                    .get_mut("matrix")
                    .and_then(Value::as_array_mut)
                    .filter(|m| m.len() == 16)
                    .ok_or("回读矩阵丢失")?;
                m[12..15].clone_from_slice(&matrix[12..15]);
            } else if let Some(translation) = original.get("translation") {
                target.insert("translation".into(), translation.clone());
            } else {
                target.remove("translation");
            }
        }
        let witness = json!({"name":name,"worldTransformUnchanged": !affected || delta==[0.;3]});
        if old["nodes"][id]["camera"].is_number() {
            cameras.push(witness.clone())
        }
        if old["nodes"][id]
            .pointer("/extensions/KHR_lights_punctual/light")
            .is_some()
        {
            lights.push(witness)
        }
    }
    if old != restored {
        return Err("回读模型除指定平移以外还有其他变化".into());
    }
    let materials: Vec<_> = old["materials"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|m| &m["name"])
        .collect();
    Ok(
        json!({"reopened":true,"positions":measured,"unchangedNodes":unchanged_nodes,"unchangedMaterials":materials,"meshBuffersUnchanged":true,"cameras":cameras,"lights":lights,"otherSceneDataUnchanged":true,"paintUnchanged":true}),
    )
}

// Registration normalizes imported names before verifying the fork. Reserve
// space for a disambiguator here, and keep the node suffix (often L/R or an
// index). Never alter the original node or material to fit the derived slot.
fn fork_name(source: &str, node: &str, used: &mut HashSet<String>) -> String {
    const JOIN: &str = " · ";
    let left = source.chars().count();
    let right = node.chars().count();
    let mut suffix = String::new();
    let mut index = 1usize;
    loop {
        let room = crate::glb_registration::NAME_CHARS - JOIN.chars().count() - suffix.len();
        let head = left.min(room.saturating_sub(right).max(room / 2));
        let tail = right.saturating_sub(room - head);
        let stem: String = source.chars().take(head).collect();
        let user: String = node.chars().skip(tail).collect();
        let candidate = format!("{}{JOIN}{}{suffix}", stem.trim_end(), user.trim_start());
        if used.insert(candidate.clone()) {
            return candidate;
        }
        index += 1;
        suffix = format!(" {index}");
    }
}

fn material(
    doc: &mut Value,
    plan: &ScenePlan,
    names: &[String],
    color: Option<String>,
    metallic: Option<f64>,
    roughness: Option<f64>,
) -> Result<Value> {
    if metallic.is_none() && roughness.is_none() && color.is_none() {
        return Err("请指定要改的材质属性".into());
    }
    if metallic
        .iter()
        .chain(&roughness)
        .any(|x| !(0.0..=1.).contains(x))
    {
        return Err("材质系数应在 0 到 1 之间".into());
    }
    let rgb = color.as_deref().map(crate::part_scene::color).transpose()?;
    let selected = selection(doc, plan, names)?;
    let mut used: HashSet<_> = doc["materials"]
        .as_array().into_iter().flatten()
        .filter_map(|item| item["name"].as_str().map(str::to_owned))
        .collect();
    let mut derived = HashMap::new();
    let mut remapped_mesh = HashMap::new();
    let mut copies = Vec::new();
    let mut users: Vec<Vec<usize>> = Vec::new();
    // Store indices into the selection, not every name for every material.
    // Shared meshes still have one fork per source, with all actual users.
    let selected_index: HashMap<_, _> = selected.iter().enumerate().map(|(i, &id)| (id, i)).collect();
    let mut owners: HashMap<isize, Vec<usize>> = HashMap::new();
    for primitive in &plan.primitives {
        if let Some(&index) = selected_index.get(&primitive.node) {
            let items = owners.entry(primitive.material).or_default();
            if items.last() != Some(&index) {
                items.push(index);
            }
        }
    }
    for (node, &id) in selected.iter().enumerate() {
        let old = doc["nodes"][id]["mesh"]
            .as_u64()
            .ok_or("所选物体不包含网格")? as usize;
        if let Some(&new) = remapped_mesh.get(&old) {
            doc["nodes"][id]["mesh"] = json!(new);
            continue;
        }
        let mut mesh = doc["meshes"][old].clone();
        for prim in mesh["primitives"].as_array_mut().ok_or("缺少网格图元")? {
            let slot = prim["material"].as_u64().ok_or("图元没有源材质槽")? as usize;
            let mats = doc["materials"].as_array_mut().ok_or("缺少材质")?;
            let dest = *derived.entry(slot).or_insert_with(|| {
                let mut copy = mats[slot].clone();
                let source = copy["name"].as_str().unwrap_or("").to_owned();
                let name = fork_name(&source, &names[node], &mut used);
                copy["name"] = json!(name);
                let p = &mut copy["pbrMetallicRoughness"];
                let before = p.clone();
                if let Some(mut v) = rgb {
                    v[3] = p["baseColorFactor"][3].as_f64().unwrap_or(1.);
                    p["baseColorFactor"] = json!(v)
                }
                if let Some(v) = metallic {
                    p["metallicFactor"] = json!(v)
                }
                if let Some(v) = roughness {
                    p["roughnessFactor"] = json!(v)
                }
                users.push(owners.remove(&(slot as isize)).unwrap_or_default());
                copies.push(json!({"source":source,"name":name,"before":before,"after":p}));
                mats.push(copy);
                mats.len() - 1
            });
            prim["material"] = json!(dest);
        }
        let meshes = doc["meshes"].as_array_mut().unwrap();
        let index = meshes.len();
        meshes.push(mesh);
        doc["nodes"][id]["mesh"] = json!(index);
        remapped_mesh.insert(old, index);
    }
    if users.iter().any(Vec::is_empty) {
        return Err("派生材质缺少对应物体".into());
    }
    Ok(json!({"selected":names,"nodeIds":selected,"derived":copies,"forkUsers":users}))
}

/// Reconstruct the original GLB from the independently reopened copy. Only
/// appended material/mesh clones and the selected node mesh indices may differ.
pub fn verify_material(
    input: &Path,
    output: &Path,
    names: &[String],
    request: &Value,
) -> Result<Value> {
    let (a, b) = matching_metadata(input, output, "材质编辑改变了网格或贴图数据")?;
    let (a, b) = (a.as_slice(), b.as_slice());
    let old: Value = serde_json::from_slice(a)?;
    let mut new: Value = serde_json::from_slice(b)?;
    let plan = ScenePlan::parse(a, false)?;
    let ids = selection(&old, &plan, names)?;
    let index = |v: &Value| v.as_u64().map(|x| x as usize).ok_or("材质或网格索引无效");
    let mesh_count = old["meshes"].as_array().ok_or("缺少网格")?.len();
    let mat_count = old["materials"].as_array().ok_or("缺少材质")?.len();
    let mut used = HashMap::new();
    let mut meshes = HashMap::new();
    let mut bindings = Vec::new();
    for id in ids {
        let from = index(&old["nodes"][id]["mesh"])?;
        let to = index(&new["nodes"][id]["mesh"])?;
        if to < mesh_count || meshes.insert(from, to).is_some_and(|prior| prior != to) {
            return Err("网格派生关系不正确".into());
        }
        let mut mesh = new["meshes"][to].clone();
        for (i, prim) in mesh["primitives"]
            .as_array_mut()
            .ok_or("派生网格无效")?
            .iter_mut()
            .enumerate()
        {
            let orig = index(&old["meshes"][from]["primitives"][i]["material"])?;
            let dest = index(&prim["material"])?;
            if dest < mat_count || used.insert(orig, dest).is_some_and(|prior| prior != dest) {
                return Err("共享槽派生关系不正确".into());
            }
            let mut mat = old["materials"][orig].clone();
            let source = mat["name"].clone();
            let saved = &new["materials"][dest];
            mat["name"] = saved["name"].clone();
            // GLB registration annotates the material with its registered slot name.
            mat["extras"]["sourceMaterial"] = saved["name"].clone();
            for (k, field) in [
                ("roughness", "roughnessFactor"),
                ("metallic", "metallicFactor"),
            ] {
                if !request[k].is_null() {
                    mat["pbrMetallicRoughness"][field] = request[k].clone();
                }
            }
            if let Some(hex) = request["color"].as_str() {
                let mut rgba = crate::part_scene::color(hex)?;
                rgba[3] = mat["pbrMetallicRoughness"]["baseColorFactor"][3]
                    .as_f64()
                    .unwrap_or(1.);
                mat["pbrMetallicRoughness"]["baseColorFactor"] = json!(rgba);
            }
            if mat != *saved {
                return Err("回读材质参数或原贴图不一致".into());
            }
            bindings.push(json!({"object":old["nodes"][id]["name"],"source":source,"slot":saved["name"],"values":saved["pbrMetallicRoughness"]}));
            prim["material"] = json!(orig);
        }
        if mesh != old["meshes"][from] {
            return Err("派生网格与原网格不一致".into());
        }
        new["nodes"][id]["mesh"] = json!(from);
    }
    for (key, n, added) in [
        ("meshes", mesh_count, meshes.len()),
        ("materials", mat_count, used.len()),
    ] {
        let entries = new[key].as_array_mut().ok_or("回读清单缺失")?;
        if entries.len() != n + added {
            return Err("发现额外的网格或材质".into());
        }
        entries.truncate(n);
    }
    if new != old {
        return Err("发现请求以外的场景变化".into());
    }
    let mut protected_users = Vec::new();
    for node in &plan.nodes {
        let n = &old["nodes"][node.id];
        if names.iter().any(|s| n["name"] == *s) {
            continue;
        }
        if let Some(mesh) = n["mesh"].as_u64() {
            for primitive in old["meshes"][mesh as usize]["primitives"]
                .as_array()
                .into_iter()
                .flatten()
            {
                if let Some(index) = primitive["material"]
                    .as_u64()
                    .filter(|i| used.contains_key(&(*i as usize)))
                {
                    let mat = &old["materials"][index as usize];
                    protected_users.push(json!({"object":n["name"],"slot":mat["name"],"values":mat["pbrMetallicRoughness"]}));
                }
            }
        }
    }
    let unchanged: Vec<_> = plan
        .nodes
        .iter()
        .map(|n| &old["nodes"][n.id]["name"])
        .filter(|v| !names.iter().any(|s| v.as_str() == Some(s)))
        .collect();
    Ok(
        json!({"reopened":true,"bindings":bindings,"unchangedUsersOfSourceSlots":protected_users,"unchangedNodes":unchanged,"originalMaterialsUnchanged":true,"meshBuffersUnchanged":true,"otherSceneDataUnchanged":true}),
    )
}

fn part_list(doc: &Value, plan: &ScenePlan) -> Result<Value> {
    // Match the desktop's JSON representation of exact integer coordinates.
    fn coordinate(value: f64) -> Value {
        if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_991.0 {
            Value::from(value as i64)
        } else {
            Value::from(value)
        }
    }
    let world = worlds(plan);
    let mut parts = Vec::with_capacity(plan.nodes.len());
    for n in &plan.nodes {
        let node = &doc["nodes"][n.id];
        let mut slots = Vec::new();
        let mut min = [f64::INFINITY; 3];
        let mut max = [f64::NEG_INFINITY; 3];
        let mut bounded = node["mesh"].is_number();
        if let Some(mesh) = node["mesh"].as_u64() {
            for primitive in doc["meshes"][mesh as usize]["primitives"]
                .as_array()
                .ok_or("缺少图元")?
            {
                if let Some(i) = primitive["material"].as_u64() {
                    slots.push(&doc["materials"][i as usize]["name"])
                }
                let i = primitive["attributes"]["POSITION"]
                    .as_u64()
                    .ok_or("缺少位置属性")?;
                let accessor = &doc["accessors"][i as usize];
                for axis in 0..3 {
                    if let (Some(a), Some(b)) = (
                        accessor["min"][axis].as_f64(),
                        accessor["max"][axis].as_f64(),
                    ) {
                        min[axis] = min[axis].min(a);
                        max[axis] = max[axis].max(b);
                    } else {
                        bounded = false
                    }
                }
            }
        }
        let dimensions: Option<[f64; 3]> = bounded.then(|| {
            std::array::from_fn(|i| {
                (max[i] - min[i]) * n.local[0][i].hypot(n.local[1][i]).hypot(n.local[2][i])
            })
        });
        let position: [f64; 3] = std::array::from_fn(|i| world[&n.id][i][3]);
        parts.push(json!({
            "name":node["name"],"worldPosition":position.map(coordinate),
            "worldMatrix":world[&n.id].map(|row| row.map(coordinate)),
            "localDimensions":dimensions.map(|size| size.map(coordinate)),
            "materials":slots,"mesh":node["mesh"],"camera":node["camera"],
            "light":node.pointer("/extensions/KHR_lights_punctual/light")
        }));
    }
    for (row, node) in parts.iter_mut().zip(&plan.nodes) {
        if let Some(spec) = doc["nodes"][node.id].pointer("/extras/arachnePart") {
            row["sourcePart"] = spec.clone();
        }
    }
    let mut result = json!({"partCount":parts.len(),"units":"m"});
    result["parts"] = Value::Array(parts);
    Ok(result)
}

fn read_scene(input: &Path) -> Result<(GlbFile, ScenePlan, Value)> {
    let source = GlbFile::open(input)?;
    let plan = ScenePlan::parse(&source.metadata, false)?;
    let doc = serde_json::from_slice(&source.metadata)?;
    Ok((source, plan, doc))
}

pub fn list(input: &Path) -> Result<Value> {
    let (_, plan, doc) = read_scene(input)?;
    part_list(&doc, &plan)
}

pub fn run(input: &Path, output: &Path, request: impl Read, reply: impl Write) -> Result<()> {
    let mut op: Edit = serde_json::from_reader(request)?;
    let locks = match &mut op {
        Edit::Translate { locks, .. } | Edit::Rotate { locks, .. } => std::mem::take(locks),
        _ => HashSet::new(),
    };
    let (source, plan, mut doc) = read_scene(input)?;
    let mut result = match op {
        Edit::Design => {
            let inventory = design::inspect(input, &doc, &plan)?;
            serde_json::to_writer(reply, &inventory)?;
            return Ok(());
        }
        Edit::Resize { names, size, radius, bevel } => {
            if names.len() != 1 { return Err("请指定一个部件".into()); }
            let id = find(&doc, &plan, &names[0])?;
            let result = design::resize(input, output, doc, &plan, id, size, radius, bevel)?;
            serde_json::to_writer(reply, &result)?;
            return Ok(());
        }
        Edit::List => {
            serde_json::to_writer(reply, &part_list(&doc, &plan)?)?;
            return Ok(());
        }
        Edit::Translate {
            names,
            delta,
            reference,
            ..
        } => translate(&mut doc, &plan, &names, delta, reference.as_deref())?,
        Edit::Rotate {
            names,
            pivot,
            axis,
            degrees,
            ..
        } => rotate(&mut doc, &plan, &names, &pivot, &axis, degrees)?,
        Edit::Material {
            names,
            color,
            metallic,
            roughness,
        } => material(&mut doc, &plan, &names, color, metallic, roughness)?,
    };
    // The workbench enforces constraints in inspector axes. Only send it
    // parent-local frames for selected, locked nodes. Nested selections can
    // move with a parent even when the child's local frame is unchanged.
    if !locks.is_empty() {
        let selected: HashSet<usize> = serde_json::from_value(result["nodeIds"].clone())?;
        let mut checked = Vec::new();
        for node in &plan.nodes {
            if locks.contains(&node.id) && selected.contains(&node.id) {
                let current = &doc["nodes"][node.id];
                let after = crate::glb_scene::transform(&serde_json::from_value(current.clone())?)?;
                checked.push(json!([node.id, node.local, after]));
            }
        }
        result["lockFrames"] = Value::Array(checked);
    }
    source.write_with_metadata(output, &serde_json::to_vec(&doc)?)?;
    serde_json::to_writer(reply, &result)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::glb_binary::{split_glb, write_glb_stream};
    use std::fs;

    #[test]
    fn batch_lookup_preserves_order_and_rejects_missing_or_ambiguous_labels() {
        let mut bytes = Vec::new();
        crate::primitive_glb::write_primitive_glb("cube", "Body", &mut bytes).unwrap();
        let (meta, _) = split_glb(&bytes).unwrap();
        let mut doc: Value = serde_json::from_slice(meta).unwrap();
        doc["scenes"][0]["nodes"] = json!([0, 1, 2, 3]);
        doc["nodes"] = json!([
            {"name":"Top","mesh":0}, {"name":"A","mesh":0},
            {"name":"A","mesh":0}, {"name":"Base","mesh":0},
            {"name":"Top","mesh":0}
        ]);
        let scene = ScenePlan::parse(&serde_json::to_vec(&doc).unwrap(), false).unwrap();
        let pick = |a: &str, b: &str| selection(&doc, &scene, &[a.into(), b.into()]);
        assert_eq!(pick("Base", "Top").unwrap(), [3, 0]);
        assert_eq!(pick("A", "B").unwrap_err().to_string(), "物体重名 A");
        assert_eq!(pick("B", "A").unwrap_err().to_string(), "找不到物体 B");
        assert_eq!(pick("Top", "Top").unwrap_err().to_string(), "重复选择了同一物体");
    }

    #[test]
    fn shared_mesh_reports_each_fork_user_once_including_instances() {
        let mut bytes = Vec::new();
        crate::primitive_glb::write_primitive_glb("cube", "Body", &mut bytes).unwrap();
        let (meta, _) = split_glb(&bytes).unwrap();
        let mut doc: Value = serde_json::from_slice(meta).unwrap();
        doc["scenes"][0]["nodes"] = json!([0, 1, 2]);
        doc["nodes"] = json!([
            {"name":"Left","mesh":0},
            {"name":"Right","mesh":0},
            {"name":"Tail","mesh":1}
        ]);
        doc["materials"] = json!([{"name":"Shell"},{"name":"Fin"}]);
        let mut primitive = doc["meshes"][0]["primitives"][0].clone();
        primitive["material"] = json!(0);
        doc["meshes"] = json!([
            {"primitives":[primitive,primitive]},
            {"primitives":[primitive]}
        ]);
        doc["meshes"][1]["primitives"][0]["material"] = json!(1);
        let scene = ScenePlan::parse(&serde_json::to_vec(&doc).unwrap(), false).unwrap();
        let names = ["Right".into(), "Tail".into(), "Left".into()];
        let reply = material(&mut doc, &scene, &names, None, None, Some(0.5)).unwrap();
        let mut ids = reply["forkUsers"][0].as_array().unwrap().clone();
        ids.sort_by_key(Value::as_u64);
        assert_eq!(ids, [json!(0), json!(2)]);
        assert_eq!(reply["forkUsers"][1], json!([1]));
        assert_eq!(reply["derived"][0]["name"], "Shell · Right");
        assert_eq!(reply["derived"][1]["name"], "Fin · Tail");
    }

    #[test]
    fn material_labels_survive_registration_and_collisions() {
        let mut used = HashSet::new();
        assert_eq!(fork_name("Metal", "Wing", &mut used), "Metal · Wing");
        assert_eq!(fork_name("Metal", "Wing", &mut used), "Metal · Wing 2");
        let long = "模型".repeat(110);
        let node = format!("{}左舷", "舷".repeat(218));
        let first = fork_name(&long, &node, &mut used);
        let second = fork_name(&long, &node, &mut used);
        assert_ne!(first, second);
        assert!(first.starts_with("模型") && first.ends_with("左舷"));
        assert!(second.ends_with("左舷 2"));
        for name in [first, second] {
            assert_eq!(name.chars().count(), crate::glb_registration::NAME_CHARS);
        }
    }

    #[test]
    fn streamed_edit_preserves_payload_and_checks_the_last_chunk() {
        let dir = std::env::temp_dir().join(format!("part-stream-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let source = dir.join("original.glb");
        let output = dir.join("copy.glb");
        let bin = vec![97; 512 * 1024 + 12];
        write_glb_stream(&mut fs::File::create(&source).unwrap(), b"{}", &bin).unwrap();
        GlbFile::open(&source)
            .unwrap()
            .write_with_metadata(&output, br#"{"nodes":[]}"#)
            .unwrap();
        let (a, b) = matching_metadata(&source, &output, "changed").unwrap();
        assert_ne!(a, b);
        let mut bytes = fs::read(&output).unwrap();
        assert_eq!(split_glb(&bytes).unwrap().1, bin);
        *bytes.last_mut().unwrap() ^= 1;
        fs::write(&output, &bytes).unwrap();
        assert_eq!(
            matching_metadata(&source, &output, "changed")
                .unwrap_err()
                .to_string(),
            "changed"
        );
        fs::write(&output, &bytes[..bytes.len() - 1]).unwrap();
        assert!(GlbFile::open(&output).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rotation_uses_pivot_origin_and_oriented_axis_once_per_subtree() {
        let mut bytes = Vec::new();
        crate::primitive_glb::write_primitive_glb("cube", "Mount", &mut bytes).unwrap();
        let (meta, _) = split_glb(&bytes).unwrap();
        let mut doc: Value = serde_json::from_slice(meta).unwrap();
        doc["scenes"][0]["nodes"] = json!([0, 1, 3]);
        doc["nodes"] = json!([
            {"name":"Pivot","translation":[1,2,0],"rotation":[0,0,std::f64::consts::FRAC_1_SQRT_2,std::f64::consts::FRAC_1_SQRT_2]},
            {"name":"Mount","mesh":0,"translation":[3,2,0],"children":[2]},
            {"name":"Lens","translation":[0,0,1]},
            {"name":"Studio key","translation":[5,0,3]}]);
        let parse = |d: &Value| ScenePlan::parse(&serde_json::to_vec(d).unwrap(), false).unwrap();
        let mut turned = doc.clone();
        rotate(
            &mut turned,
            &parse(&doc),
            &["Mount".into(), "Lens".into()],
            "Pivot",
            "x",
            90.,
        )
        .unwrap();
        let actual = worlds(&parse(&turned));
        for (id, pos) in [(1, [1., 2., -2.]), (2, [2., 2., -2.])] {
            for i in 0..3 {
                assert!((actual[&id][i][3] - pos[i]).abs() < 1e-12);
            }
        }
        for i in [0, 2, 3] {
            assert_eq!(doc["nodes"][i], turned["nodes"][i]);
        }
    }

    #[test]
    fn selected_descendant_moves_once_in_scaled_parent_space() {
        let mut bytes = Vec::new();
        crate::primitive_glb::write_primitive_glb("cube", "Fixture", &mut bytes).unwrap();
        let (meta, bin) = split_glb(&bytes).unwrap();
        let mut doc: Value = serde_json::from_slice(meta).unwrap();
        doc["scenes"][0]["nodes"] = json!([0, 3, 4]);
        doc["nodes"] = json!([
            {"name":"Frame","scale":[2,3,4],"rotation":[0.0,0.0,std::f64::consts::FRAC_1_SQRT_2,std::f64::consts::FRAC_1_SQRT_2],"children":[1]},
            {"name":"Mount","mesh":0,"translation":[0.1,0.2,0.3],"children":[2]},
            {"name":"Lens","mesh":0,"translation":[0.4,0.5,0.6]},
            {"name":"Camera","camera":0},
            {"name":"Key","extensions":{"KHR_lights_punctual":{"light":0}}}
        ]);
        let parse = |d: &Value| ScenePlan::parse(&serde_json::to_vec(d).unwrap(), false).unwrap();
        let initial = doc.clone();
        let plan = parse(&doc);
        let before = worlds(&plan);
        let receipt = translate(
            &mut doc,
            &plan,
            &["Mount".into(), "Lens".into()],
            [0.002, 0., 0.],
            Some("Frame"),
        )
        .unwrap();
        assert_eq!(receipt["nodeIds"], json!([1, 2]));
        let after = worlds(&parse(&doc));
        for id in [1, 2] {
            for (axis, expected) in [0., 0.002, 0.].into_iter().enumerate() {
                assert!((after[&id][axis][3] - before[&id][axis][3] - expected).abs() < 1e-14);
            }
        }
        for i in [0, 2, 3, 4] {
            assert_eq!(doc["nodes"][i], initial["nodes"][i]);
        }
        assert!(doc["nodes"][1].get("matrix").is_none());
        let dir =
            std::env::temp_dir().join(format!("arachne-translation-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let source = dir.join("source.glb");
        let result = dir.join("updated.glb");
        let emit = |path: &Path, value: &Value| {
            write_glb_stream(
                &mut fs::File::create(path).unwrap(),
                &serde_json::to_vec(value).unwrap(),
                bin,
            )
            .unwrap()
        };
        let verify = || {
            verify_translation(
                &source,
                &result,
                &["Mount".into(), "Lens".into()],
                [0., 0.002, 0.],
            )
        };
        emit(&source, &initial);
        emit(&result, &doc);
        let witness = verify().unwrap();
        assert_eq!(witness["positions"][1]["inherited"], true);
        assert_eq!(witness["lights"][0]["worldTransformUnchanged"], true);
        for id in [3, 4] {
            let mut damaged = doc.clone();
            damaged["nodes"][id]["translation"] = json!([0., 0., 0.001]);
            emit(&result, &damaged);
            assert!(verify().is_err());
        }
        emit(&result, &initial);
        assert!(verify().is_err());
        fs::remove_dir_all(dir).unwrap();
        assert_eq!(doc["meshes"], initial["meshes"]);
    }
}
