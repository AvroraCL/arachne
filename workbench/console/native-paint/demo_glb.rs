//! The original Arachne sample model with its authored winding and UV layout.

use crate::glb_binary::write_glb;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::Path;

pub(crate) const FACES: [[usize; 4]; 6] = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
];
pub(crate) const HOUSING: [[f64; 3]; 2] = [[-2.0, -1.3, -0.5], [2.0, 1.3, 0.35]];
pub(crate) const COVER: [[f64; 3]; 2] = [[0.85, 0.5, 0.35], [1.55, 1.05, 0.7]];

pub(crate) fn demo_uv(face: usize) -> [[f64; 2]; 4] {
    let u = (face % 4) as f64 * 0.25;
    let v = (face / 4) as f64 * 0.25;
    [
        [u + 0.02, v + 0.02],
        [u + 0.23, v + 0.02],
        [u + 0.23, v + 0.23],
        [u + 0.02, v + 0.23],
    ]
}

pub fn write_demo_glb(path: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let mut model = MeshData::default();
    model.add_box(HOUSING[0], HOUSING[1], 0, true);
    model.add_box(COVER[0], COVER[1], 1, false);
    let scene = Demo {
        asset: Asset {
            version: "2.0",
            generator: "Arachne",
        },
        scene: 0,
        scenes: [json!({"nodes":[0,1]})],
        nodes: [
            Node {
                name: "Housing",
                mesh: 0,
            },
            Node {
                name: "Cover",
                mesh: 1,
            },
        ],
        materials: [
            json!({"name":"Housing","pbrMetallicRoughness":{
                "baseColorFactor":[0.061,0.078,0.112,1],"metallicFactor":0,"roughnessFactor":0.46
            }}),
            json!({"name":"Cover","pbrMetallicRoughness":{
                "baseColorFactor":[0.18,0.2,0.23,1],"metallicFactor":0.2,"roughnessFactor":0.32
            }}),
        ],
        meshes: model.meshes,
        buffer_views: model.views,
        accessors: model.accessors,
        buffers: [json!({"byteLength":model.binary.len()})],
    };
    write_glb(path, &serde_json::to_vec(&scene)?, &model.binary)?;
    Ok(())
}

// Preserve the released source bytes as well as the geometry. Source hashes
// are part of registered model bindings.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Demo {
    asset: Asset,
    scene: usize,
    scenes: [Value; 1],
    nodes: [Node; 2],
    materials: [Value; 2],
    meshes: Vec<Value>,
    buffer_views: Vec<View>,
    accessors: Vec<Accessor>,
    buffers: [Value; 1],
}

#[derive(Serialize)]
struct Asset {
    version: &'static str,
    generator: &'static str,
}

#[derive(Serialize)]
struct Node {
    name: &'static str,
    mesh: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct View {
    buffer: usize,
    byte_offset: usize,
    byte_length: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Accessor {
    buffer_view: usize,
    component_type: u16,
    count: usize,
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    min: Option<[Value; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max: Option<[Value; 3]>,
}

#[derive(Default)]
struct MeshData {
    binary: Vec<u8>,
    meshes: Vec<Value>,
    views: Vec<View>,
    accessors: Vec<Accessor>,
}

impl MeshData {
    fn add_box(&mut self, min: [f64; 3], max: [f64; 3], material: usize, with_uv: bool) {
        let [x0, y0, z0] = min;
        let [x1, y1, z1] = max;
        // Authored Z-up positions rotated into glTF Y-up.
        let points = [
            [x0, z0, -y0],
            [x1, z0, -y0],
            [x1, z0, -y1],
            [x0, z0, -y1],
            [x0, z1, -y0],
            [x1, z1, -y0],
            [x1, z1, -y1],
            [x0, z1, -y1],
        ];
        let positions = FACES.iter().flatten().flat_map(|&i| points[i]);
        let position = self.add_accessor(positions.flat_map(float_bytes), 5126, 24, "VEC3");
        self.accessors[position].min = Some([x0, z0, -y1].map(bound));
        self.accessors[position].max = Some([x1, z1, -y0].map(bound));

        let mut attributes = json!({"POSITION":position});
        if with_uv {
            let uv = (0..6).flat_map(demo_uv);
            attributes["TEXCOORD_0"] =
                json!(self.add_accessor(uv.flatten().flat_map(float_bytes), 5126, 24, "VEC2"));
        }
        let indices =
            (0..6_u16).flat_map(|face| [0, 1, 2, 0, 2, 3].map(|corner| face * 4 + corner));
        let indices = self.add_accessor(indices.flat_map(u16::to_le_bytes), 5123, 36, "SCALAR");
        self.meshes.push(
            json!({"primitives":[{"attributes":attributes,"indices":indices,"material":material}]}),
        );
    }

    fn add_accessor(
        &mut self,
        bytes: impl Iterator<Item = u8>,
        component_type: u16,
        count: usize,
        kind: &'static str,
    ) -> usize {
        let byte_offset = self.binary.len().next_multiple_of(4);
        self.binary.resize(byte_offset, 0);
        self.binary.extend(bytes);
        let buffer_view = self.views.len();
        self.views.push(View {
            buffer: 0,
            byte_offset,
            byte_length: self.binary.len() - byte_offset,
        });
        let index = self.accessors.len();
        self.accessors.push(Accessor {
            buffer_view,
            component_type,
            count,
            kind,
            min: None,
            max: None,
        });
        index
    }
}

fn float_bytes(value: f64) -> [u8; 4] {
    (value as f32).to_le_bytes()
}

fn bound(value: f64) -> Value {
    if value.fract() == 0.0 {
        json!(value as i64)
    } else {
        json!(value)
    }
}
