//! Reopen the actual ZIP and verify geometry, linked materials and protected scene nodes.
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    process::{Command, Output},
};
use uuid::Uuid;

struct Fixture(PathBuf);
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
impl Fixture {
    fn cli(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_arachne"))
            .args(args)
            .arg("--json")
            .env("ARACHNE_DATA_DIR", self.0.join("data"))
            .current_dir(&self.0)
            .output()
            .unwrap()
    }
    fn ok(&self, args: &[&str]) -> Value {
        let o = self.cli(args);
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        serde_json::from_slice(&o.stdout).unwrap()
    }
}
#[test]
fn material_check_reports_shared_mesh_users_without_rewriting_input() {
    let f = Fixture(std::env::temp_dir().join(format!("arachne-slots-{}", Uuid::new_v4())));
    fs::create_dir(&f.0).unwrap();
    let parts = serde_json::from_value::<Vec<arachne_paint::part_scene::Part>>(json!([
        {"name":"Cable","shape":"cube","rotation":[90,0,90]},
        {"name":"Cap","shape":"sphere","material":{"name":"Dark","color":"#223344","metallic":0.7,"roughness":0.25}}
    ])).unwrap();
    let mut output = Vec::new();
    arachne_paint::part_scene::write_sized(&parts, &mut output, true).unwrap();
    let path = f.0.join("room.glb");
    fs::write(&path, &output).unwrap();
    let check = ["part", "check-materials", "--glb", "room.glb"];
    let clean = f.ok(&check);
    assert_eq!(clean["valid"], true);
    assert_eq!(clean["unusedSlots"], json!([]));
    let end = 20 + u32::from_le_bytes(output[12..16].try_into().unwrap()) as usize;
    let mut doc: Value = serde_json::from_slice(&output[20..end]).unwrap();
    // Rz(90) Ry(0) Rx(90) maps local X, Y, Z onto world Y, Z, X.
    for value in doc["nodes"][0]["rotation"].as_array().unwrap() {
        assert!((value.as_f64().unwrap() - 0.5).abs() < 1e-12);
    }
    doc["nodes"][1]["mesh"] = json!(0);
    doc["meshes"][1]["primitives"][0]
        .as_object_mut()
        .unwrap()
        .remove("material");
    let write = |doc: &Value| {
        let mut json = serde_json::to_vec(doc).unwrap();
        while json.len() % 4 != 0 {
            json.push(b' ');
        }
        let mut updated = output[..20].to_vec();
        updated[12..16].copy_from_slice(&(json.len() as u32).to_le_bytes());
        updated.extend(json);
        updated.extend(&output[end..]);
        let length = updated.len() as u32;
        updated[8..12].copy_from_slice(&length.to_le_bytes());
        fs::write(&path, &updated).unwrap();
        updated
    };
    write(&doc);
    let unused = f.ok(&check);
    assert_eq!(unused["unusedSlots"], json!([{"slot":1,"name":"Dark"}]));
    assert_eq!(unused["defaultMaterialPrimitives"], 1);
    doc["meshes"][0]["primitives"][0]["material"] = json!(2);
    let invalid = write(&doc);
    let result = f.cli(&check);
    assert!(!result.status.success());
    let error: Value = serde_json::from_slice(&result.stderr).unwrap();
    assert_eq!(error["code"], "invalid_material_binding");
    let issue = &error["details"]["issues"][0];
    assert_eq!(
        issue["nodes"],
        json!([{"node":0,"name":"Cable"},{"node":1,"name":"Cap"}])
    );
    assert_eq!(issue["invalidBindings"], json!([{"primitive":0,"slot":2}]));
    assert_eq!(fs::read(path).unwrap(), invalid);
}

