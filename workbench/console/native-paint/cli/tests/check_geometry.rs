//! `part check-geometry` must report the defect it says it reports, and must
//! not invent one on a healthy asset. Every fixture here is a hand-built GLB so
//! the injected property is the only thing that differs between runs.
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicUsize, Ordering},
};

static COUNTER: AtomicUsize = AtomicUsize::new(0);

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "arachne-check-geometry-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn write(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let path = self.0.join(name);
        fs::write(&path, bytes).unwrap();
        path
    }

    /// Run the CLI and return (exit code, stdout JSON). `checking` commands print
    /// JSON even without `--json`; the flag keeps error output parseable too.
    fn run(&self, args: &[&str]) -> (i32, Value) {
        let output = Command::new(env!("CARGO_BIN_EXE_arachne"))
            .arg("part")
            .args(args)
            .arg("--json")
            .env("ARACHNE_DATA_DIR", self.0.join("data"))
            .current_dir(&self.0)
            .output()
            .unwrap();
        let code = output.status.code().unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        let value = serde_json::from_str(stdout.trim()).unwrap_or_else(|_| {
            panic!(
                "expected JSON on stdout, got {stdout:?} / {:?}",
                String::from_utf8_lossy(&output.stderr)
            )
        });
        (code, value)
    }

    fn check(&self, path: &Path, extra: &[&str]) -> (i32, Value) {
        let text = path.to_str().unwrap();
        let mut args = vec!["check-geometry", "--glb", text];
        args.extend_from_slice(extra);
        self.run(&args)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn pad(bytes: &mut Vec<u8>, filler: u8) {
    while bytes.len() % 4 != 0 {
        bytes.push(filler);
    }
}

/// Minimal GLB 2.0: one node, one mesh, one primitive, optional UVs.
fn glb(positions: &[[f32; 3]], faces: &[[u32; 3]], uv: Option<&[[f32; 2]]>) -> Vec<u8> {
    let indices: Vec<u32> = faces.iter().flatten().copied().collect();
    glb_indices(positions, &indices, uv)
}

fn glb_indices(positions: &[[f32; 3]], indices: &[u32], uv: Option<&[[f32; 2]]>) -> Vec<u8> {
    let mut binary = Vec::new();
    for point in positions {
        for value in point {
            binary.extend_from_slice(&value.to_le_bytes());
        }
    }
    let position_length = binary.len();
    for index in indices {
        binary.extend_from_slice(&index.to_le_bytes());
    }
    let index_length = binary.len() - position_length;
    let uv_offset = binary.len();
    if let Some(uv) = uv {
        for point in uv {
            for value in point {
                binary.extend_from_slice(&value.to_le_bytes());
            }
        }
    }
    let uv_length = binary.len() - uv_offset;
    pad(&mut binary, 0);

    let mut views = vec![
        json!({"buffer":0,"byteOffset":0,"byteLength":position_length}),
        json!({"buffer":0,"byteOffset":position_length,"byteLength":index_length}),
    ];
    let mut accessors = vec![
        json!({"bufferView":0,"componentType":5126,"count":positions.len(),"type":"VEC3"}),
        json!({"bufferView":1,"componentType":5125,"count":indices.len(),"type":"SCALAR"}),
    ];
    let mut attributes = json!({"POSITION":0});
    if uv.is_some() {
        views.push(json!({"buffer":0,"byteOffset":uv_offset,"byteLength":uv_length}));
        accessors.push(json!({"bufferView":2,"componentType":5126,"count":positions.len(),"type":"VEC2"}));
        attributes["TEXCOORD_0"] = json!(2);
    }

    let mut metadata = serde_json::to_vec(&json!({
        "asset":{"version":"2.0"},
        "scene":0,
        "scenes":[{"nodes":[0]}],
        "nodes":[{"mesh":0}],
        "meshes":[{"primitives":[{"attributes":attributes,"indices":1,"material":0}]}],
        "materials":[{"name":"Housing"}],
        "buffers":[{"byteLength":binary.len()}],
        "bufferViews":views,
        "accessors":accessors,
    }))
    .unwrap();
    pad(&mut metadata, b' ');

    let length = 12 + 8 + metadata.len() + 8 + binary.len();
    let mut out = Vec::with_capacity(length);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2_u32.to_le_bytes());
    out.extend_from_slice(&(length as u32).to_le_bytes());
    out.extend_from_slice(&(metadata.len() as u32).to_le_bytes());
    out.extend_from_slice(b"JSON");
    out.extend_from_slice(&metadata);
    out.extend_from_slice(&(binary.len() as u32).to_le_bytes());
    out.extend_from_slice(b"BIN\0");
    out.extend_from_slice(&binary);
    out
}

