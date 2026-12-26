//! Resolve a GLB scene to a stable node and primitive layout before decoding geometry.

use crate::mesh_vectors::{cross, dot};
use crate::model_transform::{rotation, Matrix};
use serde::{de::IgnoredAny, Deserialize, Deserializer};
use std::ffi::c_char;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

const INVALID: &str = "GLB 场景结构无效";
const REFERENCE: &str = "GLB 引用超出范围";
const TRANSFORM: &str = "GLB 物体变换无效";
const ABSENT: isize = -1;

type SceneResult<T> = Result<T, &'static str>;

#[repr(C)]
pub struct NodeBinding {
    pub(crate) id: usize,
    pub(crate) parent: isize,
    pub(crate) local: Matrix,
}

#[repr(C)]
pub struct PrimitiveBinding {
    pub(crate) node: usize,
    pub(crate) mesh: usize,
    pub(crate) primitive: usize,
    pub(crate) position: usize,
    pub(crate) indices: isize,
    pub(crate) uv: isize,
    pub(crate) normal: isize,
    pub(crate) material: isize,
}

pub struct ScenePlan {
    roots: Vec<usize>,
    pub(crate) nodes: Vec<NodeBinding>,
    pub(crate) primitives: Vec<PrimitiveBinding>,
    pub(crate) fallback: isize,
    triangle_count: usize,
}

#[repr(C)]
pub struct Bindings {
    roots: *const usize,
    root_count: usize,
    nodes: *const NodeBinding,
    node_count: usize,
    primitives: *const PrimitiveBinding,
    primitive_count: usize,
    fallback: isize,
    triangle_count: usize,
}

// These records only read geometry metadata. Editor extras and unknown
// extensions stay in the original JSON used by the exporter.
#[derive(Deserialize)]
struct Document {
    #[serde(default)]
    scene: usize,
    scenes: Vec<Root>,
    nodes: Vec<Node>,
    meshes: Vec<Mesh>,
    accessors: Vec<Accessor>,
    #[serde(default)]
    materials: Vec<IgnoredAny>,
    #[serde(default)]
    skins: Vec<Skin>,
    #[serde(default, rename = "extensionsRequired")]
    required_extensions: Vec<String>,
}

#[derive(Deserialize)]
pub(crate) struct Root {
    pub(crate) nodes: Vec<usize>,
}

#[derive(Deserialize)]
struct Skin {
    joints: Vec<usize>,
    #[serde(rename = "inverseBindMatrices")]
    inverse: Option<usize>,
}

#[derive(Deserialize)]
pub(crate) struct Node {
    skin: Option<usize>,
    pub(crate) mesh: Option<usize>,
    matrix: Option<[f64; 16]>,
    pub(crate) rotation: Option<[f64; 4]>,
    pub(crate) scale: Option<[f64; 3]>,
    pub(crate) translation: Option<[f64; 3]>,
    #[serde(default)]
    pub(crate) children: Vec<usize>,
    #[serde(default)]
    extensions: Extensions,
}

#[derive(Default, Deserialize)]
struct Extensions {
    #[serde(rename = "EXT_mesh_gpu_instancing")]
    gpu_instancing: Option<IgnoredAny>,
    #[serde(rename = "KHR_draco_mesh_compression")]
    draco: Option<IgnoredAny>,
}

#[derive(Deserialize)]
struct Mesh {
    primitives: Vec<Primitive>,
}

#[derive(Deserialize)]
struct Primitive {
    attributes: Attributes,
    mode: Option<u32>,
    indices: Option<usize>,
    #[serde(default)]
    targets: Vec<std::collections::BTreeMap<String, usize>>,
    #[serde(default)]
    extensions: Extensions,
    #[serde(default, deserialize_with = "material_entry")]
    material: Option<Option<usize>>,
}

fn material_entry<'de, D: Deserializer<'de>>(source: D) -> Result<Option<Option<usize>>, D::Error> {
    // Missing slots receive the registration default. An explicit null has
    // historically been treated as an unbound material.
    Option::deserialize(source).map(Some)
}