#[test]
fn standalone_save_checks_archive_without_sibling_tools() {
    let f = Fixture(std::env::temp_dir().join(format!("arachne 离线保存 {}", Uuid::new_v4())));
    fs::create_dir(&f.0).unwrap();
    f.ok(&[
        "project",
        "create",
        "--file",
        "parts.json",
        "--name",
        "外壳",
    ]);
    f.ok(&[
        "part",
        "add",
        "--file",
        "parts.json",
        "--name",
        "面板",
        "--shape",
        "cube",
    ]);
    let standalone = f.0.join(format!("arachne{}", std::env::consts::EXE_SUFFIX));
    fs::copy(env!("CARGO_BIN_EXE_arachne"), &standalone).unwrap();
    let save = || {
        Command::new(&standalone)
            .args([
                "--json",
                "project",
                "save",
                "--file",
                "parts.json",
                "--output",
                "外壳.arcd",
            ])
            .env("ARACHNE_NODE", f.0.join("missing-node"))
            .current_dir(&f.0)
            .output()
            .unwrap()
    };
    let first = save();
    assert!(
        first.status.success(),
        "{}",
        String::from_utf8_lossy(&first.stderr)
    );
    let archive = f.0.join("外壳.arcd");
    let bytes = fs::read(&archive).unwrap();
    assert!(bytes.starts_with(b"PK\x03\x04"));
    assert_eq!(save().status.code(), Some(4));
    assert_eq!(fs::read(archive).unwrap(), bytes);
    let inspect = || {
        Command::new(&standalone)
            .args(["--json", "part", "list", "--archive", "外壳.arcd"])
            .env("ARACHNE_NODE", f.0.join("missing-node"))
            .current_dir(&f.0)
            .output()
            .unwrap()
    };
    let listed = inspect();
    assert!(
        listed.status.success(),
        "{}",
        String::from_utf8_lossy(&listed.stderr)
    );
    let list: Value = serde_json::from_slice(&listed.stdout).unwrap();
    assert_eq!(list["parts"][0]["name"], "面板");
    assert_eq!(list["archive"], "外壳.arcd");
    assert!(list.get("project").is_none() && list.get("revision").is_none());
    fs::write(f.0.join("外壳.arcd"), &bytes[..bytes.len() - 1]).unwrap();
    assert!(!inspect().status.success());
    assert!(!fs::read_dir(&f.0).unwrap().flatten().any(|entry| {
        entry
            .file_name()
            .to_string_lossy()
            .starts_with(".arachne-pack-")
    }));
}

