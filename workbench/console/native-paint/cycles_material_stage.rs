//! Prepare a verified baked material for either legacy Cycles preview entry.

use crate::file_checks::{check_bake, check_graph, reusable_bake, BakeExpectation};
use arachne_paint::{
    bake_material_fills_input, baked_material_files, prepare_blender_graph_profiles,
};
use serde::Deserialize;
use serde_json::{json, value::RawValue, Map, Value};
use std::{
    fs::File,
    io::{BufReader, BufWriter, Write},
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    compose: Box<RawValue>,
    expected: BakeExpectation,
    jobs_root: PathBuf,
    job_ids: Vec<String>,
    texture_set: Option<String>,
    source_hash: String,
    round_id: String,
}

fn read_json(path: &Path) -> Result<Value> {
    Ok(serde_json::from_reader(BufReader::new(File::open(path)?))?)
}

fn graph_material(
    compose: &Value,
    report: &Value,
    folder: &Path,
    stage: &Path,
    sources: Value,
) -> Result<Value> {
    let mut paint = Map::new();
    let mut hashes = Map::new();
    let sources = sources.as_object().ok_or("缺少节点涂装贴图")?;
    for (channel, source) in sources {
        let file = source["file"].as_str().ok_or("缺少节点涂装贴图路径")?;
        paint.insert(channel.clone(), json!(folder.join(file)));
        hashes.insert(channel.clone(), source["sha256"].clone());
    }
    let mut material = json!({
        "activeChannels": report.get("activeChannels").filter(|value| !value.is_null())
            .cloned().unwrap_or_else(|| json!(["color", "metallic", "roughness"])),
        "graph": compose["paint"]["materialGraph"], "plan": compose["materialPlan"],
        "fingerprint": compose["materialFingerprint"], "paint": paint,
        "paintSha256": hashes, "assets": compose["assets"],
    });
    prepare_blender_graph_profiles(stage, &mut material)?;
    Ok(material)
}

fn render_channels(report: &Value, folder: &Path) -> Result<Value> {
    let catalog: Value = serde_json::from_str(include_str!(
        "uv-selection-wasm/src/material_graph/catalog.json"
    ))?;
    let active = report["activeChannels"].as_array();
    let channels: Map<_, _> = baked_material_files()
        .filter(|(channel, _)| *channel != "color")
        .filter_map(|(channel, file)| {
            let digest = report["files"][file].as_str()?;
            let enabled = active.is_none_or(|active| active.iter().any(|value| value == channel));
            let color_space = if catalog["channels"][channel]["srgb"] == true {
                "sRGB"
            } else {
                "Non-Color"
            };
            Some((
                channel.into(),
                json!({"file":folder.join(file),"sha256":digest,"enabled":enabled,"colorSpace":color_space}),
            ))
        })
        .collect();
    Ok(Value::Object(channels))
}

pub(crate) fn run(config: &Path) -> Result<()> {
    let stage = config.parent().ok_or("Cycles 材质暂存路径无效")?;
    let request: Request = serde_json::from_reader(BufReader::new(File::open(config)?))?;
    let compose: Value = serde_json::from_str(request.compose.get())?;
    let graph = !compose["paint"]["materialGraph"].is_null();
    let mut buffer = vec![0; 512 * 1024];
    let reused = (!request.expected.draft && !request.job_ids.is_empty())
        .then(|| {
            reusable_bake(
                &request.jobs_root,
                &request.job_ids,
                request.texture_set.as_deref(),
                graph,
                None,
                &request.expected,
                &mut buffer,
            )
        })
        .flatten();

    let (folder, report, sources) = if let Some(mut reused) = reused {
        let folder = reused["folder"]
            .as_str()
            .ok_or("缺少已验证贴图路径")?
            .into();
        (folder, reused["report"].take(), reused["sources"].take())
    } else {
        let folder = PathBuf::from(compose["out"].as_str().ok_or("缺少烘焙输出路径")?);
        // The original JSON preserves asset order for existing bake reports.
        bake_material_fills_input(request.compose.get().as_bytes(), stage)?;
        let report = read_json(&folder.join("report.json"))?;
        check_bake(
            &folder,
            &report,
            &request.expected,
            request.expected.revision,
            &mut buffer,
        )
        .map_err(|error| error.message)?;
        let sources = if graph {
            check_graph(&folder, &report, &mut buffer).map_err(|error| error.message)?
        } else {
            Value::Null
        };
        (folder, report, sources)
    };

    let color = "f_16xl_BaseColor.png";
    let node_material = if graph {
        graph_material(&compose, &report, &folder, stage, sources)?
    } else {
        Value::Null
    };
    let result = json!({
        "source": compose["source"], "sourceHash": request.source_hash,
        "color": folder.join(color), "channels": render_channels(&report, &folder)?,
        "nodeMaterial":node_material,
        "texture":{"kind":"paint", "roundId":request.round_id, "sha256":report["files"][color]},
    });
    let mut output = BufWriter::new(File::create_new(stage.join("stage.json"))?);
    serde_json::to_writer(&mut output, &result)?;
    output.flush()?;
    Ok(())
}
