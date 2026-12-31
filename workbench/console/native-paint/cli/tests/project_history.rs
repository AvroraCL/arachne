//! Offline project history must run without a JS worker or a running desktop.
use serde_json::{json, Value};
use std::{fs, path::PathBuf, process::Command};
use uuid::Uuid;

struct Store(PathBuf);
impl Drop for Store {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn project(revision: u64) -> Value {
    json!({"id":"ink","name":format!("第{revision}稿"),"revision":revision,
        "schemaVersion":1,"workflowType":"pbr_paint","canvas":{"width":256,"height":256},
        "layers":[],"assets":{},"fonts":{},"source":{},"paint":{"layers":[]}})
}

impl Store {
    fn new() -> Self {
        let store = Self(std::env::temp_dir().join(format!("工程历史 {}", Uuid::new_v4())));
        fs::create_dir_all(store.folder()).unwrap();
        store
    }
    fn folder(&self) -> PathBuf {
        self.0.join("projects/ink")
    }
    fn run(&self, args: &[&str], status: i32) -> Value {
        let out = Command::new(env!("CARGO_BIN_EXE_arachne"))
            .args(["--json", "--project", "ink", "project"])
            .args(args)
            .env("ARACHNE_NODE", self.0.join("missing-node"))
            .env("ARACHNE_DATA_DIR", &self.0)
            .current_dir(&self.0)
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(status), "{args:?} {out:?}");
        serde_json::from_slice(if status == 0 {
            &out.stdout
        } else {
            &out.stderr
        })
        .unwrap()
    }
    fn read(&self, file: &str) -> Value {
        serde_json::from_slice(&fs::read(self.folder().join(file)).unwrap()).unwrap()
    }
}

#[test]
fn offline_legacy_history_default_steps_and_draft_checkpoint() {
    let s = Store::new();
    let formal = s.folder().join("project.json");
    let draft = s.folder().join("project-draft.json");
    let old = json!({"undo":[project(0),project(1)],"redo":[]});
    fs::write(
        &formal,
        project(2)
            .to_string()
            .replace("\"revision\":2", "\"revision\":2.0"),
    )
    .unwrap();
    fs::write(s.folder().join("history.json"), old.to_string()).unwrap();
    let listing = s.run(&["history"], 0);
    assert_eq!(listing["revision"], 2);
    assert_eq!(listing["undoCount"], 2);
    for bad in ["0", "1001", "-1", "1.5"] {
        assert_eq!(s.run(&["undo", "--steps", bad], 2)["code"], "usage");
    }
    assert_eq!(
        s.run(&["undo", "--if-revision", "1"], 4)["details"]["currentRevision"],
        2
    );
    assert!(!draft.exists());
    assert_eq!(s.read("history.json"), old);
    assert_eq!(
        s.run(&["undo"], 0),
        json!({"action":"undo","project":"ink","previousRevision":2,"revision":3,"steps":1})
    );
    assert_eq!(s.read("project-draft.json")["name"], "第1稿");
    let indexed = s.run(&["history"], 0);
    assert_eq!(indexed["revision"], 3);
    assert_eq!(indexed["redoCount"], 1);
    assert_eq!(s.run(&["redo"], 0)["revision"], 4);
    assert_eq!(s.run(&["undo", "--steps", "2"], 0)["revision"], 5);
    assert_eq!(s.read("project-draft.json")["name"], "第0稿");
    assert_eq!(
        s.run(&["checkpoint", "--if-revision", "4"], 4)["code"],
        "conflict"
    );
    assert_eq!(s.read("project.json")["name"], "第2稿");
    let saved = s.run(&["checkpoint", "--if-revision", "5"], 0);
    assert_eq!(saved["revision"], 5);
    assert_eq!(s.read("project.json")["updated"], saved["savedAt"]);
    assert_eq!(s.read("project.json")["name"], "第0稿");
    assert!(!draft.exists());
}

#[test]
fn local_cli_output_can_be_overridden_without_editing_preferences() {
    let s = Store::new();
    let path = s.0.join("workbench-settings.json");
    let guide = |extra: &[&str]| {
        let output = Command::new(env!("CARGO_BIN_EXE_arachne"))
            .env("ARACHNE_DATA_DIR", &s.0)
            .arg("guide")
            .args(extra)
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        output.stdout
    };
    let original = guide(&[]);
    let profile = json!({"revision":1,"settings":{"version":2,"preferences":{"studio":{"cliOutput":"json"}}}});
    fs::write(&path, profile.to_string()).unwrap();
    assert_ne!(guide(&[]), original);
    assert_eq!(guide(&[]), guide(&["--json"]));
    assert_eq!(guide(&["--default-output"]), original);
    fs::write(&path, "{").unwrap();
    assert_eq!(guide(&[]), original);
}