#[test]
#[ignore = "workbench integration: build the sibling arachne-paint-tools and install console runtime dependencies first"]
fn project_parts_round_trip_and_legacy_extents() {
    let f = Fixture(std::env::temp_dir().join(format!("arachne 部件返工 {}", Uuid::new_v4())));
    fs::create_dir(&f.0).unwrap();
    f.ok(&[
        "project",
        "create",
        "--file",
        "parts.json",
        "--name",
        "Housing",
    ]);
    fs::write(
        f.0.join("batch.json"),
        serde_json::to_vec(&json!([
            {"name":"Panel","shape":"cube","rotation":[0,0,90],"size":[0.2,0.1,0.35]},
            {"name":"Left","shape":"cylinder","size":[0.08,0.035,0.12]},
            {"name":"Right","shape":"cube"},
            {"name":"Sheet","shape":"plane"}
        ]))
        .unwrap(),
    )
    .unwrap();
    f.ok(&[
        "part",
        "add",
        "--file",
        "parts.json",
        "--from",
        "batch.json",
    ]);
    f.ok(&[
        "project",
        "save",
        "--file",
        "parts.json",
        "--output",
        "start.zip",
    ]);
    let missing_node = Command::new(env!("CARGO_BIN_EXE_arachne"))
        .args(["project", "open", "start.zip", "--json"])
        .env("ARACHNE_NODE", f.0.join("missing-node"))
        .env("ARACHNE_DATA_DIR", f.0.join("data"))
        .current_dir(&f.0)
        .output()
        .unwrap();
    assert_eq!(missing_node.status.code(), Some(1));
    assert_eq!(
        serde_json::from_slice::<Value>(&missing_node.stderr).unwrap()["code"],
        "worker_start"
    );
    let opened = f.ok(&["project", "open", "start.zip"]);
    fs::write(f.0.join("damaged.zip"), b"PK").unwrap();
    let failed = f.cli(&["project", "open", "damaged.zip"]);
    assert_eq!(failed.status.code(), Some(1));
    let error: Value = serde_json::from_slice(&failed.stderr).unwrap();
    assert_eq!(error["code"], "worker_failed");
    let message = error["message"].as_str().unwrap();
    assert!(
        message.contains("ZIP") && !message.contains(".mjs"),
        "{message}"
    );
    let id = opened["project"].as_str().unwrap();
    let preview = |channel, output| {
        [
            "material",
            "preview",
            "--project",
            id,
            "--slot",
            "Default",
            "--size",
            "256",
            "--channel",
            channel,
            "--output",
            output,
        ]
    };
    let batch = preview("all", "通道");
    // Both first use and reuse must work with the native helper alone.
    let native_preview = |args: &[&str]| -> Value {
        let result = Command::new(env!("CARGO_BIN_EXE_arachne"))
            .args(args)
            .arg("--json")
            .env("ARACHNE_NODE", f.0.join("missing-node"))
            .env("ARACHNE_DATA_DIR", f.0.join("data"))
            .current_dir(&f.0)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        serde_json::from_slice(&result.stdout).unwrap()
    };
    let snapshot = f.0.join("data/projects").join(id).join("project.json");
    let saved = fs::read(&snapshot).unwrap();
    let mut project: Value = serde_json::from_slice(&saved).unwrap();
    let cache = PathBuf::from(project["source"]["cacheRun"].as_str().unwrap());
    let manifest = cache.parent().unwrap().join("report.json");
    assert!(!manifest.exists());
    project["source"]["uvSha256"] = json!("0".repeat(64));
    fs::write(&snapshot, serde_json::to_vec(&project).unwrap()).unwrap();
    let invalid = f.cli(&batch);
    assert!(!invalid.status.success());
    assert!(String::from_utf8_lossy(&invalid.stderr).contains("UV"));
    assert!(!manifest.exists() && !f.0.join("通道").exists());
    fs::write(&snapshot, &saved).unwrap();
    let maps = native_preview(&batch);
    assert_eq!(fs::read(&snapshot).unwrap(), saved);
    // UV-only previews should not create a full-resolution surface on disk.
    assert!(!manifest.exists());
    // Rebuild the same model through the complete registration path and check
    // the reference against every directly sampled PNG below.
    let doc: Value = serde_json::from_slice(&saved).unwrap();
    let source = &doc["source"];
    let model = source["reviewSource"].as_str().unwrap();
    let config = f.0.join("surface.json");
    fs::create_dir_all(manifest.parent().unwrap()).unwrap();
    fs::write(
        &config,
        serde_json::to_vec(&json!({
            "source":source,"model":model,"modelSha256":source["files"][model],
            "out":manifest.parent().unwrap(),
        }))
        .unwrap(),
    )
    .unwrap();
    arachne_paint::rebuild_glb_surface(&config).unwrap();
    // A truncated manifest must never give permission to read an unchecked file.
    let original = fs::read(&manifest).unwrap();
    let mut incomplete: Value = serde_json::from_slice(&original).unwrap();
    incomplete["files"]
        .as_object_mut()
        .unwrap()
        .remove("cache/mapping/surface.npz")
        .unwrap();
    fs::write(&manifest, serde_json::to_vec(&incomplete).unwrap()).unwrap();
    let invalid = f.cli(&preview("all", "不完整"));
    assert!(!invalid.status.success());
    assert!(String::from_utf8_lossy(&invalid.stderr).contains("清单不完整"));
    assert!(!f.0.join("不完整").exists());
    fs::write(&manifest, original).unwrap();
    assert_eq!(maps["size"], json!([256, 256]));
    assert_eq!(maps["revision"], opened["revision"]);
    assert_eq!(maps["files"].as_object().unwrap().len(), 8);
    for name in [
        "color",
        "roughness",
        "metallic",
        "normal",
        "height",
        "emission",
        "alpha",
        "ao",
    ] {
        let file = f.0.join(maps["files"][name].as_str().unwrap());
        assert_eq!(file, f.0.join("通道").join(format!("{name}.png")));
        assert!(fs::read(file).unwrap().starts_with(b"\x89PNG\r\n\x1a\n"));
    }
    assert_eq!(f.cli(&batch).status.code(), Some(4));
    let single = f.ok(&preview("roughness", "roughness.png"));
    assert!(single.get("files").is_none());
    assert_eq!(
        fs::read(f.0.join("roughness.png")).unwrap(),
        fs::read(f.0.join("通道/roughness.png")).unwrap()
    );
    native_preview(&preview("all", "缓存"));
    let group = native_preview(&[
        "material",
        "preview",
        "--project",
        id,
        "--all-slots",
        "--size",
        "256",
        "--channel",
        "all",
        "--output",
        "批量",
    ]);
    let manifest: Value =
        serde_json::from_slice(&fs::read(f.0.join("批量/previews.json")).unwrap()).unwrap();
    assert_eq!(group["slots"], manifest["slots"]);
    assert_eq!(manifest["revision"], maps["revision"]);
    assert_eq!(manifest["slots"][0]["slot"], "Default");
    assert_eq!(
        manifest["slots"][0]["files"]["color"],
        json!(PathBuf::from("001").join("color.png"))
    );
    let late_error = f.cli(&[
        "material",
        "preview",
        "--project",
        id,
        "--slot",
        "Default",
        "--slot",
        "missing",
        "--output",
        "回滚",
    ]);
    assert!(!late_error.status.success());
    assert!(!f.0.join("回滚").exists());
    for (channel, _) in arachne_paint::baked_material_files() {
        let name = format!("{channel}.png");
        let relative = manifest["slots"][0]["files"][channel].as_str().unwrap();
        assert_eq!(
            fs::read(f.0.join("批量").join(relative)).unwrap(),
            fs::read(f.0.join("通道").join(&name)).unwrap()
        );
        assert_eq!(
            fs::read(f.0.join("缓存").join(&name)).unwrap(),
            fs::read(f.0.join("通道").join(&name)).unwrap(),
            "{channel}"
        );
    }
    let list = |id: &str| f.ok(&["part", "list", "--project", id]);
    let original = list(id);
    let without_worker = Command::new(env!("CARGO_BIN_EXE_arachne"))
        .args(["part", "list", "--project", id, "--json"])
        .env("ARACHNE_NODE", f.0.join("missing-node"))
        .env("ARACHNE_DATA_DIR", f.0.join("data"))
        .current_dir(&f.0)
        .output()
        .unwrap();
    assert!(without_worker.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&without_worker.stdout).unwrap(),
        original
    );
    for (axis, expected) in [0.08, 0.035, 0.12].into_iter().enumerate() {
        let actual = original["parts"][1]["localDimensions"][axis]
            .as_f64()
            .unwrap();
        // A glTF scale multiplied by its accessor span incurs a double rounding.
        assert!((actual - expected).abs() <= 2. * f64::EPSILON * expected);
    }
    assert_eq!(original["parts"][3]["localDimensions"][1], 0.);
    assert!(!f
        .cli(&[
            "part",
            "transform",
            "--project",
            id,
            "--name",
            "Left",
            "--name",
            "missing",
            "--translate",
            "1,0,0"
        ])
        .status
        .success());
    assert_eq!(list(id), original);
    let bundle = f.ok(&["part", "list", "--archive", "start.zip"]);
    assert_eq!(bundle["parts"], original["parts"]);
    let archive_move = [
        "part",
        "transform",
        "--archive",
        "start.zip",
        "--output",
        "moved.zip",
        "--name",
        "Left",
        "--name",
        "Right",
        "--relative-to",
        "Panel",
        "--translate",
        "0.002,0,0",
    ];
    let input_bytes = fs::read(f.0.join("start.zip")).unwrap();
    let r = f.ok(&archive_move);
    assert_eq!(fs::read(f.0.join("start.zip")).unwrap(), input_bytes);
    let verified = &r["verification"];
    assert_eq!(verified["reopened"], true);
    assert_eq!(verified["otherSceneDataUnchanged"], true);
    assert_eq!(verified["paintUnchanged"], true);
    let changes = verified["positions"].as_array().unwrap();
    assert_eq!(changes.len(), 2);
    assert!(changes
        .iter()
        .all(|p| (p["worldDelta"][1].as_f64().unwrap() - 0.002).abs() < 1e-12));
    let original_bytes = fs::read(f.0.join("moved.zip")).unwrap();
    let exists = f.cli(&archive_move);
    assert_eq!(exists.status.code(), Some(4));
    assert_eq!(
        serde_json::from_slice::<Value>(&exists.stderr).unwrap()["code"],
        "already_exists"
    );
    assert_eq!(fs::read(f.0.join("moved.zip")).unwrap(), original_bytes);
    assert_eq!(
        f.ok(&["part", "list", "--archive", "start.zip"])["parts"],
        original["parts"]
    );
    let fork = f.ok(&[
        "part",
        "material",
        "--archive",
        "start.zip",
        "--output",
        "fork.zip",
        "--name",
        "Left",
        "--name",
        "Right",
        "--make-unique",
        "--metallic",
        "1",
    ]);
    let check = &fork["verification"];
    assert_eq!(check["bindings"][0]["slot"], check["bindings"][1]["slot"]);
    assert_eq!(
        check["bindings"][0]["values"]["metallicFactor"].as_f64(),
        Some(1.)
    );
    assert_eq!(check["originalPaintAndMasksUnchanged"], true);
    assert!(check["unchangedUsersOfSourceSlots"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["object"] == "Panel"));
    let moved = f.ok(&[
        "part",
        "transform",
        "--project",
        id,
        "--name",
        "Left",
        "--name",
        "Right",
        "--relative-to",
        "Panel",
        "--translate",
        "0.002,0,0",
    ]);
    assert_eq!(moved["revision"], 1);
    assert!((moved["worldDelta"][1].as_f64().unwrap() - 0.002).abs() < 1e-12);
    f.ok(&[
        "part",
        "material",
        "--project",
        id,
        "--name",
        "Left",
        "--name",
        "Right",
        "--make-unique",
        "--metallic",
        "0.7",
    ]);
    let edited = list(id);
    assert_eq!(
        edited["parts"][0]["materials"],
        original["parts"][0]["materials"]
    );
    assert_eq!(
        edited["parts"][1]["materials"],
        edited["parts"][2]["materials"]
    );
    assert_ne!(
        edited["parts"][1]["materials"],
        original["parts"][1]["materials"]
    );
    f.ok(&["project", "save", "--project", id, "--output", "edited.zip"]);
    let reopened = f.ok(&["project", "open", "edited.zip"]);
    assert_eq!(
        list(reopened["project"].as_str().unwrap())["parts"],
        edited["parts"]
    );
    verify_paint_commands(&f, reopened["project"].as_str().unwrap());
    let src = f.0.join("parts.json");
    let mut legacy: Value = serde_json::from_slice(&fs::read(src).unwrap()).unwrap();
    legacy["format"] = json!("arachne-part-scene-v1");
    fs::write(f.0.join("old.json"), serde_json::to_vec(&legacy).unwrap()).unwrap();
    f.ok(&[
        "project", "save", "--file", "old.json", "--output", "old.zip",
    ]);
    let old = f.ok(&["project", "open", "old.zip"]);
    let old = list(old["project"].as_str().unwrap());
    let x = old["parts"][1]["localDimensions"][0].as_f64().unwrap();
    assert!((x - 0.064).abs() < 1e-8);
    assert!(f.0.join("start.zip").is_file());
}

