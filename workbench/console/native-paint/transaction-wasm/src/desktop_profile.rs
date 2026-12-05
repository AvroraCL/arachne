//! Keep local settings and layouts revisioned through the native transaction store.

use crate::{
    desktop_preferences::normalize,
    transaction::{replace_staged_file, Failure, HostReader},
};
use serde_json::{json, Value};
use std::io::BufReader;

const MAX_SAFE_REVISION: u64 = 9_007_199_254_740_991;

struct Profile {
    kind: &'static str,
    file: &'static str,
    damaged: &'static str,
    bad_revision: &'static str,
    conflict: &'static str,
}

const SETTINGS: Profile = Profile {
    kind: "settings",
    file: "workbench-settings.json",
    damaged: "本机设置文件损坏",
    bad_revision: "本机设置版本无效",
    conflict: "本机设置已在其他窗口修改，请重新打开设置",
};

const LAYOUT: Profile = Profile {
    kind: "layout",
    file: "workbench-layout.json",
    damaged: "本机工作区布局文件损坏",
    bad_revision: "本机工作区布局版本无效",
    conflict: "本机布局已在其他窗口修改",
};

fn revision(value: &Value) -> Option<u64> {
    value
        .as_f64()
        .filter(|value| (0. ..=MAX_SAFE_REVISION as f64).contains(value) && value.fract() == 0.)
        .map(|value| value as u64)
}

impl Profile {
    fn read(&self) -> Result<(u64, Value), String> {
        let file = HostReader::open(self.file).map_err(|_| self.damaged)?;
        let Some(file) = file else {
            return Ok((0, Value::Null));
        };
        let saved: Value =
            serde_json::from_reader(BufReader::new(file)).map_err(|_| self.damaged)?;
        let current = revision(&saved["revision"])
            .filter(|value| *value > 0)
            .ok_or(self.bad_revision)?;
        let kind = if self.kind == "settings" { "stored-settings" } else { self.kind };
        Ok((current, normalize(kind, &saved[self.kind])?))
    }

    fn reply(&self, revision: u64, content: Value) -> Value {
        json!({"revision": revision, self.kind: content})
    }

    fn handle(&self, input: &[u8], writing: bool) -> Result<Value, Failure> {
        let (current, content) = match self.read() {
            Ok(snapshot) => snapshot,
            Err(error) => return Ok(json!({"error":error})),
        };
        if !writing {
            return Ok(self.reply(current, content));
        }
        let request: Value = serde_json::from_slice(input).map_err(|_| Failure::Invalid)?;
        if revision(&request["revision"]) != Some(current) {
            return Ok(json!({"status":409,"error":self.conflict,"currentRevision":current}));
        }
        if current >= MAX_SAFE_REVISION {
            return Ok(json!({"error":self.bad_revision}));
        }
        let value = match normalize(self.kind, &request[self.kind]) {
            Ok(value) => value,
            Err(error) => return Ok(json!({"error":error})),
        };
        let payload = self.reply(current + 1, value);
        let mut bytes = serde_json::to_vec_pretty(&payload).map_err(|_| Failure::Invalid)?;
        bytes.push(b'\n');
        replace_staged_file(self.file, &bytes)?;
        Ok(payload)
    }
}

pub(crate) fn request(action: &str, input: &[u8]) -> Result<Vec<u8>, Failure> {
    let (operation, kind) = action.split_once('-').ok_or(Failure::Invalid)?;
    let profile = match kind {
        "settings" => SETTINGS,
        "layout" => LAYOUT,
        _ => return Err(Failure::Invalid),
    };
    let result = profile.handle(input, operation == "save")?;
    serde_json::to_vec(&result).map_err(|_| Failure::Invalid)
}