#[test]
fn history_honors_desktop_retention_and_preserves_records_on_bad_preferences() {
    let s = Store::new();
    let settings = s.0.join("workbench-settings.json");
    fs::write(s.folder().join("project.json"), project(8).to_string()).unwrap();
    let old = json!({"undo":(0..8).map(project).collect::<Vec<_>>(), "redo":[]});
    fs::write(s.folder().join("history.json"), old.to_string()).unwrap();
    fs::write(&settings, b"{").unwrap();
    assert_eq!(s.run(&["history"], 0)["undoCount"], 8);
    let profile = json!({"revision":1,"settings":{"version":2,"preferences":{"historyLimit":5}}});
    fs::write(settings, profile.to_string()).unwrap();
    assert_eq!(s.run(&["history"], 0)["undoCount"], 5);
    assert_eq!(s.run(&["undo", "--steps", "5"], 0)["revision"], 9);
    assert_eq!(s.read("project-draft.json")["name"], "第3稿");
}

#[test]
fn missing_project_and_empty_stack_leave_no_draft() {
    let s = Store::new();
    assert_eq!(s.run(&["history"], 3)["code"], "not_found");
    fs::write(s.folder().join("project.json"), project(0).to_string()).unwrap();
    for action in ["undo", "redo"] {
        assert_eq!(s.run(&[action], 0)["revision"], 0);
    }
    assert!(!s.folder().join("project-draft.json").exists());
}

// A Windows scanner can keep the journal open after both renames succeeded.
// Simulate the same cleanup failure on Unix by making the directory read-only.
#[test]
fn verified_commit_remains_readable_while_journal_cleanup_is_blocked() {
    use arachne_project_transaction::storage_value;
    use sha2::{Digest, Sha256};
    let s = Store::new();
    let folder = s.folder();
    let marker = folder.join(".save-pending.json");
    let stage = folder.join(".save-abc123");
    fs::create_dir(&stage).unwrap();
    let document = project(2).to_string();
    let history = json!({"undo":[project(1)],"redo":[]}).to_string();
    let hash = |s: &str| {
        Sha256::digest(s.as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    };
    fs::write(folder.join("project.json"), &document).unwrap();
    fs::write(folder.join("history.json"), &history).unwrap();
    let record = json!({"version":1, "stage":".save-abc123", "files":{
        "project.json":hash(&document), "history.json":hash(&history)
    }});
    fs::write(&marker, record.to_string()).unwrap();
    #[cfg(windows)]
    let lock = {
        use std::os::windows::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(&marker)
            .unwrap()
    };
    #[cfg(unix)]
    let original = {
        use std::os::unix::fs::PermissionsExt;
        let permissions = fs::metadata(&folder).unwrap().permissions();
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o555)).unwrap();
        permissions
    };
    let read = storage_value(&folder, "read-formal", "ink");
    let blocked = marker.exists();
    #[cfg(windows)]
    assert!(blocked);
    let write = storage_value(&folder, "save", [&history, &project(3).to_string()]);
    #[cfg(unix)]
    fs::set_permissions(&folder, original).unwrap();
    #[cfg(windows)]
    drop(lock);
    assert_eq!(read.unwrap()["revision"], 2);
    if blocked {
        assert!(write.is_err());
        assert_eq!(s.read("project.json"), project(2));
        assert_eq!(storage_value(&folder, "recover", ()).unwrap(), true);
        assert!(!marker.exists() && !stage.exists());
    }
}

