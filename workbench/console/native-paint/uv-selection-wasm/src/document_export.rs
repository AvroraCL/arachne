//! Prepare document export and proof layouts for the native worker.

use super::document::document_thumbnail_dimensions;
use super::icc_upload::{output_mode, UPLOAD_LIMIT};
use super::material_graph::working_space_label;
use super::render_output::exr_space;
use super::working_colors::exr_source;
use serde::Deserialize;
use serde_json::{json, Map, Value};

const INVALID: &str = "不支持的属性";
const INVALID_EXR: &str = "请选择单个场景线性 EXR 空间和有效浮点位深";
const INVALID_ICC: &str = "ICC 文件或渲染意图无效";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    source: String,
    width: u32,
    height: u32,
    settings: Map<String, Value>,
    icc_length: Option<u64>,
}

fn fields<'a>(value: &'a Value, keys: &[&str]) -> Result<&'a Map<String, Value>, &'static str> {
    value
        .as_object()
        .filter(|fields| fields.keys().all(|key| keys.contains(&key.as_str())))
        .ok_or(INVALID)
}

pub(super) fn plan(input: &[u8], header: &[u8]) -> Value {
    match serde_json::from_slice::<Request>(input)
        .map_err(|_| INVALID)
        .and_then(|request| prepare(request, header))
    {
        Ok(request) => request,
        Err(error) => json!({"error":error}),
    }
}

fn prepare(request: Request, header: &[u8]) -> Result<Value, &'static str> {
    let settings = &request.settings;
    let output_space = settings.get("outputSpace");
    let output_profile = settings.get("outputProfile");
    let proof = settings.get("proof");
    if let Some(exr) = settings.get("exr") {
        let exr = fields(exr, &["space", "bitDepth"])?;
        if request.source == "linear"
            || output_space.is_some()
            || output_profile.is_some()
            || proof.is_some()
        {
            return Err(INVALID_EXR);
        }
        let space = exr
            .get("space")
            .and_then(Value::as_str)
            .ok_or(INVALID_EXR)?;
        let spec = exr_space(space).ok_or(INVALID_EXR)?;
        let bits = exr
            .get("bitDepth")
            .and_then(Value::as_u64)
            .filter(|&bits| matches!(bits, 16 | 32))
            .ok_or(INVALID_EXR)?;
        let mut export = exr_source(&request.source, space);
        export["space"] = json!(space);
        export["bitDepth"] = json!(bits);
        export["primaries"] = json!(spec.primaries);
        if let Some(matrix) = spec.matrix {
            export["targetMatrix"] = json!(matrix);
        }
        return Ok(json!({"exportDocument":true,"exportExr":export}));
    }
    if proof.is_some() && output_profile.is_none() {
        return Err("请选择校样的目标 ICC");
    }
    let mut png = json!({"imagePng":true,"exportDocument":true});
    if let Some(output_space) = output_space {
        let space = output_space
            .as_str()
            .filter(|space| working_space_label(space).is_some())
            .ok_or("请选择有效的 PNG 输出颜色空间")?;
        if (request.source == "linear") != (space == "linear") {
            return Err("数据贴图须保留原始通道数值");
        }
        png["exportColorSpace"] = json!(space);
    }
    if let Some(output_profile) = output_profile {
        if output_space.is_some() || request.source == "linear" {
            return Err("请选择单个颜色转换目标，数据贴图须保留原始数值");
        }
        let profile = fields(output_profile, &["data", "intent", "blackPoint"])?;
        if profile
            .get("data")
            .and_then(Value::as_u64)
            .is_none_or(|length| length > (UPLOAD_LIMIT.div_ceil(3) * 4) as u64)
        {
            return Err(INVALID_ICC);
        }
        let intent = profile
            .get("intent")
            .and_then(Value::as_str)
            .filter(|intent| {
                matches!(
                    *intent,
                    "perceptual" | "relative" | "saturation" | "absolute"
                )
            })
            .ok_or(INVALID_ICC)?;
        let black_point = match profile.get("blackPoint") {
            None => false,
            Some(value) => value
                .as_bool()
                .filter(|&point| !point || intent != "absolute")
                .ok_or(INVALID_ICC)?,
        };
        let Some(length) = request.icc_length else {
            return Ok(json!({"profilePending":true}));
        };
        let mode = output_mode(header, length)?;
        let mut options = if let Some(proof) = proof {
            proof_plan(&request, proof, mode)?
        } else if matches!(mode, "CMYK" | "LAB") {
            json!({"exportDocument":true,"imageTiff":true})
        } else {
            png
        };
        options["exportProfile"] = json!({"mode":mode,"intent":intent});
        if black_point {
            options["exportProfile"]["blackPoint"] = json!(true);
        }
        return Ok(options);
    }
    Ok(png)
}

fn proof_plan(request: &Request, value: &Value, mode: &str) -> Result<Value, &'static str> {
    let proof = fields(value, &["space", "paper", "plate", "inkLimit", "point"])?;
    let space = proof
        .get("space")
        .and_then(Value::as_str)
        .filter(|space| matches!(*space, "srgb" | "display-p3"));
    let paper = proof
        .get("paper")
        .and_then(Value::as_bool)
        .filter(|&paper| !paper || mode == "CMYK");
    let (Some(space), Some(paper)) = (space, paper) else {
        return Err("校样显示设置无效");
    };
    let plate = match proof.get("plate") {
        None => None,
        Some(plate) => Some(
            plate
                .as_str()
                .filter(|plate| {
                    mode == "CMYK" && !paper && matches!(*plate, "C" | "M" | "Y" | "K" | "limit")
                })
                .ok_or("请选择有效的 CMYK 分色版")?,
        ),
    };
    let ink_limit = proof.get("inkLimit");
    if if plate == Some("limit") {
        ink_limit
            .and_then(Value::as_f64)
            .is_none_or(|value| !(0.0..=400.0).contains(&value))
    } else {
        ink_limit.is_some()
    } {
        return Err("总墨量警戒线须在 0–400% 之间");
    }
    if let Some(point) = proof.get("point") {
        let point = point.as_array().and_then(|point| {
            let [x, y] = point.as_slice() else {
                return None;
            };
            Some([x.as_u64()?, y.as_u64()?])
        });
        if mode != "CMYK"
            || point.is_none_or(|[x, y]| {
                x >= u64::from(request.width) || y >= u64::from(request.height)
            })
        {
            return Err("请选择图像范围内的 CMYK 取样点");
        }
        return Ok(json!({"imageProof":{"point":point},"imageViewSize":[1,1]}));
    }
    let mut image_proof = json!({"space":space,"paper":paper});
    if let Some(plate) = plate {
        image_proof["plate"] = json!(plate);
    }
    if let Some(ink_limit) = ink_limit {
        image_proof["inkLimit"] = ink_limit.clone();
    }
    let mut size = [0.0; 2];
    document_thumbnail_dimensions(
        &mut size,
        f64::from(request.width),
        f64::from(request.height),
        512.0,
    );
    Ok(json!({"imagePng":true,"imageProof":image_proof,"imageViewSize":size}))
}
