//! One optimistic transaction per agent call. Only existing keys may be edited.
use super::{
    project_history, registered_scene,
    scene_state::{read, State},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs::File, io::BufReader, path::PathBuf};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(clap::Args)]
pub struct Edit {
    /// 相机轨道名 view，等价于 --kind camera --target view
    #[arg(long, conflicts_with_all=["kind","target"])]
    camera: Option<String>,
    #[arg(long, requires = "target")]
    kind: Option<String>,
    #[arg(long, requires = "kind")]
    target: Option<String>,
    #[arg(long)]
    frame: Option<u32>,
    /// 相机视场角（度）
    #[arg(long, conflicts_with_all=["field","set"],allow_negative_numbers=true)]
    fov: Option<f64>,
    /// 通道名或从零开始的下标
    #[arg(long, visible_alias = "channel", requires = "set")]
    field: Option<String>,
    #[arg(long, requires = "field", allow_negative_numbers = true)]
    set: Option<f64>,
    /// JSON 数组，每项包含 kind,target,frame,field,value。- 读标准输入
    #[arg(long,conflicts_with_all=["camera","kind","target","frame","fov","field","set"])]
    from: Option<PathBuf>,
    /// 默认使用刚读取的修订。指定后同时检查调用者的预期修订
    #[arg(long)]
    if_revision: Option<u64>,
    /// 始终自动复核
    #[arg(long)]
    verify: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    kind: String,
    target: String,
    frame: u32,
    field: String,
    value: f64,
}
#[derive(Serialize, Ord, PartialOrd, Eq, PartialEq)]
struct Address {
    kind: String,
    target: String,
    frame: u32,
}
type Plan = BTreeMap<Address, BTreeMap<usize, f64>>;
const USAGE:&str="用 animation edit --camera view --frame N --fov DEGREES，或 --kind KIND --target NAME --frame N --field FIELD --set VALUE，批量用 --from FILE";
fn usage(msg: &str) -> super::Error {
    super::Error::new("usage", msg.to_owned())
}
fn changes(args: Edit) -> Result<Vec<Change>> {
    if let Some(input) = args.from {
        return if input.as_os_str() == "-" {
            Ok(serde_json::from_reader(std::io::stdin().lock())?)
        } else {
            Ok(serde_json::from_reader(BufReader::new(File::open(input)?))?)
        };
    }
    let (kind, target) = match (args.camera, args.kind, args.target) {
        (Some(name), None, None) => ("camera".into(), name),
        (None, Some(kind), Some(name)) => (kind, name),
        _ => return Err(usage(USAGE).into()),
    };
    let (field, value) = match (args.fov, args.field, args.set) {
        (Some(v), None, None) if kind == "camera" => ("fov".into(), v),
        (None, Some(f), Some(v)) => (f, v),
        _ => return Err(usage(USAGE).into()),
    };
    Ok(vec![Change {
        kind,
        target,
        frame: args.frame.ok_or_else(|| usage(USAGE))?,
        field,
        value,
    }])
}
fn names(kind: &str) -> &'static [&'static str] {
    match kind {
        "camera" => &[
            "eyeX",
            "eyeY",
            "eyeZ",
            "targetX",
            "targetY",
            "targetZ",
            "upX",
            "upY",
            "upZ",
            "fov",
            "orthoHeight",
            "orthographic",
        ],
        "object" => &["x", "y", "z", "rx", "ry", "rz", "sx", "sy", "sz"],
        "bone" => &["x", "y", "z", "rx", "ry", "rz"],
        "ik" => &["x", "y", "z"],
        "light" => &["x", "y", "z", "intensity"],
        "material" => &["roughness", "metalness"],
        "opacity" | "shape" => &["weight"],
        _ => &[],
    }
}
pub fn field_help() -> String {
    [
        "camera", "object", "bone", "ik", "light", "material", "opacity", "shape",
    ]
    .map(|k| format!("{k} {}", names(k).join(",")))
    .join("\n")
}