fn verify_paint_commands(f: &Fixture, id: &str) {
    let draft =
        f.0.join("data/projects")
            .join(id)
            .join("project-draft.json");
    let layer = |id: &Value| -> Value {
        let document: Value = serde_json::from_slice(&fs::read(&draft).unwrap()).unwrap();
        document["paint"]["layers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| &entry["id"] == id)
            .unwrap()
            .clone()
    };
    let fill = |color: &str| {
        Command::new(env!("CARGO_BIN_EXE_arachne"))
            .args([
                "material",
                "fill",
                "--json",
                "--project",
                id,
                "--slot",
                "Default",
                "--layer",
                "离线主漆",
                "--edge-width",
                "1.2",
                "--color",
                color,
            ])
            .env("ARACHNE_NODE", f.0.join("missing-node"))
            .env("ARACHNE_DATA_DIR", f.0.join("data"))
            .current_dir(&f.0)
            .output()
            .unwrap()
    };
    let added = fill("#175de0");
    assert!(
        added.status.success(),
        "{}",
        String::from_utf8_lossy(&added.stderr)
    );
    let receipt: Value = serde_json::from_slice(&added.stdout).unwrap();
    let edited = layer(&receipt["createdLayer"]);
    assert_eq!(edited["maskEffects"][0]["width"], 1.2);
    assert_eq!(edited["values"]["color"], "#175de0");
    assert_eq!(edited["channels"]["roughness"], false);
    let before = fs::read(&draft).unwrap();
    let invalid = fill("175de0");
    assert_eq!(invalid.status.code(), Some(1));
    assert_eq!(
        serde_json::from_slice::<Value>(&invalid.stderr).unwrap()["code"],
        "worker_failed"
    );
    assert_eq!(fs::read(&draft).unwrap(), before);
    let first = f.ok(&["text", "set", "--project", id, "--text", "标识"]);
    let center = layer(&first["layerId"]);
    assert_eq!(center["text"]["content"], "标识");
    assert_eq!(center["x"], 0.5);
    assert_eq!(center["y"], 0.5);
    fs::write(
        f.0.join("style.json"),
        r##"{"text":"旧标题","size":96,"color":"#ee8833"}"##,
    )
    .unwrap();
    let second = f.ok(&[
        "text",
        "set",
        "--project",
        id,
        "--text-json",
        "style.json",
        "--text",
        "新标题",
        "--x",
        "0.25",
        "--y",
        "0.75",
    ]);
    let update = [
        "text",
        "set",
        "--project",
        id,
        "--layer-id",
        second["layerId"].as_str().unwrap(),
        "--text",
        "新型号",
    ];
    let changed = f.ok(&update);
    assert_eq!(changed["layerId"], second["layerId"]);
    assert_eq!(f.ok(&update), changed);
    let edited = layer(&changed["layerId"]);
    assert_eq!(edited["text"]["content"], "新型号");
    assert_eq!(edited["text"]["color"], "#ee8833");
    assert_eq!(edited["text"]["fontSize"], 96);
    assert_eq!(
        (edited["x"].as_f64(), edited["y"].as_f64()),
        (Some(0.25), Some(0.75))
    );
    let fill = [
        "material",
        "fill",
        "--project",
        id,
        "--slot",
        "Default",
        "--layer",
        "主漆",
        "--roughness",
        "0.7",
    ];
    let a = f.ok(&fill);
    let b = f.ok(&fill);
    assert_ne!(a["createdLayer"], b["createdLayer"]);
    assert_eq!(layer(&b["createdLayer"])["values"], b["values"]);
    let rejected = f.cli(&[&fill[..], &["--if-revision", "0"]].concat());
    assert_eq!(rejected.status.code(), Some(4));
    assert_eq!(
        serde_json::from_slice::<Value>(&rejected.stderr).unwrap()["details"]["currentRevision"],
        b["revision"]
    );

    // A metadata-only import must not sort fields in existing layers.
    #[derive(serde::Deserialize)]
    struct Stack {
        layers: Box<serde_json::value::RawValue>,
    }
    #[derive(serde::Deserialize)]
    struct Project {
        paint: Stack,
    }
    let ordered_layers = || {
        let doc: Project = serde_json::from_slice(&fs::read(&draft).unwrap()).unwrap();
        doc.paint.layers
    };
    let before = ordered_layers();
    let import = [
        "asset",
        "import",
        "--project",
        id,
        "--file",
        "roughness.png",
    ];
    let receipt = f.ok(&import);
    assert_eq!(receipt, f.ok(&import));
    assert_eq!(before.get(), ordered_layers().get());
}
