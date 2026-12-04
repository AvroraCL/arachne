//! Edit the registered GLB in place at the JSON-chunk level. Mesh buffers,
//! cameras, lights, animations and other unedited properties remain intact.
use crate::{
    glb_binary::{split_glb, write_glb_stream},
    glb_scene::ScenePlan,
    model_matrix::{multiply, solve, Matrix, IDENTITY},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::Path,
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Edit {
    List,
    Translate {
        names: Vec<String>,
        delta: [f64; 3],
        reference: Option<String>,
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
    let ids: Vec<_> = names
        .iter()
        .map(|n| find(doc, plan, n))
        .collect::<Result<_>>()?;
    if ids.iter().collect::<HashSet<_>>().len() != ids.len() {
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
    let selected: HashSet<_> = selection(doc, plan, names)?.into_iter().collect();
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
    Ok(json!({"changes":changes,"worldDelta":shift,"selected":names}))
}

/// Compare the registered input and independently restored output. Only the selected
/// roots may change their local translation. Descendants must follow exactly once.
pub fn verify_translation(
    input: &Path,
    output: &Path,
    names: &[String],
    delta: [f64; 3],
) -> Result<Value> {
    let before = fs::read(input)?;
    let after = fs::read(output)?;
    let (old_json, old_bin) = split_glb(&before).map_err(|_| "原模型无效")?;
    let (new_json, new_bin) = split_glb(&after).map_err(|_| "回读模型无效")?;
    if old_bin != new_bin {
        return Err("回读模型的网格或贴图数据发生变化".into());
    }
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
    let mut derived = HashMap::new();
    let mut remapped_mesh = HashMap::new();
    let mut copies = Vec::new();
    for id in selected {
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
                let base = format!("{} · {}", source, names[0]);
                let mut name = base.clone();
                for i in 2.. {
                    if !mats.iter().any(|m| m["name"] == name) {
                        break;
                    }
                    name = format!("{base} {i}")
                }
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
    Ok(json!({"selected":names,"derived":copies}))
}

pub fn run(input: &Path, output: &Path, request: impl Read, reply: impl Write) -> Result<()> {
    let op: Edit = serde_json::from_reader(request)?;
    let bytes = fs::read(input)?;
    let (meta, bin) = split_glb(&bytes).map_err(|_| "GLB 格式无效")?;
    let plan = ScenePlan::parse(meta, false)?;
    let mut doc: Value = serde_json::from_slice(meta)?;
    let result = match op {
        Edit::List => {
            let world = worlds(&plan);
            let mut parts = Vec::new();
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
                parts.push(json!({"name":node["name"],"worldPosition":position,"worldMatrix":world[&n.id],"localDimensions":dimensions,"materials":slots,"mesh":node["mesh"],"camera":node["camera"],"light":node.pointer("/extensions/KHR_lights_punctual/light")}));
            }
            serde_json::to_writer(
                reply,
                &json!({"partCount":parts.len(),"units":"m","parts":parts}),
            )?;
            return Ok(());
        }
        Edit::Translate {
            names,
            delta,
            reference,
        } => translate(&mut doc, &plan, &names, delta, reference.as_deref())?,
        Edit::Material {
            names,
            color,
            metallic,
            roughness,
        } => material(&mut doc, &plan, &names, color, metallic, roughness)?,
    };
    write_glb_stream(
        &mut fs::File::create_new(output)?,
        &serde_json::to_vec(&doc)?,
        bin,
    )?;
    serde_json::to_writer(reply, &result)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
        translate(
            &mut doc,
            &plan,
            &["Mount".into(), "Lens".into()],
            [0.002, 0., 0.],
            Some("Frame"),
        )
        .unwrap();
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
