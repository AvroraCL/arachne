//! Inspect cached model surfaces and remember verified file versions.

use crate::{
    model_build_state::{Builds, Event},
    model_cache_report,
    transaction::HostReader,
    viewport_paths::join,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue, Value};
use std::collections::HashMap;
use std::io::Read;
use std::slice::from_raw_parts;

const INVALID: &str = "建模缓存读取请求无效";
const BAD_FILE: &str = "建模缓存文件清单无效";

#[link(wasm_import_module = "files")]
extern "C" {
    fn file_stamp(path: *const u8, length: usize, bytes: *mut u8, capacity: usize) -> i32;
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Command {
    Read {
        windows: bool,
        folder: String,
        fingerprint: Option<String>,
        source_sha256: String,
        legacy_scene: bool,
    },
    Confirm {
        checks: Vec<Check>,
    },
    Build {
        key: String,
        #[serde(flatten)]
        event: Event,
    },
}

#[derive(Deserialize)]
struct Check {
    file: String,
    key: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileCheck {
    file: String,
    key: String,
    sha256: String,
    changed: &'static str,
}

#[derive(Default)]
pub(crate) struct Cache {
    verified: HashMap<String, String>,
    builds: Builds,
}

impl Cache {
    fn inspect(
        &self,
        windows: bool,
        folder: &str,
        fingerprint: Option<&str>,
        source: &str,
        legacy_scene: bool,
    ) -> Result<Vec<u8>, &'static str> {
        let Some(mut report) =
            HostReader::open("report.json").map_err(|_| "无法读取建模缓存报告")?
        else {
            return Ok(b"null".to_vec());
        };
        let mut bytes = Vec::new();
        report
            .read_to_end(&mut bytes)
            .map_err(|_| "无法读取建模缓存报告")?;
        let files = model_cache_report::checked_files(&bytes, fingerprint, source)?;
        let mut checks = Vec::new();
        // Four decimal timestamps and sizes, including signed nanoseconds.
        let mut stamp = [0u8; 128];
        for (name, sha256) in files {
            let length =
                unsafe { file_stamp(name.as_ptr(), name.len(), stamp.as_mut_ptr(), stamp.len()) };
            let length = usize::try_from(length).map_err(|_| BAD_FILE)?;
            let version =
                std::str::from_utf8(stamp.get(..length).ok_or(BAD_FILE)?).map_err(|_| BAD_FILE)?;
            let key = format!("{version}:{sha256}");
            let file = join(windows, folder, &name);
            if self.verified.get(&file) != Some(&key) {
                checks.push(FileCheck {
                    file,
                    key,
                    sha256,
                    changed: "建模缓存文件指纹变化",
                });
            }
        }
        let signature = serde_json::to_string(
            &checks
                .iter()
                .map(|file| (&file.file, &file.key))
                .collect::<Vec<_>>(),
        )
        .map_err(|_| BAD_FILE)?;
        let report: &RawValue = serde_json::from_slice(&bytes).map_err(|_| BAD_FILE)?;
        let mut paths = json!({
            "cacheRun":join(windows,folder,"cache"),"bundle":join(windows,folder,"guides"),
        });
        if legacy_scene {
            paths["reviewSource"] = json!(join(windows, folder, "model.blend"));
        }
        #[derive(Serialize)]
        struct Inspection<'a> {
            report: &'a RawValue,
            checks: Vec<FileCheck>,
            signature: String,
            paths: Value,
        }
        serde_json::to_vec(&Inspection {
            report,
            checks,
            signature,
            paths,
        })
        .map_err(|_| BAD_FILE)
    }

    fn command(&mut self, bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
        let command: Command = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
        match command {
            Command::Read {
                windows,
                folder,
                fingerprint,
                source_sha256,
                legacy_scene,
            } => self.inspect(
                windows,
                &folder,
                fingerprint.as_deref(),
                &source_sha256,
                legacy_scene,
            ),
            Command::Build { key, event } => self
                .builds
                .apply(key, event)
                .and_then(|value| serde_json::to_vec(&value).ok())
                .ok_or(INVALID),
            Command::Confirm { checks } => {
                for check in checks {
                    self.verified.insert(check.file, check.key);
                }
                Ok(b"null".to_vec())
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn open_model_cache() -> *mut Cache {
    Box::into_raw(Box::new(Cache::default()))
}

/// The buffer contains length initialized bytes for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn project_model_cache(
    state: &mut Cache,
    pointer: *const u8,
    length: usize,
) -> u64 {
    let request = unsafe { from_raw_parts(pointer, length) };
    let reply = match state.command(request) {
        Ok(bytes) => Some(bytes),
        Err(error) => serde_json::to_vec(&json!({"error":error})).ok(),
    };
    crate::output(reply)
}
