//! Workbench primitives with the established editor topology and UV charts.
//! Geometry layouts follow the previous Three.js generators (MIT).

use crate::glb_binary::write_glb_stream;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    f64::consts::{PI, TAU},
    io::Write,
    ops::Range,
};

const SEGMENTS: u16 = 48;
const RINGS: u16 = 24;
const FULL_CHART: [f64; 4] = [0.0, 0.0, 1.0, 1.0];
const CORNERS: [[f64; 2]; 4] = [[0.0, 1.0], [1.0, 1.0], [0.0, 0.0], [1.0, 0.0]];

#[derive(Default)]
struct Mesh {
    positions: Vec<[f32; 3]>,
    normals: Vec<[f32; 3]>,
    uv: Vec<[f32; 2]>,
    indices: Vec<u16>,
    face_groups: Vec<u16>,
}

impl Mesh {
    fn vertex(&mut self, position: [f64; 3], normal: [f64; 3], uv: [f64; 2]) {
        self.positions.push(position.map(|value| {
            let value = value as f32;
            if f64::from(value).abs() < 1e-12 {
                0.0
            } else {
                value
            }
        }));
        self.normals.push(normal.map(|value| value as f32));
        self.uv.push(uv.map(|value| value as f32));
    }

    fn triangle(&mut self, indices: [u16; 3], face: u16) {
        self.indices.extend(indices);
        self.face_groups.push(face);
    }

    fn quad(&mut self, [a, b, c, d]: [u16; 4], face: u16) {
        self.triangle([a, b, d], face);
        self.triangle([b, c, d], face);
    }

    fn map_chart(&mut self, range: Range<usize>, [x, y, width, height]: [f64; 4]) {
        let mut mapped = vec![false; self.uv.len()];
        for &index in &self.indices[range] {
            let i = usize::from(index);
            if mapped[i] {
                continue;
            }
            mapped[i] = true;
            let [u, v] = self.uv[i].map(f64::from);
            self.uv[i] = [
                (x + 0.02 + u * (width - 0.04)) as f32,
                (y + 0.02 + (1.0 - v) * (height - 0.04)) as f32,
            ];
        }
    }
}

fn plane() -> Mesh {
    let mut mesh = Mesh::default();
    for uv in CORNERS {
        // Preserve the normal produced by the original -90 degree rotation.
        mesh.vertex(
            [2.0 * uv[0] - 1.0, 0.0, 1.0 - 2.0 * uv[1]],
            [0.0, 1.0, (PI / 2.0).cos()],
            uv,
        );
    }
    mesh.quad([0, 2, 3, 1], 0);
    mesh.map_chart(0..6, FULL_CHART);
    mesh
}

fn cube() -> Mesh {
    let mut mesh = Mesh::default();
    let faces = [
        ([2, 1, 0], [-1.0, -1.0, 1.0]),
        ([2, 1, 0], [1.0, -1.0, -1.0]),
        ([0, 2, 1], [1.0, 1.0, 1.0]),
        ([0, 2, 1], [1.0, -1.0, -1.0]),
        ([0, 1, 2], [1.0, -1.0, 1.0]),
        ([0, 1, 2], [-1.0, -1.0, -1.0]),
    ];
    for (face, ([u, v, w], [horizontal, vertical, depth])) in faces.into_iter().enumerate() {
        let mut normal = [0.0; 3];
        normal[w] = depth;
        for uv in CORNERS {
            let mut position = [0.0; 3];
            position[u] = (2.0 * uv[0] - 1.0) * horizontal;
            position[v] = (1.0 - 2.0 * uv[1]) * vertical;
            position[w] = depth;
            mesh.vertex(position, normal, uv);
        }
        let start = 4 * face as u16;
        mesh.quad([0, 2, 3, 1].map(|index| start + index), face as u16);
        mesh.map_chart(
            face * 6..face * 6 + 6,
            [
                (face % 3) as f64 / 3.0,
                (face / 3) as f64 / 2.0,
                1.0 / 3.0,
                0.5,
            ],
        );
    }
    mesh
}

fn unit([x, y, z]: [f64; 3]) -> [f64; 3] {
    let scale = 1.0 / (x * x + y * y + z * z).sqrt();
    [x * scale, y * scale, z * scale]
}