// Exercise the same history commit as material set. Hold project.json until the
// journal is published, then deny deletion of the journal through readback.
#[test]
fn formal_commit_logs_once_even_when_windows_locks_the_journal() {
    use arachne_project_transaction::storage_value;
    let s = Store::new();
    let folder = s.folder();
    let formal = folder.join("project.json");
    fs::write(&formal, project(1).to_string()).unwrap();
    fs::write(folder.join("history.json"), br#"{"undo":[],"redo":[]}"#).unwrap();
    let layout = json!({"windows":cfg!(windows),"workspace":s.0,"cwd":s.0,"roots":[],"files":{}});
    let request = json!([4,[{"layout":layout,"draft":false},1,project(2),
        "2026-12-17T10:04:14.273Z",{"summary":"材质修改"}]]);
    #[cfg(windows)]
    let lock = {
        use std::{
            os::windows::fs::OpenOptionsExt,
            thread,
            time::{Duration, Instant},
        };
        // Share read/write, but deny FILE_SHARE_DELETE.
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(&formal)
            .unwrap();
        let marker = folder.join(".save-pending.json");
        thread::spawn(move || {
            let start = Instant::now();
            while !marker.exists() {
                assert!(
                    start.elapsed() < Duration::from_secs(5),
                    "journal not published"
                );
                thread::sleep(Duration::from_millis(1));
            }
            let locked = fs::OpenOptions::new()
                .read(true)
                .share_mode(3)
                .open(marker)
                .unwrap();
            drop(held);
            locked
        })
    };
    let saved = storage_value(&folder, "history", &request).unwrap();
    assert_eq!(saved["revision"], 2, "{saved}");
    let read = storage_value(&s.0.join("projects"), "read", json!(["ink", layout])).unwrap();
    assert_eq!(read["document"]["revision"], 2);
    #[cfg(windows)]
    {
        let held = lock.join().unwrap();
        assert!(saved["cleanupWarning"].is_string());
        drop(held);
    }
    let stale = storage_value(&folder, "history", &request).unwrap();
    assert_eq!(stale["conflict"], 2);
    assert_eq!(s.read("operations.jsonl")["revision"], 2);
    assert!(!folder.join(".save-pending.json").exists());
}

#[test]
fn management_uses_explicit_id_and_checks_revision_before_recycling() {
    let store = Store::new();
    let path = store.folder().join("project.json");
    fs::write(&path, project(5).to_string()).unwrap();
    let renamed = store.run(&["rename", "--name", "新稿", "--if-revision", "5"], 0);
    assert_eq!(renamed["revision"], 6);
    let stale = store.run(&["delete", "--to-recycle", "--if-revision", "5"], 4);
    assert_eq!(stale["details"]["currentRevision"], 6);
    assert_eq!(store.read("project.json")["name"], "新稿");

    let output = Command::new(env!("CARGO_BIN_EXE_arachne"))
        .args(["project", "delete", "--json"])
        .current_dir(store.folder())
        .env("ARACHNE_DATA_DIR", &store.0)
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert!(path.is_file());
}

#[test]
fn borrowed_revision_matches_the_wire_commit_and_history() {
    use arachne_project_transaction::{commit_revision, storage_value};
    let updated = "2026-12-17T10:04:14.273Z";
    let operation = json!({"summary": "绘制 新图层"});
    let mut edited = project(2);
    edited["paint"]["layers"] = json!([{"id":"L1","values":{"roughness":0.375}}]);
    let raw = serde_json::value::to_raw_value(&edited).unwrap();
    for draft in [false, true] {
        let run = |borrow: bool| {
            let s = Store::new();
            let folder = s.folder();
            fs::write(folder.join("project.json"), project(1).to_string()).unwrap();
            fs::write(folder.join("history.json"), br#"{"undo":[],"redo":[]}"#).unwrap();
            let layout =
                json!({"windows":cfg!(windows),"workspace":s.0,"cwd":s.0,"roots":[],"files":{}});
            let options = json!({"layout":layout,"draft":draft});
            let commit = || {
                if borrow {
                    commit_revision(&folder, &options, 1, &raw, updated, &operation)
                } else {
                    storage_value(
                        &folder,
                        "history",
                        (4, (&options, 1, &raw, updated, &operation)),
                    )
                }
                .unwrap()
            };
            assert_eq!(commit()["revision"], 2);
            assert_eq!(commit(), json!({"conflict":2}));
            let output = if draft {
                "project-draft.json"
            } else {
                "project.json"
            };
            assert_eq!(s.read(output)["paint"], edited["paint"]);
            let files = [output, "history.json", "operations.jsonl"]
                .map(|file| fs::read(folder.join(file)).unwrap());
            assert_eq!(s.run(&["undo"], 0)["revision"], 3);
            assert_eq!(s.read("project-draft.json")["paint"], project(1)["paint"]);
            files
        };
        assert_eq!(run(true), run(false));
    }
}
