//! Encode the same SVG profile meshes used by the Three.js preview as GLB.

use super::profile::{self, Finish, Mesh, Vertex};
use crate::glb_writer::write_glb_stream;
use serde_json::{json, Value};

const BAD_FINISH: &str = "SVG 部件材质无效";
const WRITE_FAILED: &str = "无法生成 SVG 部件的 GLB 文件";

#[derive(Default)]
struct Geometry {
    bytes: Vec<u8>,
    views: Vec<Value>,
    accessors: Vec<Value>,
}

impl Geometry {
    fn view(&mut self, offset: usize, target: u32, stride: Option<usize>) -> usize {
        let index = self.views.len();
        let mut view = json!({
            "buffer": 0, "byteOffset": offset, "byteLength": self.bytes.len() - offset, "target": target
        });
        if let Some(stride) = stride {
            view["byteStride"] = json!(stride);
        }
        self.views.push(view);
        self.bytes.resize(self.bytes.len().next_multiple_of(4), 0);
        index
    }

    fn attribute<const N: usize>(
        &mut self,
        kind: &str,
        vertices: &[Vertex],
        read: impl Fn(&Vertex) -> [f32; N],
    ) -> usize {
        let offset = self.bytes.len();
        let mut low = [f32::INFINITY; N];
        let mut high = [f32::NEG_INFINITY; N];
        for vertex in vertices {
            for (axis, value) in read(vertex).into_iter().enumerate() {
                low[axis] = low[axis].min(value);
                high[axis] = high[axis].max(value);
                self.bytes.extend(value.to_le_bytes());
            }
        }
        let view = self.view(offset, 34962, Some(N * 4));
        let index = self.accessors.len();
        self.accessors.push(json!({
            "bufferView": view, "componentType": 5126, "count": vertices.len(), "type": kind,
            "min": low.map(f64::from).as_slice(), "max": high.map(f64::from).as_slice()
        }));
        index
    }

    fn indices(&mut self, mesh: &Mesh) -> usize {
        let offset = self.bytes.len();
        let component_type = if mesh.uses_large_indices() {
            self.bytes
                .extend(mesh.indices.iter().flat_map(|i| i.to_le_bytes()));
            5125
        } else {
            self.bytes
                .extend(mesh.indices.iter().flat_map(|&i| (i as u16).to_le_bytes()));
            5123
        };
        let view = self.view(offset, 34963, None);
        let index = self.accessors.len();
        self.accessors.push(json!({
            "bufferView": view, "componentType": component_type, "count": mesh.indices.len(),
            "type": "SCALAR", "min": [0], "max": [mesh.vertices.len() - 1]
        }));
        index
    }

    fn primitive(&mut self, mesh: &Mesh, material: usize) -> Value {
        let length = |normal: [f32; 3]| {
            normal
                .map(f64::from)
                .iter()
                .map(|n| n * n)
                .sum::<f64>()
                .sqrt()
        };
        let repair = mesh
            .vertices
            .iter()
            .any(|v| (length(v.normal) - 1.0).abs() > 0.0005);
        let position = self.attribute("VEC3", &mesh.vertices, |v| v.position);
        let normal = self.attribute("VEC3", &mesh.vertices, |v| {
            if !repair {
                return v.normal;
            }
            let size = length(v.normal);
            if size == 0.0 {
                [1.0, 0.0, 0.0]
            } else {
                v.normal.map(|n| (f64::from(n) / size) as f32)
            }
        });
        let uv = self.attribute("VEC2", &mesh.vertices, |v| v.uv);
        let indices = self.indices(mesh);
        json!({
            "mode": 4, "indices": indices, "material": material,
            "attributes": {"POSITION": position, "NORMAL": normal, "TEXCOORD_0": uv}
        })
    }
}

fn material(finish: &Finish) -> Result<Value, &'static str> {
    let [r, g, b] = finish.color;
    if [r, g, b, finish.metalness, finish.roughness]
        .into_iter()
        .any(|n| !(0.0..=1.0).contains(&n))
    {
        return Err(BAD_FINISH);
    }
    let mut pbr = json!({"metallicFactor": finish.metalness, "roughnessFactor": finish.roughness});
    if [r, g, b] != [1.0; 3] {
        // Three.Color supplies linear working RGB, as required for these factors.
        pbr["baseColorFactor"] = json!([r, g, b, 1]);
    }
    let mut value = json!({"pbrMetallicRoughness": pbr});
    if !finish.name.is_empty() {
        value["name"] = json!(finish.name);
    }
    Ok(value)
}

pub(super) fn export(input: &[u8]) -> Result<Vec<u8>, &'static str> {
    let meshes = profile::scene(input)?;
    let count = meshes.len();
    let mut geometry = Geometry::default();
    let mut nodes = vec![json!({"children": (1..=count).collect::<Vec<_>>()})];
    let mut materials = Vec::with_capacity(count);
    let mut named_meshes = Vec::with_capacity(count);
    for (i, mesh) in meshes.iter().enumerate() {
        let finish = mesh.finish.as_ref().ok_or(BAD_FINISH)?;
        materials.push(material(finish)?);
        named_meshes.push(json!({"primitives": [geometry.primitive(mesh, i)]}));
        let mut node = json!({"mesh": i});
        if !finish.name.is_empty() {
            node["name"] = json!(finish.name);
        }
        let [x, y, z] = mesh.origin;
        if mesh.origin != [0.0; 3] {
            node["matrix"] = json!([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
        }
        nodes.push(node);
    }
    let doc = json!({
        "asset": {"version": "2.0", "generator": "Arachne"},
        "scene": 0, "scenes": [{"name": "AuxScene", "nodes": [0]}],
        "nodes": nodes, "meshes": named_meshes, "materials": materials,
        "accessors": geometry.accessors, "bufferViews": geometry.views,
        "buffers": [{"byteLength": geometry.bytes.len()}]
    });
    let json = serde_json::to_vec(&doc).map_err(|_| WRITE_FAILED)?;
    let mut out = Vec::with_capacity(31 + json.len() + geometry.bytes.len());
    write_glb_stream(&mut out, &json, &geometry.bytes).map_err(|_| WRITE_FAILED)?;
    Ok(out)
}
