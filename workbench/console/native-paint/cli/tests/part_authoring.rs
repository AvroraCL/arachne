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
