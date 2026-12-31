//! Materialize a private request for one model cache worker.

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    out: PathBuf,
    source: Box<RawValue>,
    modeling: Box<RawValue>,
    model_fingerprint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    projection: Option<Box<RawValue>>,
}

fn prepare(data: &Path, request: Request) -> Result<PathBuf> {
    fs::create_dir_all(&request.out)?;
    let requests = data.join("model-builds");
    fs::create_dir_all(&requests)?;
    let config = requests.join(format!("{}.json", Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&config)?;
    let result = (|| -> Result<()> {
        serde_json::to_writer(&mut file, &request)?;
        file.write_all(b"\n")?;
        file.sync_data()?;
        fs::File::create(request.out.join("build.log"))?;
        Ok(())
    })();
    drop(file);
    if let Err(error) = result {
        let _ = fs::remove_file(&config);
        return Err(error);
    }
    Ok(config)
}

pub(crate) fn run(data: &Path, input: impl Read, mut output: impl Write) -> io::Result<()> {
    let result = serde_json::from_reader(input)
        .map_err(Into::into)
        .and_then(|request| prepare(data, request));
    match result {
        Ok(config) => {
            if let Err(error) = serde_json::to_writer(&mut output, &config)
                .map_err(io::Error::other)
                .and_then(|()| output.flush())
            {
                let _ = fs::remove_file(config);
                return Err(error);
            }
        }
        Err(error) => {
            serde_json::to_writer(output, &serde_json::json!({"error":error.to_string()}))?
        }
    }
    Ok(())
}