pub fn channel_index(kind: &str, field: &str) -> Result<usize> {
    let fields = names(kind);
    if fields.is_empty() {
        return Err(usage("可用 --kind camera,object,bone,ik,light,material,opacity,shape").into());
    }
    if let Some(index) = field
        .parse::<usize>()
        .ok()
        .filter(|n| *n < fields.len())
        .or_else(|| fields.iter().position(|f| f.eq_ignore_ascii_case(field)))
    {
        return Ok(index);
    }
    let hint = match (kind, field.to_ascii_lowercase().as_str()) {
        ("camera", "fieldofview" | "viewangle" | "视场角") => "请改用 --field fov",
        ("material", "metallic") => "请改用 --field metalness",
        _ => {
            return Err(usage(&format!(
                "轨道 {kind} 不支持 {field}。可用 --field {}",
                fields.join("|")
            ))
            .into())
        }
    };
    Err(usage(hint).into())
}
fn plan(items: Vec<Change>) -> Result<Plan> {
    let mut plan = Plan::new();
    if items.is_empty() {
        return Err(usage("批量修改需要非空数组").into());
    }
    for Change {
        kind,
        target,
        frame,
        field,
        value,
    } in items
    {
        let index = channel_index(&kind, &field)?;
        if !value.is_finite() {
            return Err(usage("需要有限数值").into());
        }
        if kind == "camera" && index == 9 && !(5.0..=120.).contains(&value) {
            return Err(usage("视场角超出范围，请用 --fov 5 到 120 度").into());
        }
        if plan
            .entry(Address {
                kind,
                target,
                frame,
            })
            .or_default()
            .insert(index, value)
            .is_some()
        {
            return Err(usage("同一帧同一通道只能指定一次").into());
        }
    }
    Ok(plan)
}

// Build the expected post-edit state from the exact, unsampled keys. The
// patch deliberately omits metadata such as interpolation and curve handles.
fn prepare(plan: &Plan, expected: &mut State) -> Result<(Value, Vec<Value>)> {
    let mut grouped = BTreeMap::new();
    let mut receipts = Vec::new();
    for ((address, fields), row) in plan.iter().zip(&mut expected.keys) {
        let Address {
            kind,
            target,
            frame,
        } = address;
        let row=row.as_mut().filter(|k|k.key["frame"]==*frame)
            .ok_or_else(||super::Error::new("not_found",format!("{kind} {target} 第 {frame} 帧无原始关键帧，请用 animation inspect 核对轨道，新增帧用 animation patch")))?;
        if row.locked {
            return Err(super::Error::new("locked", format!("轨道 {target} 已锁定")).into());
        }
        let values = row.key["values"].as_array_mut().ok_or("原帧缺少通道")?;
        for (&index, &value) in fields {
            let slot = values
                .get_mut(index)
                .filter(|v| v.is_number())
                .ok_or("原帧没有此通道")?;
            receipts.push(json!({"before":slot,"after":value}));
            *slot = json!(value);
        }
        grouped
            .entry((kind, target))
            .or_insert_with(Vec::new)
            .push(json!({"frame":frame,"values":values}));
    }
    let patch = grouped
        .into_iter()
        .map(|((kind, target), keys)| json!({"kind":kind,"target":target,"keys":keys}))
        .collect();
    Ok((Value::Array(patch), receipts))
}

fn verify(expected: &State, actual: &State, saved: u64) -> Result<()> {
    if expected.revision.checked_add(1) != Some(saved) || actual.revision != saved {
        return Err("复核时修订号不一致".into());
    }
    if expected.sections != actual.sections {
        return Err("目标帧以外的工程内容发生变化".into());
    }
    for (a, b) in expected.keys.iter().zip(&actual.keys) {
        let (Some(a), Some(b)) = (a, b) else {
            return Err("目标帧丢失".into());
        };
        // Workbench JSON writes integral floats such as 42.0 as 42.
        let mut key = a.key.clone();
        let fields = key["values"].take();
        key["values"] = b.key["values"].clone();
        let numbers = |v: &Value| {
            v.as_array()
                .and_then(|xs| xs.iter().map(Value::as_f64).collect::<Option<Vec<_>>>())
        };
        if key != b.key || a.locked != b.locked || numbers(&fields) != numbers(&b.key["values"]) {
            return Err("原帧通道或插值信息不符".into());
        }
    }
    Ok(())
}