#[derive(Deserialize)]
struct Attributes {
    #[serde(rename = "JOINTS_0")]
    joints: Option<usize>,
    #[serde(rename = "WEIGHTS_0")]
    weights: Option<usize>,
    #[serde(rename = "POSITION")]
    position: usize,
    #[serde(rename = "TEXCOORD_0")]
    uv: Option<usize>,
    #[serde(rename = "NORMAL")]
    normal: Option<usize>,
}

#[derive(Deserialize)]
struct Accessor {
    #[serde(rename = "type")]
    shape: Option<String>,
    #[serde(rename = "componentType")]
    component: u32,
    count: u64,
}

fn lookup<T>(items: &[T], key: usize) -> SceneResult<&T> {
    items.get(key).ok_or(REFERENCE)
}

fn optional_index<T>(items: &[T], key: Option<usize>) -> SceneResult<isize> {
    key.map_or(Ok(ABSENT), |key| {
        lookup(items, key)?;
        isize::try_from(key).map_err(|_| REFERENCE)
    })
}

pub(crate) fn transform(node: &Node) -> SceneResult<Matrix> {
    let matrix = if let Some(values) = node.matrix {
        std::array::from_fn(|row| std::array::from_fn(|col| values[col * 4 + row]))
    } else {
        let orientation = node.rotation.unwrap_or([0., 0., 0., 1.]);
        let length = orientation.iter().map(|value| value * value).sum::<f64>().sqrt().max(1e-20);
        let [sx, sy, sz] = node.scale.unwrap_or([1.; 3]);
        let [tx, ty, tz] = node.translation.unwrap_or([0.; 3]);
        let [[a, b, c], [d, e, f], [g, h, i]] = rotation(orientation.map(|value| value / length));
        [
            [a * sx, b * sy, c * sz, tx],
            [d * sx, e * sy, f * sz, ty],
            [g * sx, h * sy, i * sz, tz],
            [0., 0., 0., 1.],
        ]
    };
    let [a, b, c] = [matrix[0], matrix[1], matrix[2]].map(|[x, y, z, _]| [x, y, z]);
    let [x, y, z, w] = matrix[3];
    if !matrix.iter().flatten().all(|value| value.is_finite())
        || x.abs() > 1e-8 || y.abs() > 1e-8 || z.abs() > 1e-8 || (w-1.).abs() > 1e-5 + 1e-8
        || dot(a, cross(b, c)).abs() < 1e-18
    {
        return Err(TRANSFORM);
    }
    Ok(matrix)
}

