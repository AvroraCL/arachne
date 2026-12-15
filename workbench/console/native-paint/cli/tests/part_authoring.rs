use serde_json::{json, Value};
use std::{
    fs,
    path::Path,
    process::{Command, Output},
};
use uuid::Uuid;

fn cli(folder: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_arachne"))
        .current_dir(folder)
        .args(args)
        .arg("--json")
        .output()
        .unwrap()
}
#[test]
fn independent_edits_survive_reopen_and_failed_batch_keeps_previous_revision() {
    let dir = std::env::temp_dir().join(format!("arachne-parts-{}", Uuid::new_v4()));
    fs::create_dir(&dir).unwrap();
    for args in [
        vec!["project", "create", "--file", "s.json", "--name", "Sample"],
        vec![
            "part", "add", "--file", "s.json", "--name", "Cover", "--shape", "cube",
        ],
        vec![
            "part",
            "transform",
            "--file",
            "s.json",
            "--name",
            "Cover",
            "--position=-1,2,3",
            "--size",
            "2,3,4",
            "--rotation",
            "0,90,0",
        ],
        vec![
            "part",
            "material",
            "--file",
            "s.json",
            "--name",
            "Cover",
            "--material",
            "Brass",
            "--color",
            "#a58d76",
            "--metallic",
            "0.7",
            "--roughness",
            "0.4",
        ],
    ] {
        let result = cli(&dir, &args);
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
    let original = fs::read(dir.join("s.json")).unwrap();
    fs::write(
        dir.join("batch.json"),
        br#"[{"name":"New","shape":"sphere"},{"name":"Cover","shape":"cube"}]"#,
    )
    .unwrap();
    let duplicate = cli(
        &dir,
        &["part", "add", "--file", "s.json", "--from", "batch.json"],
    );
    assert_eq!(duplicate.status.code(), Some(2));
    assert_eq!(
        serde_json::from_slice::<Value>(&duplicate.stderr).unwrap()["code"],
        "duplicate_part"
    );
    assert_eq!(fs::read(dir.join("s.json")).unwrap(), original);
    let out: Value =
        serde_json::from_slice(&cli(&dir, &["part", "list", "--file", "s.json"]).stdout).unwrap();
    assert_eq!(out["partCount"], 1);
    assert_eq!(out["parts"][0]["position"], json!([-1.0, 2.0, 3.0]));
    assert_eq!(out["parts"][0]["size"], json!([2.0, 3.0, 4.0]));
    assert_eq!(out["parts"][0]["material"]["name"], "Brass");
    for args in [
        vec![
            "project",
            "create",
            "--file",
            "s.json",
            "--name",
            "Overwrite",
        ],
        vec![
            "part",
            "transform",
            "--file",
            "s.json",
            "--name",
            "Cover",
            "--size",
            "0,1,1",
        ],
    ] {
        assert!(!cli(&dir, &args).status.success());
        assert_eq!(fs::read(dir.join("s.json")).unwrap(), original);
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn empty_catalog_reports_its_directory_without_creating_it() {
    let dir = std::env::temp_dir().join(format!("arachne-list-{}", Uuid::new_v4()));
    fs::create_dir(&dir).unwrap();
    // getcwd resolves symlinks such as macOS /var -> /private/var.
    #[cfg(unix)]
    let dir = dir.canonicalize().unwrap();
    let args = ["project", "list", "--data-dir", "工作台 data"];
    let result = cli(&dir, &args);
    assert!(result.status.success());
    let catalog: Value = serde_json::from_slice(&result.stdout).unwrap();
    let expected = dir.join(args[3]);
    assert_eq!(catalog["dataDir"], json!(expected));
    assert_eq!(catalog["projects"], json!([]));
    let text = Command::new(env!("CARGO_BIN_EXE_arachne"))
        .current_dir(&dir)
        .args(args)
        .output()
        .unwrap();
    assert!(text.status.success());
    assert!(String::from_utf8(text.stdout)
        .unwrap()
        .contains(expected.to_str().unwrap()));
    assert!(!expected.exists());
    fs::remove_dir(dir).unwrap();
}

#[test]
fn studio_profiles_reject_invalid_batches_before_writing_the_draft() {
    let dir = std::env::temp_dir().join(format!("arachne-studio-{}", Uuid::new_v4()));
    fs::create_dir(&dir).unwrap();
    let file = dir.join("scene.json");
    let mut scene = json!({"format":"arachne-part-scene-v2","name":"Test","revision":0,"parts":[]});
    let add = [
        "part",
        "add",
        "--file",
        "scene.json",
        "--from",
        "parts.json",
    ];
    let parts = dir.join("parts.json");
    fs::write(&file, scene.to_string()).unwrap();
    for invalid in [
        json!({"shape":"cyclorama","radius":1}),
        json!({"shape":"ring","radius":0.5}),
        json!({"shape":"ring","radius":-1}),
        json!({"shape":"knob","size":[1,1,2]}),
        json!({"shape":"cube","radius":0.1}),
    ] {
        let mut part = invalid;
        part["name"] = json!("Bad");
        fs::write(
            &parts,
            json!([{"name":"Good","shape":"cube"},part]).to_string(),
        )
        .unwrap();
        assert!(!cli(&dir, &add).status.success());
        assert_eq!(fs::read_to_string(&file).unwrap(), scene.to_string());
    }
    let catalog: Value =
        serde_json::from_slice(&cli(&dir, &["studio", "schema", "parts"]).stdout).unwrap();
    fs::write(&parts, catalog["examples"].to_string()).unwrap();
    assert!(cli(&dir, &add).status.success());
    let list = cli(&dir, &["part", "list", "--file", "scene.json"]);
    let saved: Value = serde_json::from_slice(&list.stdout).unwrap();
    for (index, spec) in catalog["examples"].as_array().unwrap().iter().enumerate() {
        let dimensions = |v: &Value| serde_json::from_value::<[f64; 3]>(v.clone()).unwrap();
        assert_eq!(
            dimensions(&saved["parts"][index]["localDimensions"]),
            dimensions(&spec["size"])
        );
    }
    scene["format"] = json!("arachne-part-scene-v1");
    fs::write(&file, scene.to_string()).unwrap();
    assert!(!cli(&dir, &add).status.success());
    assert_eq!(fs::read_to_string(&file).unwrap(), scene.to_string());
    fs::remove_dir_all(dir).unwrap();
}