pub fn run(project: Option<&str>, configured: Option<PathBuf>, args: Edit) -> Result<Value> {
    let guard = args.if_revision;
    let plan = plan(changes(args)?)?;
    let selection: Vec<_> = plan.keys().collect();
    let (service, id, _) = registered_scene::desktop_workbench(project, configured)?;
    let mut expected = read(&service, &id, &selection)?;
    if guard.is_some_and(|n| n != expected.revision) {
        return Err(project_history::conflict(expected.revision).into());
    }
    let (patch, mut changes) = prepare(&plan, &mut expected)?;
    let body =
        json!({"revision":expected.revision,"operations":[{"op":"animationPatch","patch":patch}]});
    let result = service.post(
        &format!("/api/projects/{id}/paint/commands?receipt=1"),
        body.as_object().unwrap().clone(),
    )?;
    let saved = result["revision"]
        .as_u64()
        .ok_or("已提交但未收到修订号，请核对工程，勿直接重试")?;
    read(&service, &id, &selection)
        .and_then(|actual| verify(&expected, &actual, saved))
        .map_err(|e| format!("已提交修订 {saved}，复核失败，请核对工程后再操作。{e}"))?;
    let mut result = if changes.len() == 1 {
        changes.pop().unwrap()
    } else {
        json!({"changes":changes.len(),"keys":plan.len()})
    };
    result["revision"] = json!(saved);
    result["verified"] = json!(true);
    result["othersUnchanged"] = json!(true);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn item(field: &str, value: f64) -> Change {
        Change {
            kind: "camera".into(),
            target: "view".into(),
            frame: 8,
            field: field.into(),
            value,
        }
    }
    fn state() -> State {
        serde_json::from_value(json!({"project":"x","revision":3,"sections":{"tracks":"hash"},"keys":[{"locked":false,"key":{
            "frame":8,"interpolation":"linear","values":[1,2,3,0,0,0,0,1,0,40,4,0]
        }}]})).unwrap()
    }
    #[test]
    fn merge_fields_reject_duplicates_and_invalid_targets() {
        assert!(plan(vec![item("fov", 42.), item("9", 43.)]).is_err());
        assert!(plan(vec![item("fov", 121.)]).is_err());
        assert!(plan(vec![item("unknown", 1.)]).is_err());
        let p = plan(vec![item("fov", 42.), item("eyeX", 2.)]).unwrap();
        let mut s = state();
        let (patch, receipts) = prepare(&p, &mut s).unwrap();
        assert_eq!(patch[0]["keys"].as_array().unwrap().len(), 1);
        assert_eq!(receipts.len(), 2);
        assert_eq!(patch[0]["keys"][0]["values"][9], 42.);
        s.keys[0].as_mut().unwrap().locked = true;
        assert!(prepare(&p, &mut s).is_err());
        s.keys[0] = None;
        assert!(prepare(&p, &mut s).is_err());
    }
    #[test]
    fn confirm_entire_key_and_unrelated_state() {
        let mut expected = state();
        prepare(&plan(vec![item("fov", 42.)]).unwrap(), &mut expected).unwrap();
        let mut actual = state();
        actual.revision = 4;
        actual.keys[0].as_mut().unwrap().key["values"][9] = json!(42);
        verify(&expected, &actual, 4).unwrap();
        assert!(verify(&expected, &actual, 5).is_err());
        actual.sections.clear();
        assert!(verify(&expected, &actual, 4).is_err());
        actual.sections = expected.sections.clone();
        actual.keys[0].as_mut().unwrap().key["values"][1] = json!(3);
        assert!(verify(&expected, &actual, 4).is_err());
        actual.keys[0].as_mut().unwrap().key["values"][1] = json!(2);
        actual.keys[0].as_mut().unwrap().key["interpolation"] = json!("step");
        assert!(verify(&expected, &actual, 4).is_err());
    }
}