// Only consult the editor history when a mesh or a material has no users.
// Avoid decoding unrelated extras (especially large vertex/face group arrays).
pub(crate) fn allows_detached_material(data: &[u8]) -> bool {
    #[derive(Deserialize)]
    struct Header { asset: Asset }
    #[derive(Deserialize)]
    struct Asset { extras: Extras }
    #[derive(Deserialize)]
    struct Extras {
        #[serde(rename = "arachneHardSurface")]
        history: Option<History>,
        #[serde(rename = "arachneEmptyScene", default)]
        empty_scene: bool,
    }
    #[derive(Deserialize)]
    struct History { version: u32, steps: Vec<Step> }
    #[derive(Deserialize)]
    struct Step { r#type: String }

    let Ok(header) = serde_json::from_slice::<Header>(data) else { return false };
    let extras = header.asset.extras;
    if extras.empty_scene { return true; }
    let Some(history) = extras.history else { return false };
    history.version == 2 && history.steps.iter().any(|step|
        matches!(step.r#type.as_str(), "deleteObjects" | "deleteElements"))
}

impl ScenePlan {
    pub(crate) fn parse(data: &[u8], registration: bool) -> SceneResult<Self> {
        let doc: Document = serde_json::from_slice(data).map_err(|_| INVALID)?;
        let nodes = &doc.nodes;
        for skin in &doc.skins {
            if skin.joints.is_empty() || skin.joints.iter().any(|&id| id >= nodes.len()) {
                return Err("骨架关节引用无效");
            }
            if let Some(id) = skin.inverse {
                let a = lookup(&doc.accessors, id)?;
                if a.component != 5126 || a.shape.as_deref() != Some("MAT4") || a.count < skin.joints.len() as u64 {
                    return Err("骨架绑定矩阵无效");
                }
            }
        }
        if nodes.iter().any(|node| node.extensions.gpu_instancing.is_some()) {
            return Err("请先将GPU 实例转换成静态网格");
        }
        if doc.required_extensions.iter().any(|name|
            matches!(name.as_str(), "KHR_draco_mesh_compression" | "EXT_meshopt_compression" | "KHR_texture_basisu"))
        {
            return Err("请导出未使用 Draco、Meshopt 或 KTX2 压缩的 GLB");
        }
        let selected_roots = &lookup(&doc.scenes, doc.scene)?.nodes;
        let hierarchy_error = "GLB 场景层级存在循环、重复节点或过多节点";
        if selected_roots.len() > 10000 {
            return Err(hierarchy_error);
        }
        let roots = selected_roots.clone();
        let meshes = &doc.meshes;
        let material_count = doc.materials.len();
        let fallback = if registration && (material_count == 0 || meshes.iter().any(|mesh|
            mesh.primitives.iter().any(|primitive| primitive.material.is_none())))
        {
            material_count as isize
        } else {
            ABSENT
        };
        let accessors = &doc.accessors;
        let mut seen = vec![false; nodes.len()];
        let mut pending: Vec<_> = roots.iter().rev().map(|&key| (key, ABSENT)).collect();
        let limit = if registration { crate::capacity::import_triangles() } else { crate::capacity::TRIANGLES };
        let mut plan = Self { roots, nodes: Vec::new(), primitives: Vec::new(), fallback, triangle_count: 0 };

        // Emit the original depth-first order, including each node that
        // instances a mesh. Stable IDs do not depend on a hash table.
        while let Some((key, parent)) = pending.pop() {
            let node = lookup(nodes, key)?;
            if seen[key] || plan.nodes.len() >= 10000 {
                return Err(hierarchy_error);
            }
            seen[key] = true;
            plan.nodes.push(NodeBinding { id: key, parent, local: transform(node)? });
            if let Some(mesh) = node.mesh {
                for (primitive_id, primitive) in lookup(meshes, mesh)?.primitives.iter().enumerate() {
                    if primitive.mode.unwrap_or(4) != 4 || primitive.extensions.draco.is_some() {
                        return Err("GLB 只支持未压缩的三角网格");
                    }
                    let attributes = &primitive.attributes;
                    let positions = lookup(accessors, attributes.position)?;
                    if let Some(id) = node.skin {
                        lookup(&doc.skins, id)?;
                        let j = lookup(accessors, attributes.joints.ok_or("缺少关节索引")?)?;
                        let w = lookup(accessors, attributes.weights.ok_or("缺少关节权重")?)?;
                        if !matches!(j.component, 5121 | 5123) || !matches!(w.component, 5121 | 5123 | 5126)
                            || [j, w].iter().any(|a| a.count != positions.count || a.shape.as_deref() != Some("VEC4")) {
                            return Err("蒙皮属性与网格不匹配");
                        }
                    }
                    for target in &primitive.targets {
                        if target.is_empty() { return Err("形态键为空"); }
                        for (name, &id) in target {
                            let a = lookup(accessors, id)?;
                            if !matches!(name.as_str(), "POSITION" | "NORMAL" | "TANGENT")
                                || a.count != positions.count || a.component != 5126 || a.shape.as_deref() != Some("VEC3") {
                                return Err("形态键与网格不匹配");
                            }
                        }
                    }
                    if positions.component != 5126 {
                        return Err("请将量化顶点位置转换为浮点数后再导入");
                    }
                    let indices = optional_index(accessors, primitive.indices)?;
                    let indexed = if indices == ABSENT { positions } else { &accessors[indices as usize] };
                    let count = indexed.count;
                    if count == 0 || count > (crate::capacity::TRIANGLES * 3) as u64 {
                        return Err("GLB 顶点数据越界");
                    }
                    if count % 3 != 0 {
                        return Err("GLB 三角形索引无效");
                    }
                    plan.triangle_count += count as usize / 3;
                    if plan.triangle_count > limit {
                        return Err("GLB 场景三角面超过当前上限。可在设置 → 系统与性能 → 工程容量上限中调整，或分批导入");
                    }
                    let material = match primitive.material {
                        Some(Some(key)) if key < material_count + usize::from(fallback != ABSENT) => key as isize,
                        Some(Some(_)) => return Err(REFERENCE),
                        Some(None) => ABSENT,
                        None => fallback,
                    };
                    plan.primitives.push(PrimitiveBinding {
                        node: key, mesh, primitive: primitive_id, position: attributes.position,
                        indices, uv: optional_index(accessors, attributes.uv)?,
                        normal: optional_index(accessors, attributes.normal)?, material,
                    });
                }
            }
            if plan.nodes.len() + pending.len() + node.children.len() > 10000 {
                return Err(hierarchy_error);
            }
            pending.extend(node.children.iter().rev().map(|&child| (child, key as isize)));
        }
        // A new scene or authored deletion can have no mesh users. Ordinary
        // imports must still provide a drawable mesh.
        if plan.primitives.is_empty() && !allows_detached_material(data) {
            return Err("GLB 中没有可登记的三角网格");
        }
        Ok(plan)
    }

    fn bindings(&self) -> Bindings {
        Bindings {
            roots: self.roots.as_ptr(), root_count: self.roots.len(),
            nodes: self.nodes.as_ptr(), node_count: self.nodes.len(),
            primitives: self.primitives.as_ptr(), primitive_count: self.primitives.len(),
            fallback: self.fallback, triangle_count: self.triangle_count,
        }
    }
}

/// Parse the scene once and lend ordered bindings until the returned handle is freed.
///
/// # Safety
/// Metadata is a live buffer of size bytes. Bindings and error are disjoint
/// writable outputs. Error has capacity bytes.
#[no_mangle]
pub unsafe extern "C" fn arachne_plan_glb_scene_v1(
    metadata: *const c_char,
    size: usize,
    registration: bool,
    bindings: &mut MaybeUninit<Bindings>,
    error: *mut u8,
    capacity: usize,
) -> *mut ScenePlan {
    let bytes = unsafe { from_raw_parts(metadata.cast::<u8>(), size) };
    match ScenePlan::parse(bytes, registration) {
        Ok(plan) => {
            bindings.write(plan.bindings());
            Box::into_raw(Box::new(plan))
        }
        Err(message) => {
            let length = message.len().min(capacity.saturating_sub(1));
            unsafe { from_raw_parts_mut(error, length) }.copy_from_slice(&message.as_bytes()[..length]);
            std::ptr::null_mut()
        }
    }
}

/// # Safety
/// Release a live handle returned by arachne_plan_glb_scene_v1 exactly once.
#[no_mangle]
pub unsafe extern "C" fn arachne_release_glb_scene_v1(plan: *mut ScenePlan) {
    drop(unsafe { Box::from_raw(plan) });
}

#[test]
fn animated_mesh_requires_matching_skin_and_morph_slots() {
    let mut doc = serde_json::json!({
        "scenes":[{"nodes":[0,1]}],"nodes":[{"mesh":0,"skin":0},{}],
        "skins":[{"joints":[1]}],
        "meshes":[{"primitives":[{
            "attributes":{"POSITION":0,"JOINTS_0":1,"WEIGHTS_0":2},
            "targets":[{"POSITION":3}]
        }]}],
        "accessors":[
            {"componentType":5126,"count":3,"type":"VEC3"},
            {"componentType":5123,"count":3,"type":"VEC4"},
            {"componentType":5126,"count":3,"type":"VEC4"},
            {"componentType":5126,"count":3,"type":"VEC3"}
        ]
    });
    let valid = |d: &serde_json::Value| ScenePlan::parse(&serde_json::to_vec(d).unwrap(), true).is_ok();
    assert!(valid(&doc));
    for index in 1..=3 {
        doc["accessors"][index]["count"] = 2.into();
        assert!(!valid(&doc));
        doc["accessors"][index]["count"] = 3.into();
    }
    doc["skins"][0]["joints"][0] = 2.into();
    assert!(!valid(&doc));
}
