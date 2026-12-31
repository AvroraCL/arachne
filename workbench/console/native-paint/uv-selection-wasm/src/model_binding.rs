//! Bind editor commands to stable object and vertex IDs in the registered source.

use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{value::RawValue, Value};
use std::collections::{HashMap, HashSet};

const INVALID: &str = "建模命令或模型绑定无效";
const MISSING_TOPOLOGY: &str = "建模命令与原拓扑绑定不一致";
const SEAM: &str = "原 UV 接缝顶点必须保持一致";
const MIXED: &str = "建模命令同时修改同一物体和网格";
const NATIVE_MISMATCH: &str = "建模步骤与网格目标或共享顶点的对应关系不一致";

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request<'a> {
    steps: Vec<Step>,
    model_sha256: Option<String>,
    #[serde(default, borrow, deserialize_with = "present")]
    native_steps: Option<&'a RawValue>,
}

fn present<'de, D: Deserializer<'de>>(
    reader: D,
) -> std::result::Result<Option<&'de RawValue>, D::Error> {
    <&RawValue>::deserialize(reader).map(Some)
}

// The existing wire comparison uses JSON.stringify: property order matters,
// while an integral float and the same integer serialize identically.
fn same_native_steps(expected: &Value, actual: &Value) -> bool {
    match (expected, actual) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter().zip(b).all(|((name, value), (other, item))| {
                    name == other && same_native_steps(value, item)
                })
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same_native_steps(a, b))
        }
        (a, b) => a == b,
    }
}

#[derive(Deserialize)]
pub(crate) struct Step {
    #[serde(rename = "type")]
    kind: Option<String>,
    matrix: Option<[f64; 16]>,
    targets: Vec<Target>,
}

#[cfg(not(target_arch = "wasm32"))]
impl Step {
    pub(crate) fn needs_topology(&self) -> bool {
        self.targets.iter().any(|target| target.mesh.is_some())
    }
}

#[derive(Deserialize)]
struct Target {
    id: Option<usize>,
    mesh: Option<usize>,
    vertices: Option<Vec<usize>>,
    positions: Option<Vec<f64>>,
}

#[derive(Deserialize)]
struct Scene {
    #[serde(default)]
    scene: usize,
    scenes: Vec<Roots>,
    nodes: Vec<Node>,
    meshes: Vec<Mesh>,
    accessors: Vec<Shape>,
}

#[derive(Deserialize)]
struct Roots {
    nodes: Vec<usize>,
}

#[derive(Deserialize)]
struct Node {
    name: Option<String>,
    mesh: Option<usize>,
    #[serde(default)]
    children: Vec<usize>,
}

impl Node {
    fn name(&self) -> Result<&str> {
        self.name
            .as_deref()
            .filter(|label| !label.is_empty())
            .ok_or(INVALID)
    }
}

#[derive(Deserialize)]
struct Mesh {
    primitives: Vec<Primitive>,
}

#[derive(Deserialize)]
struct Primitive {
    attributes: Attributes,
}

#[derive(Deserialize)]
struct Attributes {
    #[serde(rename = "POSITION")]
    position: usize,
}

#[derive(Deserialize)]
struct Shape {
    count: usize,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Topology {
    model_sha256: Option<String>,
    primitives: HashMap<String, TopologyPart>,
}

#[derive(Deserialize)]
struct TopologyPart {
    // Legacy Blender caches may use -1 for unreferenced viewport vertices.
    vertices: Vec<i64>,
}

struct Surface<'a> {
    object: &'a Node,
    aliases: Option<&'a [i64]>,
}