const CUBE_POINTS: [[f32; 3]; 8] = [
    [0., 0., 0.],
    [1., 0., 0.],
    [1., 1., 0.],
    [0., 1., 0.],
    [0., 0., 1.],
    [1., 0., 1.],
    [1., 1., 1.],
    [0., 1., 1.],
];

const CUBE_FACES: [[u32; 3]; 12] = [
    [0, 3, 2],
    [0, 2, 1],
    [4, 5, 6],
    [4, 6, 7],
    [0, 1, 5],
    [0, 5, 4],
    [3, 7, 6],
    [3, 6, 2],
    [0, 4, 7],
    [0, 7, 3],
    [1, 2, 6],
    [1, 6, 5],
];

/// Same cube, but every face owns four vertices, exactly how an exporter splits
/// hard edges and UV seams.
fn split_cube() -> (Vec<[f32; 3]>, Vec<[u32; 3]>) {
    let mut points = Vec::new();
    let mut faces = Vec::new();
    for face in CUBE_FACES.chunks(2) {
        let quad = [face[0][0], face[0][1], face[0][2], face[1][2]];
        let base = points.len() as u32;
        for index in quad {
            points.push(CUBE_POINTS[index as usize]);
        }
        faces.push([base, base + 1, base + 2]);
        faces.push([base, base + 2, base + 3]);
    }
    (points, faces)
}

#[test]
fn welded_cube_passes_and_collapses_split_vertices() {
    let fixture = Fixture::new();
    let (points, faces) = split_cube();
    let path = fixture.write("cube.glb", &glb(&points, &faces, None));
    let (code, report) = fixture.check(&path, &["--closed"]);
    assert_eq!(code, 0, "{report}");
    assert_eq!(report["passed"], true);
    assert_eq!(report["summary"]["splitVertices"], 16);
    assert_eq!(report["summary"]["vertices"], 8);
    assert_eq!(report["metrics"]["openBoundaryEdges"], 0);
    assert_eq!(report["metrics"]["nonManifoldEdges"], 0);
    assert_eq!(report["metrics"]["windingConflictEdges"], 0);
    // No UVs in this fixture: all 12 triangles are missing, none were checked,
    // and completeness is still true because nothing with UVs was left out.
    assert_eq!(report["metrics"]["uvMissingPrimitives"], 1);
    assert_eq!(report["metrics"]["uvMissingTriangles"], 12);
    assert_eq!(report["metrics"]["uvCheckedTriangles"], 0);
    assert_eq!(report["metrics"]["uvSkippedTriangles"], 0);
    assert_eq!(report["metrics"]["uvCheckComplete"], true);
}