fn around(index: u16) -> [f64; 2] {
    let theta = f64::from(index) / f64::from(SEGMENTS) * TAU;
    [theta.sin(), theta.cos()]
}

fn sphere() -> Mesh {
    let mut mesh = Mesh::default();
    for ring in 0..=RINGS {
        let v = f64::from(ring) / f64::from(RINGS);
        let theta = v * PI;
        let offset = match ring {
            0 => 0.5 / f64::from(SEGMENTS),
            RINGS => -0.5 / f64::from(SEGMENTS),
            _ => 0.0,
        };
        for i in 0..=SEGMENTS {
            let [sin, cos] = around(i);
            let p = [-cos * theta.sin(), theta.cos(), sin * theta.sin()];
            mesh.vertex(
                p,
                unit(p),
                [f64::from(i) / f64::from(SEGMENTS) + offset, 1.0 - v],
            );
        }
    }
    let stride = SEGMENTS + 1;
    for ring in 0..RINGS {
        for i in 0..SEGMENTS {
            let b = ring * stride + i;
            let (a, c, d) = (b + 1, b + stride, b + stride + 1);
            let face = ring * SEGMENTS + i;
            // The pole bands are triangles, the middle bands are quads.
            if ring == 0 {
                mesh.triangle([b, c, d], face);
            } else if ring == RINGS - 1 {
                mesh.triangle([a, b, d], face);
            } else {
                mesh.quad([a, b, c, d], face);
            }
        }
    }
    mesh.map_chart(0..mesh.indices.len(), FULL_CHART);
    mesh
}

fn cylinder() -> Mesh {
    let mut mesh = Mesh::default();
    for height in [1.0, -1.0] {
        for i in 0..=SEGMENTS {
            let [sin, cos] = around(i);
            mesh.vertex(
                [0.8 * sin, height, 0.8 * cos],
                unit([sin, 0.0, cos]),
                [f64::from(i) / f64::from(SEGMENTS), (height + 1.0) / 2.0],
            );
        }
    }
    for i in 0..SEGMENTS {
        mesh.quad([i, i + SEGMENTS + 1, i + SEGMENTS + 2, i + 1], i);
    }
    mesh.map_chart(0..mesh.indices.len(), [0.0, 0.0, 1.0, 0.56]);
    for (cap, height) in [1.0, -1.0].into_iter().enumerate() {
        let start = mesh.indices.len();
        let center = mesh.positions.len() as u16;
        let rim = center + SEGMENTS;
        let normal = [0.0, height, 0.0];
        for _ in 0..SEGMENTS {
            mesh.vertex([0.0, height, 0.0], normal, [0.5, 0.5]);
        }
        for i in 0..=SEGMENTS {
            let [sin, cos] = around(i);
            mesh.vertex(
                [0.8 * sin, height, 0.8 * cos],
                normal,
                [0.5 * cos + 0.5, 0.5 * sin * height + 0.5],
            );
        }
        for i in 0..SEGMENTS {
            let (a, b) = (rim + i, rim + i + 1);
            let triangle = if cap == 0 {
                [a, b, center + i]
            } else {
                [b, a, center + i]
            };
            mesh.triangle(triangle, SEGMENTS + cap as u16);
        }
        mesh.map_chart(
            start..mesh.indices.len(),
            [cap as f64 * 0.5, 0.56, 0.5, 0.44],
        );
    }
    mesh
}