fn surfaces<'a>(scene: &'a Scene, topology: &'a Topology) -> Result<Vec<Surface<'a>>> {
    let roots = &scene.scenes.get(scene.scene).ok_or(INVALID)?.nodes;
    let mut pending: Vec<_> = roots.iter().rev().copied().collect();
    let mut visited = HashSet::new();
    let mut surfaces = Vec::new();
    while let Some(id) = pending.pop() {
        if !visited.insert(id) {
            return Err(INVALID);
        }
        let node = scene.nodes.get(id).ok_or(INVALID)?;
        pending.extend(node.children.iter().rev());
        if let Some(mesh) = node.mesh {
            for (index, primitive) in scene
                .meshes
                .get(mesh)
                .ok_or(INVALID)?
                .primitives
                .iter()
                .enumerate()
            {
                let count = scene
                    .accessors
                    .get(primitive.attributes.position)
                    .ok_or(INVALID)?
                    .count;
                let aliases = topology
                    .primitives
                    .get(&format!("{mesh}:{index}"))
                    .filter(|part| part.vertices.len() == count)
                    .map(|part| part.vertices.as_slice());
                surfaces.push(Surface {
                    object: node,
                    aliases,
                });
            }
        }
    }
    Ok(surfaces)
}

#[derive(Serialize)]
pub(crate) struct BoundStep<'a> {
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    kind: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    matrix: Option<[f64; 16]>,
    targets: Vec<BoundTarget<'a>>,
}

#[derive(Serialize)]
struct BoundTarget<'a> {
    object: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    vertices: Option<Vec<usize>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    positions: Option<Vec<f64>>,
}

#[derive(Default)]
struct PointEdit {
    position: [f64; 3],
    copies: usize,
}

enum Edit {
    Object,
    Transform(Vec<usize>),
    Positions(IndexMap<usize, PointEdit>),
}

// Matrix transforms only need the first occurrence of each authored ID.
// A mesh can start at a nonzero ID, and sparse IDs must not inflate storage.
fn unique_aliases(mut ids: Vec<usize>) -> Vec<usize> {
    let Some(&first) = ids.first() else {
        return ids;
    };
    let (lo, hi) = ids
        .iter()
        .fold((first, first), |(lo, hi), &id| (lo.min(id), hi.max(id)));
    if hi - lo < ids.len() * 2 {
        let mut seen = vec![false; hi - lo + 1];
        ids.retain(|&id| !std::mem::replace(&mut seen[id - lo], true));
    } else {
        let mut seen = HashSet::with_capacity(ids.len());
        ids.retain(|&id| seen.insert(id));
    }
    ids
}

fn bind<'a>(
    step: Step,
    scene: &'a Scene,
    surfaces: &'a [Surface<'a>],
    counts: &mut HashMap<&'a str, HashMap<usize, usize>>,
) -> Result<BoundStep<'a>> {
    let absolute = match (step.kind.as_deref(), step.matrix.is_some()) {
        (Some("vertexPositions"), false) => true,
        (None, true) => false,
        _ => return Err(INVALID),
    };
    let mut edits: IndexMap<&'a str, Edit> = IndexMap::new();
    for target in step.targets {
        if let Some(id) = target.id {
            if absolute
                || target.mesh.is_some()
                || target.vertices.is_some()
                || target.positions.is_some()
            {
                return Err(INVALID);
            }
            let name = scene
                .nodes
                .get(id)
                .filter(|node| node.mesh.is_some())
                .ok_or(INVALID)?
                .name()?;
            if edits
                .get(name)
                .is_some_and(|entry| !matches!(entry, Edit::Object))
            {
                return Err(MIXED);
            }
            edits.insert(name, Edit::Object);
            continue;
        }
        let surface = surfaces.get(target.mesh.ok_or(INVALID)?).ok_or(INVALID)?;
        let aliases = surface.aliases.ok_or(MISSING_TOPOLOGY)?;
        let name = surface.object.name()?;
        let edit = edits.entry(name).or_insert_with(|| {
            if absolute {
                Edit::Positions(IndexMap::new())
            } else {
                Edit::Transform(Vec::new())
            }
        });
        if matches!(edit, Edit::Object) {
            return Err(MIXED);
        }
        let vertices = target
            .vertices
            .filter(|vertices| !vertices.is_empty())
            .ok_or(INVALID)?;
        let alias = |vertex: usize| {
            aliases
                .get(vertex)
                .and_then(|&id| usize::try_from(id).ok())
                .ok_or(MISSING_TOPOLOGY)
        };
        match (edit, target.positions) {
            (Edit::Transform(ids), None) => {
                let mut vertices = vertices;
                for vertex in &mut vertices {
                    *vertex = alias(*vertex)?;
                }
                if ids.is_empty() {
                    *ids = vertices;
                } else {
                    ids.extend(vertices);
                }
            }
            (Edit::Positions(points), Some(positions)) if positions.len() == vertices.len() * 3 => {
                points.reserve(vertices.len());
                for (vertex, &position) in vertices.into_iter().zip(positions.as_chunks::<3>().0) {
                    let point = points.entry(alias(vertex)?).or_default();
                    if point.copies != 0 && point.position != position {
                        return Err(SEAM);
                    }
                    point.position = position;
                    point.copies += 1;
                }
            }
            _ => return Err(INVALID),
        }
    }
    if edits.is_empty() {
        return Err(INVALID);
    }
    let targets = edits
        .into_iter()
        .map(|(object, edits)| {
            let (vertices, positions) = match edits {
                Edit::Object => (None, None),
                Edit::Transform(ids) => (Some(unique_aliases(ids)), None),
                Edit::Positions(points) => {
                    let counts = counts.entry(object).or_insert_with(|| {
                        let mut counts = HashMap::with_capacity(points.len());
                        for ids in surfaces
                            .iter()
                            .filter(|surface| surface.object.name.as_deref() == Some(object))
                            .filter_map(|surface| surface.aliases)
                        {
                            for id in ids.iter().filter_map(|&id| usize::try_from(id).ok()) {
                                *counts.entry(id).or_insert(0) += 1;
                            }
                        }
                        counts
                    });
                    if points
                        .iter()
                        .any(|(id, point)| counts.get(id) != Some(&point.copies))
                    {
                        return Err(INVALID);
                    }
                    let vertices = points.keys().copied().collect();
                    let positions = points
                        .into_values()
                        .flat_map(|point| point.position)
                        .collect();
                    (Some(vertices), Some(positions))
                }
            };
            Ok(BoundTarget {
                object,
                vertices,
                positions,
            })
        })
        .collect::<Result<_>>()?;
    Ok(BoundStep {
        kind: absolute.then_some("vertexPositions"),
        matrix: step.matrix,
        targets,
    })
}