#[test]
fn open_plate_warns_by_default_and_fails_when_declared_closed() {
    let fixture = Fixture::new();
    let points = [[0_f32, 0., 0.], [1., 0., 0.], [1., 1., 0.], [0., 1., 0.]];
    let faces = [[0_u32, 1, 2], [0, 2, 3]];
    let uv = [[0_f32, 0.], [0.5, 0.], [0.5, 0.5], [0., 0.5]];
    let path = fixture.write("plate.glb", &glb(&points, &faces, Some(&uv)));

    let (code, report) = fixture.check(&path, &[]);
    assert_eq!(code, 0, "{report}");
    assert_eq!(report["passed"], true);
    assert_eq!(report["metrics"]["openBoundaryEdges"], 4);
    assert_eq!(report["metrics"]["boundaryComponents"], 1);
    assert!(report["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["error"] == "open_boundary"));

    let (code, report) = fixture.check(&path, &["--closed"]);
    assert_eq!(code, 6, "{report}");
    assert_eq!(report["passed"], false);
    assert!(report["issues"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["error"] == "open_boundary"));
}

#[test]
fn fin_reports_a_non_manifold_edge() {
    let fixture = Fixture::new();
    let mut points = CUBE_POINTS.to_vec();
    points.push([0.5, 0.5, 2.]);
    let mut faces = CUBE_FACES.to_vec();
    // The cube's face `[0,3,2]` owns edge 0–2; a third face on it is a fin.
    faces.push([0, 2, 8]);
    let path = fixture.write("fin.glb", &glb(&points, &faces, None));
    let (code, report) = fixture.check(&path, &["--closed"]);
    assert_eq!(code, 6, "{report}");
    assert_eq!(report["metrics"]["nonManifoldEdges"], 1);
    assert!(report["issues"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["error"] == "non_manifold_edges"));
}

#[test]
fn flipped_face_reports_winding_conflicts() {
    let fixture = Fixture::new();
    let mut faces = CUBE_FACES.to_vec();
    faces[0] = [faces[0][0], faces[0][2], faces[0][1]];
    let path = fixture.write("flipped.glb", &glb(&CUBE_POINTS, &faces, None));
    let (code, report) = fixture.check(&path, &["--closed"]);
    assert_eq!(code, 6, "{report}");
    assert_eq!(report["metrics"]["windingConflictEdges"], 3);
}

#[test]
fn duplicate_face_is_counted_once_and_blocks() {
    let fixture = Fixture::new();
    let mut faces = CUBE_FACES.to_vec();
    faces.push(CUBE_FACES[0]);
    let path = fixture.write("duplicate.glb", &glb(&CUBE_POINTS, &faces, None));
    let (code, report) = fixture.check(&path, &["--closed"]);
    assert_eq!(code, 6, "{report}");
    assert_eq!(report["metrics"]["duplicateFaces"], 1);
    assert!(report["issues"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["error"] == "duplicate_faces"));
}

#[test]
fn collinear_triangle_is_degenerate() {
    let fixture = Fixture::new();
    let mut points = CUBE_POINTS.to_vec();
    points.extend([[2., 0., 0.], [2.5, 0., 0.], [3., 0., 0.]]);
    let mut faces = CUBE_FACES.to_vec();
    faces.push([8, 9, 10]);
    let path = fixture.write("degenerate.glb", &glb(&points, &faces, None));
    let (code, report) = fixture.check(&path, &["--closed"]);
    assert_eq!(code, 6, "{report}");
    assert_eq!(report["metrics"]["degenerateTriangles"], 1);
}

#[test]
fn stacked_uv_islands_are_reported_per_slot() {
    let fixture = Fixture::new();
    // Two quads in one plane, both mapped to the same unit square.
    let points = [
        [0_f32, 0., 0.],
        [1., 0., 0.],
        [1., 1., 0.],
        [0., 1., 0.],
        [0., 0., 1.],
        [1., 0., 1.],
        [1., 1., 1.],
        [0., 1., 1.],
    ];
    let faces = [[0_u32, 1, 2], [0, 2, 3], [4, 5, 6], [4, 6, 7]];
    let uv = [
        [0_f32, 0.],
        [1., 0.],
        [1., 1.],
        [0., 1.],
        [0., 0.],
        [1., 0.],
        [1., 1.],
        [0., 1.],
    ];
    let path = fixture.write("stacked.glb", &glb(&points, &faces, Some(&uv)));
    let (code, report) = fixture.check(&path, &["--uv-grid", "128"]);
    assert_eq!(code, 0, "{report}");
    assert_eq!(report["passed"], true);
    let ratio = report["metrics"]["uvOverlapRatio"].as_f64().unwrap();
    assert!(ratio > 0.9, "expected the two quads to overlap, got {ratio}");
    assert!(report["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["error"] == "uv_overlap"));
    assert_eq!(report["slots"][0]["slot"], "Housing");
}

#[test]
fn separate_islands_do_not_overlap() {
    let fixture = Fixture::new();
    let points = [
        [0_f32, 0., 0.],
        [1., 0., 0.],
        [1., 1., 0.],
        [0., 1., 0.],
        [0., 0., 1.],
        [1., 0., 1.],
        [1., 1., 1.],
        [0., 1., 1.],
    ];
    let faces = [[0_u32, 1, 2], [0, 2, 3], [4, 5, 6], [4, 6, 7]];
    let uv = [
        [0_f32, 0.],
        [0.4, 0.],
        [0.4, 0.4],
        [0., 0.4],
        [0.6, 0.],
        [1., 0.],
        [1., 0.4],
        [0.6, 0.4],
    ];
    let path = fixture.write("islands.glb", &glb(&points, &faces, Some(&uv)));
    let (code, report) = fixture.check(&path, &["--uv-grid", "128"]);
    assert_eq!(code, 0, "{report}");
    assert_eq!(report["metrics"]["uvOverlapTexels"], 0);
    assert_eq!(report["metrics"]["uvCheckComplete"], true);
}

/// One primitive inside a shared mesh: positions, indices, optional UVs, and the
/// material index it binds to.
struct Part<'a> {
    positions: &'a [[f32; 3]],
    faces: &'a [[u32; 3]],
    uv: Option<&'a [[f32; 2]]>,
    material: u32,
}

/// GLB with one mesh holding several primitives, so material identity and
/// per-primitive numbering can be exercised the way a real export uses them.
fn glb_scene(parts: &[Part], materials: &[&str]) -> Vec<u8> {
    let mut binary = Vec::new();
    let mut views = Vec::new();
    let mut accessors = Vec::new();
    let mut primitives = Vec::new();
    for part in parts {
        let position_offset = binary.len();
        for point in part.positions {
            for value in point {
                binary.extend_from_slice(&value.to_le_bytes());
            }
        }
        let position_length = binary.len() - position_offset;
        let index_offset = binary.len();
        for face in part.faces {
            for index in face {
                binary.extend_from_slice(&index.to_le_bytes());
            }
        }
        let index_length = binary.len() - index_offset;

        views.push(json!({"buffer":0,"byteOffset":position_offset,"byteLength":position_length}));
        let position_view = views.len() - 1;
        accessors
            .push(json!({"bufferView":position_view,"componentType":5126,"count":part.positions.len(),"type":"VEC3"}));
        let position_accessor = accessors.len() - 1;

        views.push(json!({"buffer":0,"byteOffset":index_offset,"byteLength":index_length}));
        let index_view = views.len() - 1;
        accessors.push(json!({"bufferView":index_view,"componentType":5125,
            "count":part.faces.len() * 3,"type":"SCALAR"}));
        let index_accessor = accessors.len() - 1;

        let mut attributes = json!({"POSITION":position_accessor});
        if let Some(uv) = part.uv {
            let uv_offset = binary.len();
            for point in uv {
                for value in point {
                    binary.extend_from_slice(&value.to_le_bytes());
                }
            }
            views.push(json!({"buffer":0,"byteOffset":uv_offset,"byteLength":binary.len() - uv_offset}));
            let uv_view = views.len() - 1;
            accessors.push(json!({"bufferView":uv_view,"componentType":5126,
                "count":uv.len(),"type":"VEC2"}));
            attributes["TEXCOORD_0"] = json!(accessors.len() - 1);
        }
        primitives.push(json!({"attributes":attributes,"indices":index_accessor,"material":part.material}));
    }
    pad(&mut binary, 0);

    let materials = materials.iter().map(|name| json!({"name":name})).collect::<Vec<_>>();
    let mut metadata = serde_json::to_vec(&json!({
        "asset":{"version":"2.0"},
        "scene":0,
        "scenes":[{"nodes":[0]}],
        "nodes":[{"mesh":0}],
        "meshes":[{"primitives":primitives}],
        "materials":materials,
        "buffers":[{"byteLength":binary.len()}],
        "bufferViews":views,
        "accessors":accessors,
    }))
    .unwrap();
    pad(&mut metadata, b' ');

    let length = 12 + 8 + metadata.len() + 8 + binary.len();
    let mut out = Vec::with_capacity(length);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2_u32.to_le_bytes());
    out.extend_from_slice(&(length as u32).to_le_bytes());
    out.extend_from_slice(&(metadata.len() as u32).to_le_bytes());
    out.extend_from_slice(b"JSON");
    out.extend_from_slice(&metadata);
    out.extend_from_slice(&(binary.len() as u32).to_le_bytes());
    out.extend_from_slice(b"BIN\0");
    out.extend_from_slice(&binary);
    out
}

#[test]
fn two_materials_with_one_name_keep_separate_atlases() {
    let fixture = Fixture::new();
    let points = [[0_f32, 0., 0.], [1., 0., 0.], [1., 1., 0.], [0., 1., 0.]];
    let faces = [[0_u32, 1, 2], [0, 2, 3]];
    let uv = [[0_f32, 0.], [1., 0.], [1., 1.], [0., 1.]];
    // glTF names are not unique: both slots are called "Wood" but they are two
    // different materials, each with its own 0-1 atlas.
    let parts = [
        Part {
            positions: &points,
            faces: &faces,
            uv: Some(&uv),
            material: 0,
        },
        Part {
            positions: &points,
            faces: &faces,
            uv: Some(&uv),
            material: 1,
        },
    ];
    let path = fixture.write("duplicate-names.glb", &glb_scene(&parts, &["Wood", "Wood"]));
    let (code, report) = fixture.check(&path, &["--uv-grid", "128"]);
    assert_eq!(code, 0, "{report}");
    let slots = report["slots"].as_array().unwrap();
    assert_eq!(slots.len(), 2, "two material identities must stay two slots");
    for slot in slots {
        assert_eq!(slot["slot"], "Wood");
        assert_eq!(slot["triangles"], 2);
        assert_eq!(slot["uvCoveredTexels"], 128 * 128);
        assert_eq!(slot["uvOverlapTexels"], 0, "each slot owns its own atlas");
    }
    // Each primitive numbers its vertices from zero; the audit must not merge
    // the two boundary rings into one component.
    assert_eq!(report["metrics"]["boundaryComponents"], 2);
    assert_eq!(report["metrics"]["uvCheckedTriangles"], 4);
    assert_eq!(report["metrics"]["uvSkippedTriangles"], 0);
    assert_eq!(report["metrics"]["uvMissingTriangles"], 0);
    assert_eq!(report["metrics"]["uvCheckComplete"], true);
    let checked = report["metrics"]["uvCheckedTriangles"].as_u64().unwrap();
    let skipped = report["metrics"]["uvSkippedTriangles"].as_u64().unwrap();
    let missing = report["metrics"]["uvMissingTriangles"].as_u64().unwrap();
    assert_eq!(
        checked + skipped + missing,
        report["summary"]["triangles"].as_u64().unwrap()
    );
}

#[test]
fn closed_only_judges_edge_incidence_not_vertex_fans() {
    // Two closed tetrahedra sharing exactly one welded vertex. Every edge has
    // two faces, so `--closed` passes; the vertex neighbourhood is two cones
    // touching at a point, which this command deliberately does not test.
    let fixture = Fixture::new();
    let points = [
        [0_f32, 0., 0.],
        [1., 0., 0.],
        [0., 1., 0.],
        [0., 0., 1.],
        [0., -1., 0.],
        [-1., 0., 0.],
        [0., 0., -1.],
    ];
    let faces = [
        [0_u32, 2, 1],
        [0, 1, 3],
        [0, 3, 2],
        [1, 2, 3],
        [0, 5, 4],
        [0, 4, 6],
        [0, 6, 5],
        [4, 5, 6],
    ];
    let path = fixture.write("bowtie.glb", &glb(&points, &faces, None));
    let (code, report) = fixture.check(&path, &["--closed"]);
    assert_eq!(code, 0, "{report}");
    assert_eq!(report["passed"], true);
    assert_eq!(report["metrics"]["openBoundaryEdges"], 0);
    assert_eq!(report["metrics"]["nonManifoldEdges"], 0);
    assert_eq!(report["summary"]["vertices"], 7, "the shared vertex must weld");
}

#[test]
fn unusable_input_is_an_error_not_a_pass() {
    let fixture = Fixture::new();
    let path = fixture.write("broken.glb", b"not a glb at all");
    let output = Command::new(env!("CARGO_BIN_EXE_arachne"))
        .args(["part", "check-geometry", "--glb", path.to_str().unwrap(), "--json"])
        .env("ARACHNE_DATA_DIR", fixture.0.join("data"))
        .current_dir(&fixture.0)
        .output()
        .unwrap();
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(!stderr.trim().is_empty(), "an unusable file must explain itself");
}
