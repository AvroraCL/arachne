//! Verify the immutable source and authored assets before running a warm preview.

use crate::file_hash::sha256_reader;
use crate::file_stamp::{file_stamp, FileStamp};
use crate::preview_wire::write_live_reply;
use crate::uv_guide::write_uv_guide;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};

const INVALID: &str = "实时制作输入文件无效";
const CACHE_LIMIT: usize = 512;

#[derive(Default)]
pub(crate) struct LiveFiles {
    checked: HashMap<PathBuf, (FileStamp, String)>,
}

fn display_name(file: &Path) -> String {
    file.file_name()
        .unwrap_or(file.as_os_str())
        .to_string_lossy()
        .into_owned()
}

fn read_failure(file: &Path, error: io::Error) -> String {
    if error.kind() == io::ErrorKind::NotFound {
        format!("ENOENT\0缺少实时制作输入：{}", display_name(file))
    } else {
        format!("无法读取实时制作输入：{} ({error})", display_name(file))
    }
}

impl LiveFiles {
    pub(crate) fn check(&mut self, file: &Path, expected: &str) -> Result<(), String> {
        if self.digest(file)? != expected {
            return Err(format!("实时制作输入指纹变化：{}", display_name(file)));
        }
        Ok(())
    }

    pub(crate) fn digest(&mut self, file: &Path) -> Result<&str, String> {
        let stream = File::open(file).map_err(|error| read_failure(file, error))?;
        let stamp = file_stamp(&stream).map_err(|error| read_failure(file, error))?;
        if self
            .checked
            .get(file)
            .is_some_and(|(version, _)| *version == stamp)
        {
            return Ok(&self.checked[file].1);
        }
        let digest = sha256_reader(&stream).map_err(|error| read_failure(file, error))?;
        if file_stamp(&stream).map_err(|error| read_failure(file, error))? != stamp {
            return Err(format!("实时制作输入指纹变化：{}", display_name(file)));
        }
        if self.checked.len() >= CACHE_LIMIT {
            self.checked.clear();
        }
        self.checked.insert(file.to_owned(), (stamp, digest));
        Ok(&self.checked[file].1)
    }

    pub(crate) fn verify(&mut self, input: &Value) -> Result<(), String> {
        if let Some(files) = input.pointer("/source/files") {
            for (file, expected) in files.as_object().ok_or(INVALID)? {
                self.check(Path::new(file), expected.as_str().ok_or(INVALID)?)?;
            }
        }
        if let Some(assets) = input.get("assets") {
            for (expected, file) in assets.as_object().ok_or(INVALID)? {
                self.check(Path::new(file.as_str().ok_or(INVALID)?), expected)?;
            }
        }
        Ok(())
    }
}

pub(crate) struct PreviewJob {
    pub(crate) id: u64,
    pub(crate) config: Value,
    pub(crate) check_inputs: bool,
}

impl PreviewJob {
    pub(crate) fn from_line(line: &str) -> serde_json::Result<Self> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Envelope {
            id: u64,
            checked_config: Option<Value>,
            config: Option<Value>,
        }

        let Envelope {
            id,
            checked_config,
            config,
        } = serde_json::from_str(line)?;
        // A required checked envelope makes a mismatched old worker reject
        // app requests before it can render with unverified files.
        let (config, check_inputs) = match (checked_config, config) {
            (Some(checked), None) => (checked, true),
            (None, Some(raw)) => (raw, false),
            _ => return Err(serde::de::Error::custom("实时预览请求无效")),
        };
        Ok(Self {
            id,
            config,
            check_inputs,
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UvGuide {
    cache_run: PathBuf,
    material: String,
    uv_sha256: Option<String>,
}

fn request(files: &mut LiveFiles, input: &Value) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    files.verify(input)?;
    let mut png = Vec::new();
    if let Some(guide) = input.get("uvGuide") {
        let guide = UvGuide::deserialize(guide)?;
        write_uv_guide(
            &guide.cache_run,
            &guide.material,
            guide.uv_sha256.as_deref(),
            &mut png,
        )?;
    }
    Ok(png)
}

pub fn serve_live_inputs(
    mut input: impl BufRead,
    mut output: impl Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut files = LiveFiles::default();
    let mut line = String::new();
    while input.read_line(&mut line)? != 0 {
        let job = PreviewJob::from_line(&line)?;
        line.clear();
        if !job.check_inputs {
            return Err("需要携带校验信息的实时制作请求".into());
        }
        match request(&mut files, &job.config) {
            Ok(bytes) => write_live_reply(&mut output, job.id, &bytes, false, false)?,
            Err(error) => write_live_reply(
                &mut output,
                job.id,
                error.to_string().as_bytes(),
                true,
                false,
            )?,
        }
    }
    Ok(())
}