pub(crate) fn bind_steps(request: &[u8], model: &[u8], topology: &[u8]) -> Result<Vec<u8>> {
    let request: Request = serde_json::from_slice(request).map_err(|_| INVALID)?;
    bind_parsed(
        request.steps,
        request.model_sha256.as_deref(),
        request.native_steps,
        model,
        topology,
    )
}

pub(crate) fn bind_parsed(
    steps: Vec<Step>,
    model_sha256: Option<&str>,
    native_steps: Option<&RawValue>,
    model: &[u8],
    topology: &[u8],
) -> Result<Vec<u8>> {
    let scene: Scene = serde_json::from_slice(model).map_err(|_| INVALID)?;
    let topology: Topology = if topology.is_empty() {
        Topology::default()
    } else {
        serde_json::from_slice(topology).map_err(|_| MISSING_TOPOLOGY)?
    };
    if !topology.primitives.is_empty()
        && model_sha256.is_some()
        && model_sha256 != topology.model_sha256.as_deref()
    {
        return Err(MISSING_TOPOLOGY);
    }
    let surfaces = surfaces(&scene, &topology)?;
    let mut counts = HashMap::new();
    let steps = steps
        .into_iter()
        .map(|step| bind(step, &scene, &surfaces, &mut counts))
        .collect::<Result<Vec<_>>>()?;
    if let Some(native) = native_steps {
        // Compare one step at a time: the two full JSON trees would otherwise
        // retain two Values per vertex and position component across all steps.
        let actual: Vec<&RawValue> =
            serde_json::from_str(native.get()).map_err(|_| NATIVE_MISMATCH)?;
        if actual.len() != steps.len() {
            return Err(NATIVE_MISMATCH);
        }
        for (step, raw) in steps.iter().zip(actual) {
            let expected = serde_json::to_value(step).map_err(|_| INVALID)?;
            let actual = serde_json::from_str(raw.get()).map_err(|_| NATIVE_MISMATCH)?;
            if !same_native_steps(&expected, &actual) {
                return Err(NATIVE_MISMATCH);
            }
        }
    }
    serde_json::to_vec(&steps).map_err(|_| INVALID)
}
