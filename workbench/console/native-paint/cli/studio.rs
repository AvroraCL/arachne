//! One scene recipe, one project edit, then an independently recoverable render.
use super::{draw, local_workbench::Workbench, registered_scene, render_cli, Error};
use clap::{Args, Subcommand};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{fs, path::PathBuf};
use uuid::Uuid;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Subcommand)]
pub enum Studio {
    /// 一页速查与完整 JSON 示例，无需工作台
    Guide,
    /// 离线 JSON 参数、坐标与范围。schema example > plan.json 可直接运行
    Schema {
        #[arg(default_value="plan", value_parser=["plan","parts","draw","camera","lighting","render","mesh","example","all"])]
        topic: String,
    },
    /// 查询网格编号、材质、相机、灯光、主体与全场包围盒
    Inspect,
    /// 从 JSON 设置相机（eye、target 必填，Y 向上）
    Camera {
        #[arg(long)]
        from: PathBuf,
        #[command(flatten)]
        edit: Edit,
    },
    /// 布光预设或自定义灯组 JSON
    Lights {
        #[arg(long, conflicts_with = "from", required_unless_present = "from")]
        preset: Option<String>,
        #[arg(long)]
        from: Option<PathBuf>,
        #[command(flatten)]
        edit: Edit,
    },
    /// 按物体编号平滑着色，可指定细分级别
    Shade {
        #[arg(long, value_delimiter = ',', required = true)]
        objects: Vec<u32>,
        #[arg(long,value_parser=["flat","smooth","auto","original"])]
        mode: String,
        #[arg(long, requires = "mode")]
        angle: Option<f64>,
        #[arg(long)]
        subdivision: Option<u8>,
        #[command(flatten)]
        edit: Edit,
    },
    /// 批量应用图层和场景。图层用 replace 指定 ID 或唯一名称可原位返工，见 studio schema draw
    Run(Recipe),
}
#[derive(Args, Default)]
pub struct Edit {
    /// 只校验，不落盘、不排队
    #[arg(long)]
    preview: bool,
    /// 写入时必须指定 inspect 或预览返回的修订号
    #[arg(long)]
    if_revision: Option<u64>,
}
#[derive(Args)]
pub struct Recipe {
    /// 临时替换一个已有参数，例 --set /camera/fov=32。可重复，不改写源文件
    #[arg(long = "set", value_name = "JSON_POINTER=JSON")]
    fixes: Vec<String>,
    /// 用清单里的 parts 新建工程，已有工程只应用图层、场景和出图设置
    #[arg(long,conflicts_with_all=["project","preview","if_revision","render_only"])]
    new: Option<String>,
    /// layout 生成的 UV 区域文件，可在 layers 中引用 region 名
    #[arg(long)]
    regions: Option<PathBuf>,
    #[arg(long)]
    from: PathBuf,
    #[command(flatten)]
    edit: Edit,
    /// 仅按清单 render 出图，不重复应用图层或场景
    #[arg(long, conflicts_with = "preview")]
    render_only: bool,
    /// 等待任务并下载 PNG，指定 .exr 时下载 EXR 成片
    #[arg(long)]
    output: Option<PathBuf>,
    #[arg(long, requires = "output")]
    replace: bool,
    #[arg(long, default_value_t = 600)]
    timeout: u64,
}
#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Plan {
    #[serde(default)]
    parts: Vec<arachne_paint::part_scene::Part>,
    camera: Option<Value>,
    lighting: Option<Value>,
    appearance: Option<Value>,
    #[serde(default)]
    shading: Vec<Shading>,
    slot: Option<String>,
    #[serde(default)]
    layers: Vec<Value>,
    #[serde(default)]
    slots: Vec<SlotPlan>,
    render: Option<Value>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SlotPlan {
    slot: String,
    regions: Option<std::collections::BTreeMap<String, super::regions::Bounds>>,
    layers: Vec<Value>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Shading {
    objects: Vec<u32>,
    mode: String,
    angle: Option<f64>,
    subdivision: Option<u8>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Fill {
    name: String,
    color: Option<String>,
    roughness: Option<f64>,
    metallic: Option<f64>,
    #[serde(rename = "edgeWidth")]
    edge_width: Option<f64>,
}

fn defaults(value: Value, mut base: Value) -> Result<Value> {
    let Value::Object(fields) = value else {
        return Err("需要 JSON 对象".into());
    };
    base.as_object_mut().unwrap().extend(fields);
    Ok(base)
}
fn layer(mut item: Value, slot: &str, regions: Option<&super::regions::Regions>) -> Result<Value> {
    let target = item.as_object_mut().and_then(|obj| obj.remove("replace"));
    let mut op = compile_layer(item, slot, regions)?;
    if let Some(selector) = target {
        let fields = selector
            .as_object()
            .ok_or("replace 需要 id 或唯一的 name")?;
        if fields.len() != 1
            || !["id", "name"]
                .iter()
                .any(|&k| selector[k].as_str().is_some_and(|s| !s.trim().is_empty()))
        {
            return Err("replace 需要 id 或唯一的 name，二选一".into());
        }
        op["replace"] = selector;
    }
    Ok(op)
}

fn compile_layer(
    mut item: Value,
    slot: &str,
    regions: Option<&super::regions::Regions>,
) -> Result<Value> {
    if let Some(fill) = item.get_mut("fill") {
        let f: Fill = serde_json::from_value(fill.take())?;
        if item.as_object().unwrap().len() != 1 {
            return Err("fill 不能与图形参数混用".into());
        }
        let mut patch = draw::fill_patch(&f.name, f.color.as_deref(), f.roughness, f.metallic)?;
        patch.as_object_mut().unwrap().remove("maskBase");
        patch.as_object_mut().unwrap().remove("maskEnabled");
        super::coatings::edge_wear(&mut patch, f.edge_width)?;
        return Ok(
            json!({"op":"textureSet","name":slot,"edit":{"op":"add","kind":"fill","patch":patch}}),
        );
    }
    Ok(draw::operation(item, slot, regions, None, None)?.0)
}
// Long, narrow reflections define polished metal. The low ambient fill keeps
// a dark band between highlights. These are editable workbench area lights.
fn metal_rig() -> Value {
    json!({"preset":"custom","environmentColor":"#BCC6D0","environmentStrength":0.44,"lights":[
        {"id":"key","name":"左前柔光箱","kind":"area","enabled":true,"position":[-1.1,0.45,1.55],"width":1.4,"height":1.2,"intensity":15,"color":"#FFF5E9"},
        {"id":"strip","name":"右侧条形灯","kind":"area","enabled":true,"position":[1.40,0.62,0.94],"width":0.38,"height":1.45,"intensity":9,"color":"#E1EDFF"},
        {"id":"rim","name":"后沿轮廓灯","kind":"area","enabled":true,"position":[-0.55,1.7,-0.55],"width":1.7,"height":0.4,"intensity":11,"color":"#EFF6FF"},
        {"id":"fill","name":"正面补光","kind":"area","enabled":true,"position":[0.35,-0.25,1.65],"width":1.25,"height":0.82,"intensity":5,"color":"#FFFAF5"}
    ]})
}
// JSON Pointer addresses existing fields only. A repair must never silently
// change the input recipe or add a misspelled setting.
fn patch(input: &mut Value, fix: &str, new: bool, render_only: bool) -> Result<()> {
    let (path, literal) = fix.split_once('=').ok_or("--set 需要 /路径=JSON值")?;
    let root = path.split('/').nth(1).ok_or("参数路径必须以 / 开头")?;
    if !path.starts_with('/') || (render_only && root != "render") || (!new && root == "parts") {
        return Err(format!("本次操作无法修改 {path}").into());
    }
    let target = input
        .pointer_mut(path)
        .ok_or_else(|| format!("清单中没有参数 {path}"))?;
    *target = serde_json::from_str(literal)
        .map_err(|e| format!("{path} 需要 JSON 值，字符串带双引号。{e}"))?;
    Ok(())
}

// Warn about repeated artwork, but allow deliberate offset shadows.
fn overlapping_labels(ops: &[Value]) -> Vec<String> {
    let mut warnings = Vec::new();
    for (i, op) in ops
        .iter()
        .enumerate()
        .filter(|(_, o)| o["op"] == "fittedText")
    {
        let a = &op["placement"];
        for (j, prev) in ops[..i].iter().enumerate() {
            if prev["op"] != "fittedText" || prev["text"]["content"] != op["text"]["content"] {
                continue;
            }
            let b = &prev["placement"];
            let overlap = ["x", "y"].iter().enumerate().all(|(k, &key)| {
                let delta = (a[key].as_f64().unwrap() - b[key].as_f64().unwrap()).abs();
                delta
                    < 0.25
                        * a["fit"][k]
                            .as_f64()
                            .unwrap()
                            .min(b["fit"][k].as_f64().unwrap())
            });
            if overlap {
                warnings.push(format!(
                    "layers[{j}] 和 layers[{i}] 文字相同且位置接近，请检查重影"
                ));
                break;
            }
        }
    }
    warnings
}

impl Plan {
    fn compile(
        self,
        render_only: bool,
        regions: Option<&super::regions::Regions>,
    ) -> Result<(Value, Vec<String>)> {
        let mut warnings = vec![];
        let render = self
            .render
            .map(|v| {
                defaults(
                    v,
                    json!({"width":1200,"height":900,"samples":64,"oidn":true}),
                )
            })
            .transpose()?;
        let mut ops = vec![];
        if !render_only {
            if self.layers.len() > 512 || self.slots.len() > 128 {
                return Err("最多 128 个材质槽，每批最多 512 层".into());
            }
            let scene_count = self.shading.len()
                + usize::from(self.camera.is_some())
                + usize::from(self.lighting.is_some())
                + usize::from(self.appearance.is_some());
            if scene_count > 128 {
                return Err("每批最多 128 条场景设置".into());
            }
            if !self.slots.is_empty()
                && (self.slot.is_some() || !self.layers.is_empty() || regions.is_some())
            {
                return Err("slots 请单独使用，不要混用 slot、layers 或 --regions".into());
            }
            let mut seen = std::collections::HashSet::new();
            for (j, group) in self.slots.into_iter().enumerate() {
                let slot = group.slot;
                if slot.trim().is_empty() || !seen.insert(slot.clone()) {
                    return Err(format!("slots[{j}].slot 材质槽为空或重复 {slot}").into());
                }
                if !(1..=512).contains(&group.layers.len()) || ops.len() + group.layers.len() > 512
                {
                    return Err(format!("slots[{j}].layers 每槽 1–512 层，合计最多 512 层").into());
                }
                let local = group.regions.map(|regions| super::regions::Regions {
                    material: slot.clone(),
                    regions,
                });
                if let Some(r) = &local {
                    r.validate()
                        .map_err(|e| format!("slots[{j}].regions {e}"))?;
                }
                let start = ops.len();
                for (i, item) in group.layers.into_iter().enumerate() {
                    ops.push(
                        layer(item, &slot, local.as_ref())
                            .map_err(|e| format!("slots[{j}].layers[{i}] {e}"))?,
                    );
                }
                warnings.extend(
                    overlapping_labels(&ops[start..])
                        .into_iter()
                        .map(|w| format!("slots[{j}] {w}")),
                );
            }
            if !self.layers.is_empty() {
                let slot = self
                    .slot
                    .as_deref()
                    .filter(|v| !v.trim().is_empty())
                    .ok_or("layers 需要 slot 材质槽名称")?;
                if regions.is_some_and(|r| r.material != slot) {
                    return Err("--regions 与 slot 材质槽不一致".into());
                }
                for (i, item) in self.layers.into_iter().enumerate() {
                    ops.push(layer(item, slot, regions).map_err(|e| format!("layers[{i}] {e}"))?);
                }
                warnings = overlapping_labels(&ops);
            }
            if let Some(cam) = self.camera {
                let camera = defaults(
                    cam,
                    json!({"projection":"perspective","up":[0,1,0],"fov":38,"orthoHeight":1}),
                )?;
                ops.push(json!({"op":"renderCamera","camera":camera}));
            }
            if let Some(light) = self.lighting {
                let light = if light == "metal" {
                    metal_rig()
                } else if light.is_string() {
                    json!({"preset":light})
                } else {
                    light
                };
                let lighting = defaults(
                    light,
                    json!({"preset":"custom","lightStrength":1,"environmentStrength":1,"environmentColor":"#777777","rotation":0}),
                )?;
                ops.push(json!({"op":"renderLighting","lighting":lighting}));
            }
            if let Some(v) = self.appearance {
                let appearance = defaults(
                    v,
                    json!({"viewTransform":"AgX","look":"None","exposure":0,"gamma":1}),
                )?;
                ops.push(json!({"op":"renderAppearance","appearance":appearance}));
            }
            for (i, s) in self.shading.into_iter().enumerate() {
                if s.objects.is_empty()
                    || !matches!(s.mode.as_str(), "original" | "flat" | "smooth" | "auto")
                    || s.angle
                        .is_some_and(|n| s.mode != "auto" || !(0.0..=180.).contains(&n))
                    || s.subdivision.is_some_and(|n| n > 3)
                {
                    return Err(format!(
                        "shading[{i}] 请检查物体、模式、自动平滑角度和细分级别 0–3"
                    )
                    .into());
                }
                let mut op = json!({"op":"shadeObjects","objects":s.objects,"mode":s.mode});
                if let Some(a) = s.angle {
                    op["angle"] = json!(a)
                }
                if let Some(n) = s.subdivision {
                    op["subdivision"] = json!(n)
                }
                ops.push(op);
            }
        }
        if ops.is_empty() && render.is_none() {
            return Err("清单没有操作，请检查 render 或去掉 --render-only".into());
        }
        Ok((json!({"operations":ops,"render":render}), warnings))
    }
}

fn read(file: PathBuf) -> Result<Value> {
    Ok(serde_json::from_slice(&fs::read(file)?)?)
}

pub fn run(project: Option<&str>, data: Option<PathBuf>, cmd: Studio) -> Result<Value> {
    let mut new = None;
    let mut regions = None;
    let mut plan = Plan::default();
    let mut render_only = false;
    let mut output = None;
    let mut replace = false;
    let mut timeout = 600;
    let edit = match cmd {
        Studio::Guide => return Ok(json!({"guide":include_str!("studio-guide.md")})),
        Studio::Schema { topic } => {
            let mut reference: Value = serde_json::from_str(include_str!("studio-schema.json"))?;
            reference["plan"]["limits"]["layersPerSlotIncludingExisting"] = json!(arachne_paint::material_layer_budget());
            if topic == "all" {
                return Ok(reference);
            }
            return reference
                .get_mut(&topic)
                .map(Value::take)
                .ok_or_else(|| "缺少参数说明".into());
        }
        Studio::Inspect => {
            let (service, id, dir) = registered_scene::desktop_workbench(project, data)?;
            let mut result = service.request(&format!("/api/projects/{id}/paint/studio"), None)?;
            if result.get("follow").is_none() {
                result["follow"] = json!({"mode":"online","service":service.base,"project":id,
                    "hint":"此工作台版本未提供窗口订阅信息。"});
            }
            result["follow"]["dataDir"] = json!(dir);
            return Ok(result);
        }
        Studio::Camera { from, edit } => {
            plan.camera = Some(read(from)?);
            edit
        }
        Studio::Lights { preset, from, edit } => {
            plan.lighting = Some(if let Some(file) = from {
                read(file)?
            } else {
                json!(preset)
            });
            edit
        }
        Studio::Shade {
            objects,
            mode,
            angle,
            subdivision,
            edit,
        } => {
            plan.shading.push(Shading {
                objects,
                mode,
                angle,
                subdivision,
            });
            edit
        }
        Studio::Run(args) => {
            let mut input = read(args.from)?;
            for fix in &args.fixes {
                patch(&mut input, fix, args.new.is_some(), args.render_only)?;
            }
            plan = serde_json::from_value(input)?;
            new = args.new;
            render_only = args.render_only;
            if !render_only {
                regions = args
                    .regions
                    .as_deref()
                    .map(super::regions::Regions::load)
                    .transpose()?;
            }
            output = args.output;
            replace = args.replace;
            timeout = args.timeout;
            args.edit
        }
    };
    let parts = std::mem::take(&mut plan.parts);
    let (mut body, warnings) = plan.compile(render_only, regions.as_ref())?;
    if let Some(out) = &output {
        if body["render"].is_null() {
            return Err("--output 需要 render 设置".into());
        }
        if !replace && out.try_exists()? {
            return Err(super::output_exists(out).into());
        }
        if !out
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(std::path::Path::new("."))
            .is_dir()
        {
            return Err("输出目录不存在".into());
        }
    }
    let creating = new.is_some();
    if creating
        && body["operations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|op| op.get("replace").is_some())
    {
        return Err("replace 只适用于已有工程，请使用 --project".into());
    }
    let (service, id, rev) = if let Some(name) = new {
        let (path, _) = super::location(None, data, true)?;
        let super::Access::Desktop(lock) = super::access(&path.canonicalize()?)? else {
            return Err("请先启动工作台".into());
        };
        let service = Workbench::from_url(&lock.url)?;
        let doc = super::scene::create_studio(&service, name, parts)?;
        (
            service,
            doc["id"].as_str().ok_or("创建失败")?.to_owned(),
            doc["revision"].as_u64().ok_or("缺少修订号")?,
        )
    } else {
        let (service, id, _) = registered_scene::desktop_workbench(project, data)?;
        let rev = match edit.if_revision {
            Some(r) => r,
            None if edit.preview => registered_scene::desktop_revision(&service, &id)?,
            None => {
                return Err(Error::new("usage", "请先 --preview，再用 --if-revision N 提交").into())
            }
        };
        (service, id, rev)
    };
    body["revision"] = json!(rev);
    body["preview"] = json!(edit.preview);
    let should_render = !body["render"].is_null();
    let mut result = service
        .post(
            &format!("/api/projects/{id}/paint/studio"),
            body.as_object_mut().map(std::mem::take).unwrap(),
        )
        .map_err(|err| {
            let mut e = super::scene_error(err);
            if creating {
                let resume = format!("studio run --project {id} --from PLAN --if-revision {rev}");
                e.details = Some(json!({"project":id,"revision":rev,"resume":resume}));
            }
            e
        })?;
    if !warnings.is_empty() {
        result["warnings"] = json!(warnings);
    }
    if !edit.preview && should_render {
        let revision = result["revision"].as_u64().ok_or("工作台未返回修订号")?;
        let mut job_id = None;
        let rendered = render(
            &service,
            &id,
            revision,
            result
                .as_object_mut()
                .unwrap()
                .remove("settings")
                .ok_or("缺少渲染设置")?,
            &mut job_id,
            output,
            replace,
            timeout,
        );
        result["job"] = rendered.map_err(|err| {
            let mut e = Error::new(
                "studio_render",
                format!("工程 {id} r{revision}，请勿重复提交图层。{err}"),
            );
            let retry = format!(
                "studio run --project {id} --render-only --if-revision {revision} --from PLAN"
            );
            let resume = job_id
                .as_ref()
                .map(|job| format!("render status --project {id} --job {job} --wait"))
                .unwrap_or_else(|| retry.clone());
            e.details = Some(json!({"project":id,"revision":revision,"job":job_id,
                "committed":result["committed"],"resume":resume,"retry":retry}));
            e
        })?;
    }
    Ok(result)
}
fn render(
    service: &Workbench,
    id: &str,
    revision: u64,
    settings: Value,
    job_id: &mut Option<String>,
    output: Option<PathBuf>,
    replace: bool,
    timeout: u64,
) -> Result<Value> {
    let body = json!({"revision":revision,"settings":settings,"requestId":Uuid::new_v4().to_string(),"useProjectCamera":false});
    let job = service.post(
        &format!("/api/projects/{id}/paint/render"),
        body.as_object().unwrap().clone(),
    )?;
    let key = job["id"].as_str().ok_or("出图接口未返回任务 ID")?;
    *job_id = Some(key.to_owned());
    let mut receipt = json!({"id":key,"status":job["status"]});
    if let Some(out) = output {
        let job = render_cli::wait_for_job(service, id, key, timeout.min(86400))?;
        let (_, digest) = render_cli::download_job_output(service, id, &job, &out, replace)?;
        receipt["status"] = job["status"].clone();
        receipt["output"] = json!(out);
        receipt["sha256"] = json!(digest);
    }
    Ok(receipt)
}