/// Write a complete built-in model for the normal GLB registration path.
pub fn write_primitive_glb(
    kind: &str,
    name: &str,
    output: &mut impl Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let mesh = match kind {
        "plane" => plane(),
        "cube" => cube(),
        "sphere" => sphere(),
        "cylinder" => cylinder(),
        _ => return Err("不支持的模型模板".into()),
    };
    let mut seen = HashMap::new();
    let mut min = mesh.positions[0];
    let mut max = min;
    let groups: Vec<_> = mesh
        .positions
        .iter()
        .enumerate()
        .map(|(i, position)| {
            for j in 0..3 {
                min[j] = min[j].min(position[j]);
                max[j] = max[j].max(position[j]);
            }
            *seen.entry(position.map(f32::to_bits)).or_insert(i)
        })
        .collect();

    let mut binary = Vec::new();
    let mut views = Vec::with_capacity(4);
    let mut write = |data: &mut dyn Iterator<Item = u8>, target| {
        let byte_offset = binary.len();
        binary.extend(data);
        views.push(View {
            buffer: 0,
            byte_offset,
            byte_length: binary.len() - byte_offset,
            target,
        });
        binary.resize(binary.len().next_multiple_of(4), 0);
    };
    write(
        &mut mesh
            .positions
            .iter()
            .flatten()
            .flat_map(|x| x.to_le_bytes()),
        34962,
    );
    write(
        &mut mesh.normals.iter().flatten().flat_map(|x| x.to_le_bytes()),
        34962,
    );
    write(
        &mut mesh.uv.iter().flatten().flat_map(|x| x.to_le_bytes()),
        34962,
    );
    write(
        &mut mesh.indices.iter().flat_map(|x| x.to_le_bytes()),
        34963,
    );

    let count = mesh.positions.len();
    let mut position = Accessor::new(0, "VEC3", 5126, count);
    position.min = Some(min.map(bound));
    position.max = Some(max.map(bound));
    position.extras = Some(json!({"arachneVertexGroups":groups}));
    let doc = Document {
        asset: Asset {
            version: "2.0",
            generator: "Arachne",
        },
        scene: 0,
        scenes: [json!({"nodes":[0]})],
        nodes: [Node { name, mesh: 0 }],
        meshes: [NamedMesh {
            name,
            primitives: [Primitive {
                attributes: Attributes {
                    position: 0,
                    normal: 1,
                    texcoord: 2,
                },
                indices: 3,
                material: 0,
                extras: json!({"arachneFaceGroups":mesh.face_groups}),
            }],
        }],
        materials: [Material {
            name: "表面材质",
            double_sided: kind == "plane",
            pbr_metallic_roughness: json!({"baseColorFactor":[0.22,0.24,0.27,1],"metallicFactor":0,"roughnessFactor":0.48}),
        }],
        buffer_views: views,
        accessors: [
            position,
            Accessor::new(1, "VEC3", 5126, count),
            Accessor::new(2, "VEC2", 5126, count),
            Accessor::new(3, "SCALAR", 5123, mesh.indices.len()),
        ],
        buffers: [json!({"byteLength":binary.len()})],
    };
    write_glb_stream(output, &serde_json::to_vec(&doc)?, &binary)?;
    Ok(())
}

fn bound(value: f32) -> Value {
    if value.fract() == 0.0 {
        json!(value as i32)
    } else {
        json!(f64::from(value))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Document<'a> {
    asset: Asset,
    scene: usize,
    scenes: [Value; 1],
    nodes: [Node<'a>; 1],
    meshes: [NamedMesh<'a>; 1],
    materials: [Material; 1],
    buffer_views: Vec<View>,
    accessors: [Accessor; 4],
    buffers: [Value; 1],
}

#[derive(Serialize)]
struct Asset {
    version: &'static str,
    generator: &'static str,
}

#[derive(Serialize)]
struct Node<'a> {
    name: &'a str,
    mesh: usize,
}

#[derive(Serialize)]
struct NamedMesh<'a> {
    name: &'a str,
    primitives: [Primitive; 1],
}

#[derive(Serialize)]
struct Primitive {
    attributes: Attributes,
    indices: usize,
    material: usize,
    extras: Value,
}

#[derive(Serialize)]
struct Attributes {
    #[serde(rename = "POSITION")]
    position: usize,
    #[serde(rename = "NORMAL")]
    normal: usize,
    #[serde(rename = "TEXCOORD_0")]
    texcoord: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Material {
    name: &'static str,
    double_sided: bool,
    pbr_metallic_roughness: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct View {
    buffer: usize,
    byte_offset: usize,
    byte_length: usize,
    target: u16,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Accessor {
    buffer_view: usize,
    #[serde(rename = "type")]
    kind: &'static str,
    component_type: u16,
    count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    min: Option<[Value; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max: Option<[Value; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    extras: Option<Value>,
}

impl Accessor {
    fn new(buffer_view: usize, kind: &'static str, component_type: u16, count: usize) -> Self {
        Self {
            buffer_view,
            kind,
            component_type,
            count,
            min: None,
            max: None,
            extras: None,
        }
    }
}
