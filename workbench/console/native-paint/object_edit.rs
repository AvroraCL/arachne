//! Plan edits in world space, then solve GLB-local frames. Mesh accessors and
//! the workbench's undo log stay in the existing scene writer.
use crate::{
    glb_scene::{self, Node},
    mesh_vectors::{cross, dot, Point},
    model_matrix::{multiply, solve, Matrix, IDENTITY},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
};

type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "物体层级无效，请重新选择";
const STALE: &str = "所选网格已变化，请重新选择";
const SINGULAR: &str = "物体或父级缩放为零，不能变换";
const LIMIT: usize = 10000;

#[derive(Deserialize)]
struct Entity {
    name: Option<String>,
    #[serde(flatten)]
    data: Node,
}
#[derive(Deserialize)]
struct Edit {
    #[serde(rename = "type")]
    kind: String,
    node: usize,
    nodes: Vec<usize>,
    mode: Option<String>,
    #[serde(default)]
    offset: Point,
}
#[derive(Deserialize)]
struct Request {
    nodes: Vec<Entity>,
    roots: Vec<usize>,
    #[serde(default)]
    centers: HashMap<usize, Point>,
    #[serde(default)]
    parts: Vec<Part>,
    edit: Edit,
}

#[derive(Deserialize)]
struct Part {
    position: Option<usize>,
    material: Option<usize>,
    count: usize,
    #[serde(default)]
    faces: Vec<Vec<usize>>,
    #[serde(default)]
    picked: Vec<usize>,
    #[serde(default)]
    triangles: Vec<usize>,
}
fn partition(kind: &str, parts: Vec<Part>) -> Result<(usize, Vec<Vec<usize>>)> {
    if parts.is_empty() {
        return Ok((0, Vec::new()));
    }
    let mut slots = HashMap::new();
    let mut groups = Vec::new();
    let mut count = 0;
    let mut any = false;
    let mut remaining = false;
    let mut total = 0;
    let mut owner = HashMap::new();
    let mut parent = Vec::new();
    fn root(parent: &mut [usize], mut i: usize) -> usize {
        while parent[i] != i {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        i
    }
    for part in parts {
        if part.count == 0 || part.count > crate::capacity::FACES {
            return Err("分离要求每个网格包含 1–2000000 个面");
        }
        total += part.count;
        if total > crate::capacity::TRIANGLES {
            return Err("分离结果超过场景三角面容量");
        }
        let labels = match kind {
            "duplicateFaces" | "separateFaces" => {
                let mut labels = vec![0; part.count];
                for i in part.picked {
                    let poly = *part.triangles.get(i).ok_or(STALE)?;
                    *labels.get_mut(poly).ok_or(STALE)? = 1;
                    any = true;
                }
                remaining |= labels.contains(&0);
                count = 2;
                labels
            }
            "separateMaterial" => {
                let index = *slots.entry(part.material).or_insert_with(|| {
                    count += 1;
                    count - 1
                });
                vec![index; part.count]
            }
            "separateLoose" => {
                if part.faces.len() != part.count {
                    return Err(STALE);
                }
                // Only shared POSITION accessors share vertex IDs. Replayed
                // legacy scenes and newly generated slots use local IDs.
                let namespace = part.position.map_or((false, groups.len()), |id| (true, id));
                for face in part.faces {
                    let i = parent.len();
                    parent.push(i);
                    for v in face {
                        if let Some(other) = owner.insert((namespace, v), i) {
                            let a = root(&mut parent, i);
                            let b = root(&mut parent, other);
                            parent[a.max(b)] = a.min(b);
                        }
                    }
                }
                (total - part.count..total).collect()
            }
            _ => return Err(STALE),
        };
        groups.push(labels);
    }
    // A later material may bridge earlier components, so label them last.
    if kind == "separateLoose" {
        let mut labels = HashMap::new();
        for i in groups.iter_mut().flatten() {
            *i = *labels.entry(root(&mut parent, *i)).or_insert_with(|| {
                count += 1;
                count - 1
            });
        }
    }
    if matches!(kind, "duplicateFaces" | "separateFaces") && !any {
        return Err("请先选择要处理的面");
    }
    if kind == "separateFaces" && !remaining {
        return Err("已选中全部面，请只选择需要分离的部分");
    }
    if count < 2 {
        return Err(if kind == "separateMaterial" {
            "所选物体只有一种材质"
        } else {
            "所选网格已连成一体"
        });
    }
    Ok((count - 1, groups))
}

struct Frames {
    parent: Vec<Option<usize>>,
    local: Vec<Matrix>,
    world: Vec<Matrix>,
    present: Vec<bool>,
}
impl Frames {
    fn new(nodes: &[Entity], roots: &[usize]) -> Result<Self> {
        let count = nodes.len();
        let mut frames = Self {
            parent: vec![None; count],
            local: vec![IDENTITY; count],
            world: vec![IDENTITY; count],
            present: vec![false; count],
        };
        let mut queue: Vec<_> = roots.iter().map(|&id| (id, None)).collect();
        while let Some((id, parent)) = queue.pop() {
            let row = nodes.get(id).ok_or(INVALID)?;
            if frames.present[id] {
                return Err(INVALID);
            }
            frames.present[id] = true;
            frames.parent[id] = parent;
            let local = glb_scene::transform(&row.data)?;
            frames.local[id] = local;
            frames.world[id] = multiply(frames.basis(parent), local);
            queue.extend(row.data.children.iter().map(|&i| (i, Some(id))));
        }
        Ok(frames)
    }
    fn basis(&self, id: Option<usize>) -> Matrix {
        id.map(|i| self.world[i]).unwrap_or(IDENTITY)
    }
}
fn columns(m: Matrix) -> [f64; 16] {
    std::array::from_fn(|i| m[i % 4][i / 4])
}
fn moved(mut m: Matrix, d: Point) -> Matrix {
    for i in 0..3 {
        m[i][3] += d[i];
    }
    m
}
fn map(m: Matrix, p: Point) -> Point {
    std::array::from_fn(|i| m[i][3] + (0..3).map(|k| m[i][k] * p[k]).sum::<f64>())
}
fn different(a: Matrix, b: Matrix) -> bool {
    a.iter()
        .flatten()
        .zip(b.iter().flatten())
        .any(|(x, y)| (x - y).abs() > 1e-10)
}
fn unique(names: &mut HashSet<String>, name: Option<&str>) -> String {
    let original = name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("物体");
    let stem = original
        .rsplit_once('.')
        .filter(|(_, end)| end.len() >= 3 && end.bytes().all(|c| c.is_ascii_digit()))
        .map(|(base, _)| base)
        .filter(|s| !s.is_empty())
        .unwrap_or(original);
    let mut prefix = String::new();
    let mut length = 0;
    for c in stem.chars() {
        length += c.len_utf16();
        if length > 94 {
            break;
        }
        prefix.push(c);
    }
    for i in 1usize.. {
        let next = format!("{prefix}.{i:03}");
        if names.insert(next.clone()) {
            return next;
        }
    }
    unreachable!()
}

// Apply an authored transform by transferring it to vertex data. Preserve
// negative determinant and non-uniform scale. Refuse an ambiguous split of a
// sheared matrix, but allow baking its complete linear part.
fn residual(mut local: Matrix, mode: &str) -> Result<Matrix> {
    match mode {
        "all" => return Ok(IDENTITY),
        "location" => {
            for row in &mut local[..3] {
                row[3] = 0.;
            }
        }
        "rotationScale" => {
            for (i, row) in local[..3].iter_mut().enumerate() {
                row[..3].copy_from_slice(&IDENTITY[i][..3]);
            }
        }
        "scale" | "rotation" => {
            let axes = [0, 1, 2].map(|j| [local[0][j], local[1][j], local[2][j]]);
            let mut scale = axes.map(|v| dot(v, v).sqrt());
            if scale.iter().any(|s| *s <= 1e-10) {
                return Err(SINGULAR);
            }
            if (0..3).any(|i| {
                let j = (i + 1) % 3;
                dot(axes[i], axes[j]).abs() > 1e-6 * scale[i] * scale[j]
            }) {
                return Err("矩阵存在剪切，请同时应用旋转和缩放");
            }
            if dot(axes[0], cross(axes[1], axes[2])) < 0. {
                scale[0] *= -1.;
            }
            for (i, row) in local.iter_mut().take(3).enumerate() {
                for j in 0..3 {
                    row[j] = if mode == "scale" {
                        row[j] / scale[j]
                    } else {
                        IDENTITY[i][j] * scale[j]
                    };
                }
            }
        }
        _ => return Err("请选择要应用的位置、旋转或缩放"),
    }
    Ok(local)
}

fn plan(input: Request) -> Result<Value> {
    let Request {
        nodes,
        roots,
        centers,
        parts,
        edit,
    } = input;
    let (copies, groups) = partition(&edit.kind, parts)?;
    let n = nodes.len();
    if n > LIMIT || edit.nodes.is_empty() || edit.nodes.len() > n || copies > 1024 {
        return Err(STALE);
    }
    let frames = Frames::new(&nodes, &roots)?;
    let selected: HashSet<_> = edit.nodes.iter().copied().collect();
    let active = edit.node;
    if selected.len() != edit.nodes.len()
        || !selected.contains(&active)
        || selected
            .iter()
            .any(|&id| id >= n || !frames.present[id] || nodes[id].data.mesh.is_none())
    {
        return Err(STALE);
    }
    let [x, y, z] = edit.offset;
    // All external distances are in meters and Z-up.
    let offset = [x, z, -y];
    let mut changes = Vec::new();
    let mut created = Vec::new();
    let mut selection = edit.nodes.clone();
    let mut focus = active;
    let mode = edit.mode.as_deref().unwrap_or_default();
    match edit.kind.as_str() {
        "duplicateObjects" | "separateFaces" | "separateMaterial" | "separateLoose" => {
            let duplicate = edit.kind == "duplicateObjects";
            let list = if duplicate {
                edit.nodes.clone()
            } else {
                vec![active; copies]
            };
            if list.is_empty() {
                return Err("没有可分离的网格");
            }
            if n + list.len() > LIMIT {
                return Err("场景超过一万个节点");
            }
            let mut names: HashSet<_> = nodes.iter().filter_map(|node| node.name.clone()).collect();
            let ids: HashMap<_, _> = list
                .iter()
                .enumerate()
                .map(|(i, id)| (*id, n + i))
                .collect();
            for (i, &id) in list.iter().enumerate() {
                let name = unique(&mut names, nodes[id].name.as_deref());
                let mut parent = frames.parent[id];
                let mut basis = frames.basis(parent);
                // Parent and child selected together: duplicate the branch
                // once, with no double translation and no unselected siblings.
                if duplicate {
                    let mut ancestor = parent;
                    while let Some(p) = ancestor {
                        if let Some(&copy) = ids.get(&p) {
                            parent = Some(copy);
                            basis = moved(frames.world[p], offset);
                            break;
                        }
                        ancestor = frames.parent[p];
                    }
                }
                let matrix = solve(basis, moved(frames.world[id], offset)).ok_or(SINGULAR)?;
                created.push(json!({"from":id,"node":n+i,"name":name,"parent":parent,"matrix":columns(matrix)}));
            }
            selection = (n..n + list.len()).collect();
            focus = ids[&active];
        }
        "joinObjects" => {
            if selected.len() < 2 {
                return Err("合并需要至少两个物体，最后选中的是活动物体");
            }
            for &id in &edit.nodes {
                if id == active {
                    continue;
                }
                let relative = solve(frames.world[active], frames.world[id]).ok_or(SINGULAR)?;
                changes.push(json!({"node":id,"geometry":columns(relative)}));
            }
            selection = vec![active];
        }
        "parentObjects" | "unparentObjects" => {
            let parent = (edit.kind == "parentObjects").then_some(active);
            if parent.is_some() {
                let mut ancestor = frames.parent[active];
                while let Some(id) = ancestor {
                    if selected.contains(&id) {
                        return Err("活动物体是所选物体的子级，会导致循环");
                    }
                    ancestor = frames.parent[id];
                }
            }
            for &id in &edit.nodes {
                if parent == Some(id) || frames.parent[id] == parent {
                    continue;
                }
                let matrix = solve(frames.basis(parent), frames.world[id]).ok_or(SINGULAR)?;
                changes.push(json!({"node":id,"parent":parent,"matrix":columns(matrix)}));
            }
            if changes.is_empty() {
                return Err("没有可改变的父子关系");
            }
        }
        "duplicateFaces" => {
            let local =
                solve(frames.world[active], moved(frames.world[active], offset)).ok_or(SINGULAR)?;
            changes.push(json!({"node":active,"geometry":columns(local)}));
        }
        "applyTransform" | "setOrigin" => {
            let mut next = HashMap::new();
            let mut pending = roots.clone();
            while let Some(id) = pending.pop() {
                pending.extend(nodes[id].data.children.iter().copied());
                if !selected.contains(&id) {
                    continue;
                }
                let world = frames.world[id];
                let desired = if edit.kind == "applyTransform" {
                    let parent = frames.parent[id];
                    let basis = parent
                        .and_then(|p| next.get(&p).copied())
                        .unwrap_or_else(|| frames.basis(parent));
                    multiply(basis, residual(frames.local[id], mode)?)
                } else {
                    let point = match mode {
                        "bounds" => map(world, *centers.get(&id).ok_or(STALE)?),
                        "cursor" => offset,
                        "world" => [0.; 3],
                        _ => return Err("请选择物体原点位置"),
                    };
                    let mut w = world;
                    for i in 0..3 {
                        w[i][3] = point[i];
                    }
                    w
                };
                if different(desired, world) {
                    next.insert(id, desired);
                }
            }
            if next.is_empty() {
                return Err("所选物体已经处于目标状态");
            }
            // A parent's new basis must not displace a child, selected or not.
            for id in 0..n {
                if !frames.present[id] {
                    continue;
                }
                let parent = frames.parent[id];
                let new_parent = parent.and_then(|p| next.get(&p).copied());
                let new_world = next.get(&id).copied();
                if new_parent.is_none() && new_world.is_none() {
                    continue;
                }
                let basis = new_parent.unwrap_or_else(|| frames.basis(parent));
                let target = new_world.unwrap_or(frames.world[id]);
                let local = solve(basis, target).ok_or(SINGULAR)?;
                let mut row = json!({"node":id,"matrix":columns(local)});
                if new_world.is_some() {
                    row["geometry"] =
                        json!(columns(solve(target, frames.world[id]).ok_or(SINGULAR)?));
                }
                changes.push(row);
            }
        }
        _ => return Err("不支持的物体操作"),
    }
    Ok(
        json!({"changes":changes,"created":created,"groups":groups,"selection":{"object":true,"node":focus,"nodes":selection}}),
    )
}

pub fn run(
    input: impl Read,
    output: impl Write,
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let request = serde_json::from_reader(input)?;
    let result = plan(request)?;
    serde_json::to_writer(output, &result)?;
    Ok(())
}
