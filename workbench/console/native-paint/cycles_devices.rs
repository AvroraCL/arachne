//! Decode the observation produced by Blender's Cycles device adapter.
use crate::cycles_policy::{GPU_BACKENDS, METAL_BACKENDS};
use serde::Serialize;
use serde_json::Value;

const MARKER: &str = "ARACHNE_CYCLES_DEVICES ";
const NO_PROBE_DATA: &str = "Blender 没有返回 Cycles 设备信息。";

#[derive(Serialize)]
pub struct CyclesDeviceProbe {
    available: bool,
    version: Option<String>,
    gpus: Vec<Gpu>,
    #[serde(rename = "renderPasses")]
    render_passes: bool,
    reason: Option<&'static str>,
}

#[derive(Serialize)]
struct Gpu {
    backend: String,
    name: String,
}

impl CyclesDeviceProbe {
    pub fn failure(reason: &'static str) -> Self {
        Self {
            available: false,
            version: None,
            gpus: Vec::new(),
            render_passes: false,
            reason: Some(reason),
        }
    }
}

fn decode(output: &str) -> Option<CyclesDeviceProbe> {
    let line = output.lines().find_map(|line| line.strip_prefix(MARKER))?;
    let value: Value = serde_json::from_str(line).ok()?;
    let version = value["version"].as_str()?;
    let available = value["available"].as_bool()?;
    let gpus = value["gpus"]
        .as_array()?
        .iter()
        .filter_map(|gpu| {
            let backend = gpu["backend"].as_str()?;
            (GPU_BACKENDS.contains(&backend) || METAL_BACKENDS.contains(&backend)).then_some(())?;
            Some(Gpu {
                backend: backend.to_owned(),
                name: gpu["name"].as_str()?.to_owned(),
            })
        })
        .collect();
    Some(CyclesDeviceProbe {
        available,
        version: Some(version.to_owned()),
        gpus,
        render_passes: value["renderPasses"] == true,
        reason: (!available).then_some("这个 Blender 版本没有可用的 Cycles。"),
    })
}

pub fn cycles_device_report(output: &[u8]) -> CyclesDeviceProbe {
    decode(&String::from_utf8_lossy(output))
        .unwrap_or_else(|| CyclesDeviceProbe::failure(NO_PROBE_DATA))
}
