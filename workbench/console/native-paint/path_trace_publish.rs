//! Recheck a frozen render's input files and publish its completed directory.

use crate::file_checks::{check_bake, check_file, verify_reader, BakeExpectation, Check, Reason};
use serde::Deserialize;
use serde_json::{json, value::RawValue, Value};
use std::{
    fs::{self, File},
    io::{BufWriter, Read, Write},
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    pending: PathBuf,
    destination: PathBuf,
    render: Box<RawValue>,
    bakes: Vec<Bake>,
    inputs: Vec<FrozenFile>,
}

#[derive(Deserialize)]
struct Bake {
    folder: PathBuf,
    report: Value,
    expected: BakeExpectation,
}

#[derive(Deserialize)]
struct FrozenFile {
    #[serde(flatten)]
    check: Check,
    changed: String,
}

fn file_error(file: &Path, reason: Reason, changed: String) -> String {
    let name = file
        .file_name()
        .unwrap_or(file.as_os_str())
        .to_string_lossy();
    match reason {
        Reason::Changed => changed,
        Reason::Missing => format!("缺少核验文件：{name}"),
        Reason::Unreadable => format!("无法读取核验文件：{name}"),
    }
}

fn publish(request: Request) -> Result<Value> {
    let png_path = request.pending.join("render.png");
    let mut png = File::open(&png_path)?;
    let mut header = [0; 26];
    png.read_exact(&mut header)?;
    let validation =
        arachne_paint::process_path_trace_delivery(request.render.get().as_bytes(), &header);
    if let Some(error) = validation["error"].as_str() {
        return Err(error.to_owned().into());
    }
    let mut buffer = vec![0; 512 * 1024];
    let preview = Check {
        file: png_path,
        sha256: validation["pngSha256"].as_str().expect("validated PNG digest").into(),
        png_size: None,
    };
    verify_reader(header.as_slice().chain(png), &preview, &mut buffer)
        .map_err(|reason| file_error(&preview.file, reason, "出图 PNG 在发布前发生变化".into()))?;
    if let Some(sha256) = validation["exrSha256"].as_str() {
        let exr = Check {
            file: request.pending.join("render.exr"),
            sha256: sha256.into(),
            png_size: None,
        };
        check_file(&exr, &mut buffer)
            .map_err(|reason| file_error(&exr.file, reason, "出图 OpenEXR 在发布前发生变化".into()))?;
    }
    for bake in request.bakes {
        check_bake(
            &bake.folder,
            &bake.report,
            &bake.expected,
            bake.expected.revision,
            &mut buffer,
        )
        .map_err(|failure| failure.message)?;
    }
    for file in request.inputs {
        check_file(&file.check, &mut buffer)
            .map_err(|reason| file_error(&file.check.file, reason, file.changed))?;
    }
    let mut output = BufWriter::new(File::create_new(request.pending.join("validation.json"))?);
    serde_json::to_writer(&mut output, &validation)?;
    output.write_all(b"\n")?;
    output.flush()?;
    drop(output);
    fs::rename(request.pending, request.destination)?;
    Ok(validation)
}

pub(crate) fn run(input: impl Read, output: impl Write) -> Result<()> {
    let request = serde_json::from_reader(input)?;
    let result = match publish(request) {
        Ok(render) => json!({"render": render}),
        Err(error) => json!({"error":error.to_string()}),
    };
    serde_json::to_writer(output, &result)?;
    Ok(())
}
