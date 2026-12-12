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
