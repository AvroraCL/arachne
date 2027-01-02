//! File-based model authoring. Publish through the same registration and ZIP writer as the desktop.
use super::local_workbench;
use arachne_paint::part_scene::{self, Material, Part, Shape};
use clap::{Args, Subcommand};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    error::Error,
    fs::{self, File},
    path::{Path, PathBuf},
};
use uuid::Uuid;
type Result<T> = std::result::Result<T, Box<dyn Error>>;
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Scene {
    format: String,
    name: String,
    revision: u64,
    parts: Vec<Part>,
}
const FORMAT: &str = "arachne-part-scene-v2";
const LEGACY: &str = "arachne-part-scene-v1";
#[derive(Args)]
pub struct Source {
    /// 可继续编辑的建模源稿 JSON 路径
    #[arg(long)]
    pub file: PathBuf,
}
#[derive(Args)]
pub struct Input {
    /// 建模源稿路径。编辑已打开的工程使用 --project
    #[arg(long, conflicts_with = "project")]
    pub file: Option<PathBuf>,
}
#[derive(Args)]
pub struct Create {
    #[command(flatten)]
    pub src: Source,
    #[arg(long)]
    pub name: String,
}
#[derive(Args)]
pub struct Save {
    #[command(flatten)]
    pub src: Input,
    /// 可在工作台打开的工程 ZIP
    #[arg(long)]
    pub output: PathBuf,
    /// 允许替换已有的输出文件
    #[arg(long)]
    pub replace: bool,
}
#[derive(Subcommand)]
pub enum Edit {
    /// 只读检查组装或剖切后的 GLB 材质引用，列出错误节点、图元、槽号和未用材质
    CheckMaterials {
        #[arg(long, conflicts_with = "project")]
        glb: PathBuf,
    },
    /// 只读检查 GLB 的拓扑与 UV：非流形边、开放边界、绕序冲突、退化面、重复面和按材质槽的 UV 重叠
    #[command(after_help = "缺陷进 issues 并以退出码 6 结束；开放边界、UV 重叠和缺 UV 默认只进 warnings。\n--closed 把开放边界升级为缺陷，用于声明为封闭实体的资产（只判边的关联次数，不检查顶点邻域）。\nUV 重叠按材质身份光栅采样并用左上规则处理共享边，--uv-grid 越大越精确，代价按平方增长。")]
    CheckGeometry {
        #[arg(long, conflicts_with = "project")]
        glb: PathBuf,
        /// 声明资产为封闭实体，开放边界边计入 issues
        #[arg(long)]
        closed: bool,
        /// UV 重叠光栅分辨率，默认 512
        #[arg(long, default_value_t = 512, value_parser = clap::value_parser!(u32).range(64..=1024))]
        uv_grid: u32,
    },
    /// 新建部件：用 --name 和 --shape，或用 --from 批量添加 JSON 部件数组
    Add {
        #[command(flatten)]
        src: Source,
        #[arg(long, required_unless_present = "from", conflicts_with = "from")]
        name: Option<String>,
        #[arg(long,requires="name",required_unless_present="from",value_parser=["cube","cylinder","sphere","plane","cone","torus","ring","knob","cyclorama"])]
        shape: Option<String>,
        #[arg(long)]
        from: Option<PathBuf>,
    },
    /// 平移工程中的部件并核对成品，或设置源稿部件的位置、尺寸和 XYZ 欧拉角（度）
    Transform {
        /// 从工程 ZIP 编辑独立副本，和 --output 一起使用
        #[arg(long, requires="output", conflicts_with_all=["project","file"])]
        archive: Option<PathBuf>,
        /// 另存至新 ZIP 并回读验证
        #[arg(long, requires = "archive")]
        output: Option<PathBuf>,
        #[command(flatten)]
        src: Input,
        #[arg(long, required = true)]
        name: Vec<String>,
        #[arg(long,value_parser=vector,allow_hyphen_values=true)]
        position: Option<[f64; 3]>,
        #[arg(long,value_parser=vector,allow_hyphen_values=true)]
        size: Option<[f64; 3]>,
        /// 绝对欧拉角（度），依次绕固定世界 X、Y、Z 轴旋转，例如 90,0,90
        #[arg(long,value_parser=vector,allow_hyphen_values=true)]
        rotation: Option<[f64; 3]>,
        /// 工程中沿参考坐标轴平移（米），省略参考物体时使用世界轴
        #[arg(long,value_parser=vector,allow_hyphen_values=true,conflicts_with_all=["position","rotation","size"])]
        translate: Option<[f64; 3]>,
        /// 绕支点自身的指定轴相对旋转（度）
        #[arg(long, requires="pivot", conflicts_with_all=["translate","position","size","rotation","file"],allow_hyphen_values=true)]
        degrees: Option<f64>,
        #[arg(long,requires_all=["degrees","axis"])]
        pivot: Option<String>,
        #[arg(long,requires="pivot",value_parser=["x","y","z"])]
        axis: Option<String>,
        #[arg(long, requires = "translate")]
        relative_to: Option<String>,
    },
    /// 修改已登记参数部件的尺寸、内孔半径或圆角（米）。工程包始终另存副本。
    Resize {
        #[arg(long, requires="output", conflicts_with="project")]
        archive: Option<PathBuf>,
        #[arg(long, requires="archive")]
        output: Option<PathBuf>,
        #[arg(long)]
        name: String,
        #[arg(long,value_parser=vector)]
        size: Option<[f64;3]>,
        #[arg(long)]
        radius: Option<f64>,
        #[arg(long)]
        bevel: Option<f64>,
    },
    /// 为选中的部件派生材质，只覆盖指定的 PBR 参数
    Material {
        /// 从工程 ZIP 派生材质并另存，核对其他使用者
        #[arg(long, requires_all=["output","make_unique"], conflicts_with_all=["project","file"])]
        archive: Option<PathBuf>,
        #[arg(long, requires = "archive")]
        output: Option<PathBuf>,
        #[command(flatten)]
        src: Input,
        #[arg(long, required = true)]
        name: Vec<String>,
        #[arg(long)]
        make_unique: bool,
        #[arg(long, conflicts_with = "make_unique")]
        material: Option<String>,
        #[arg(long)]
        color: Option<String>,
        #[arg(long)]
        metallic: Option<f64>,
        #[arg(long)]
        roughness: Option<f64>,
    },
    /// 查询源稿或已打开工程中的部件
    List {
        /// 直接读取已有 ZIP，在临时目录还原部件
        #[arg(long, conflicts_with_all=["project","file"])]
        archive: Option<PathBuf>,
        #[command(flatten)]
        src: Input,
    },
}
fn vector(s: &str) -> std::result::Result<[f64; 3], String> {
    let vals = s
        .split(',')
        .map(str::parse::<f64>)
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    vals.try_into().map_err(|_| "需要三个逗号分隔的数值".into())
}
fn lock(file: &Path) -> Result<File> {
    let mut key = file.as_os_str().to_owned();
    key.push(".lock");
    let f = arachne_paint::open_process_lock(Path::new(&key))?;
    f.lock()?;
    Ok(f)
}
fn read(file: &Path) -> Result<Scene> {
    let s: Scene = serde_json::from_reader(File::open(file)?)?;
    if s.format != FORMAT && s.format != LEGACY {
        return Err("无法识别此建模源稿".into());
    }
    part_scene::validate(&s.parts)?;
    Ok(s)
}
fn receipt(s: &Scene, path: &Path) -> Value {
    json!({"project":s.name,"file":path,"revision":s.revision,"partCount":s.parts.len(),
        "follow":{"mode":"file","published":false,"hint":"本地建模源稿不会同步到工作台。保存为 .arcd 后可在工作台打开副本。"}})
}
pub fn create(c: Create) -> Result<Value> {
    if c.name.trim().is_empty() {
        return Err("请输入工程名称".into());
    }
    let _lock = lock(&c.src.file)?;
    if c.src.file.try_exists()? {
        return Err(super::output_exists(&c.src.file).into());
    }
    let s = Scene {
        format: FORMAT.into(),
        name: c.name,
        revision: 0,
        parts: vec![],
    };
    local_workbench::write_json(&c.src.file, &s)?;
    Ok(receipt(&s, &c.src.file))
}
fn target<'a>(s: &'a mut Scene, name: &str) -> Result<&'a mut Part> {
    s.parts
        .iter_mut()
        .find(|p| p.name == name)
        .ok_or_else(|| format!("找不到部件：{name}").into())
}
pub fn edit(cmd: Edit, project: Option<&str>, data: Option<PathBuf>) -> Result<Value> {
    match &cmd {
        Edit::Resize { archive, output, name, size, radius, bevel } => {
            let request = json!({"action":"resize","names":[name],"size":size,"radius":radius,"bevel":bevel});
            return match (archive, output) {
                (Some(input), Some(out)) => super::archive_parts::edit_archive(input, out, request),
                (None, None) => super::registered_scene::edit(project, data, request),
                _ => Err("请同时指定 --archive 和 --output".into()),
            };
        }
        Edit::List {
            archive: Some(input),
            ..
        } => return super::archive_parts::list(input),
        Edit::Transform {
            archive: Some(input),
            output: Some(output),
            translate: Some(delta),
            name,
            relative_to,
            ..
        } => {
            return super::archive_parts::translate(
                input,
                output,
                name,
                *delta,
                relative_to.as_deref(),
            )
        }
        Edit::Transform {
            archive: Some(input),
            output: Some(output),
            degrees: Some(degrees),
            axis,
            pivot,
            name,
            ..
        } => {
            if !degrees.is_finite() {
                return Err("角度须为有限值".into());
            }
            return super::archive_parts::edit_archive(
                input,
                output,
                json!({"action":"rotate","names":name,"axis":axis,"pivot":pivot,"degrees":degrees}),
            );
        }
        Edit::Transform {
            archive: Some(_), ..
        } => return Err("请选择 --translate 或 --pivot --axis --degrees".into()),
        Edit::Material {
            archive: Some(input),
            output: Some(output),
            name,
            color,
            metallic,
            roughness,
            ..
        } => {
            return super::archive_parts::edit_archive(
                input,
                output,
                json!({"action":"material",
                "names":name,"color":color,"metallic":metallic,"roughness":roughness}),
            );
        }
        _ => {}
    }
    let file = match &cmd {
        Edit::Resize { .. } => unreachable!(),
        Edit::CheckGeometry { glb, closed, uv_grid } => {
            return part_scene::check_geometry(glb, *closed, *uv_grid as usize);
        }
        Edit::CheckMaterials { glb } => {
            let report = part_scene::check_materials(glb)?;
            if report["valid"] == false {
                let mut error = super::Error::new("invalid_material_binding", "GLB 网格或材质引用无效，请检查 details.issues");
                error.details = Some(report);
                return Err(error.into());
            }
            return Ok(report);
        }
        Edit::Add { src, .. } => Some(src.file.clone()),
        Edit::Transform { src, .. } | Edit::Material { src, .. } | Edit::List { src, .. } => {
            src.file.clone()
        }
    };
    let Some(file) = file else {
        let request = match cmd {
            Edit::List { .. } => json!({"action":"list"}),
            Edit::Transform {
                name,
                translate: Some(delta),
                relative_to,
                ..
            } => json!({"action":"translate","names":name,"delta":delta,"reference":relative_to}),
            Edit::Transform {
                name,
                pivot,
                axis,
                degrees: Some(degrees),
                ..
            } => {
                if !degrees.is_finite() {
                    return Err("角度须为有限值".into());
                }
                json!({"action":"rotate","names":name,"axis":axis,"pivot":pivot,"degrees":degrees})
            }
            Edit::Material {
                name,
                make_unique: true,
                color,
                metallic,
                roughness,
                ..
            } => {
                json!({"action":"material","names":name,"color":color,"metallic":metallic,"roughness":roughness})
            }
            _ => {
                return Err(
                    "原工程支持 --translate 或材质 --make-unique；绝对变换使用 --file 源稿".into(),
                )
            }
        };
        return super::registered_scene::edit(project, data, request);
    };
    let _lock = lock(&file)?;
    let mut s = read(&file)?;
    match cmd {
        Edit::Resize { .. } | Edit::CheckMaterials { .. } | Edit::CheckGeometry { .. } => {
            unreachable!("read-only GLB checks return before locking")
        }
        Edit::Add {
            from: Some(batch), ..
        } => {
            let p: Vec<Part> = serde_json::from_reader(File::open(batch)?)?;
            if p.is_empty() {
                return Err("批次为空".into());
            }
            s.parts.extend(p)
        }
        Edit::Add {
            name: Some(name),
            shape: Some(shape),
            ..
        } => {
            let shape: Shape = serde_json::from_value(json!(shape))?;
            s.parts.push(Part {
                name,
                shape,
                bevel: None,
                radius: None,
                position: [0.; 3],
                rotation: [0.; 3],
                size: [1.; 3],
                material: Material::default(),
            })
        }
        Edit::Add { .. } => return Err("请输入部件名称和形状".into()),
        Edit::Transform {
            name,
            position,
            rotation,
            size,
            ..
        } => {
            if position.is_none() && rotation.is_none() && size.is_none() {
                return Err("请选择变换属性".into());
            }
            for n in &name {
                let p = target(&mut s, n)?;
                if let Some(v) = position {
                    p.position = v
                }
                if let Some(v) = size {
                    p.size = v
                }
                if let Some(v) = rotation {
                    p.rotation = v
                }
            }
        }
        Edit::Material {
            name,
            material,
            color,
            metallic,
            roughness,
            make_unique,
            ..
        } => {
            let mut assigned = std::collections::HashMap::new();
            let mut used: std::collections::HashSet<_> =
                s.parts.iter().map(|p| p.material.name.clone()).collect();
            if material.is_none() && !make_unique {
                return Err("请指定 --material 或 --make-unique".into());
            }
            for n in &name {
                let m = &mut target(&mut s, n)?.material;
                m.name = if let Some(label) = &material {
                    label.clone()
                } else {
                    assigned
                        .entry(m.name.clone())
                        .or_insert_with(|| {
                            let base = format!("{} · {}", m.name, name[0]);
                            let mut next = base.clone();
                            for i in 2.. {
                                if used.insert(next.clone()) {
                                    break;
                                }
                                next = format!("{base} {i}")
                            }
                            next
                        })
                        .clone()
                };
                if let Some(c) = &color {
                    m.color = c.clone()
                }
                if let Some(v) = metallic {
                    m.metallic = v
                }
                if let Some(v) = roughness {
                    m.roughness = v
                }
            }
        }
        Edit::List { .. } => {
            let mut out = receipt(&s, &file);
            out["parts"] = json!(s.parts);
            out["units"] = json!("m");
            for (row, dimensions) in out["parts"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .zip(part_scene::dimensions(&s.parts, s.format == FORMAT)?)
            {
                row["localDimensions"] = json!(dimensions);
            }
            return Ok(out);
        }
    }
    part_scene::validate(&s.parts)?;
    if s.format == LEGACY && s.parts.iter().any(|p| {
        p.bevel.is_some() || !matches!(p.shape, Shape::Cube | Shape::Sphere | Shape::Cylinder | Shape::Plane)
    }) {
        return Err("旧版源稿不支持新轮廓，请用 project create 新建源稿".into());
    }
    s.revision += 1;
    local_workbench::write_json(&file, &s)?;
    Ok(receipt(&s, &file))
}
struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
/// Import the same checked archive as project save/open, without retaining scratch files.
pub(super) fn create_studio(
    service: &local_workbench::Workbench,
    name: String,
    parts: Vec<Part>,
) -> Result<Value> {
    if name.trim().is_empty() || parts.is_empty() {
        return Err("--new 需要工程名和非空 parts".into());
    }
    part_scene::validate(&parts)?;
    let root = std::env::temp_dir().join(format!("arachne-studio-{}", Uuid::new_v4()));
    fs::create_dir(&root)?;
    let _cleanup = Scratch(root.clone());
    let file = root.join("draft.json");
    let output = root.join("scene.arcd");
    let draft = Scene { format: FORMAT.into(), name, revision: 0, parts };
    local_workbench::write_json(&file, &draft)?;
    save(Save { src: Input { file: Some(file) }, output: output.clone(), replace: false }, None, None)?;
    service.upload_zip(&output)
}

pub fn save(c: Save, project: Option<&str>, data: Option<PathBuf>) -> Result<Value> {
    let file = c.src.file.as_deref();
    let _src = file.map(lock).transpose()?;
    let scene = file.map(read).transpose()?;
    if !super::is_project_archive(&c.output) {
        return Err("工程输出须使用 .arcd 或 .zip".into());
    }
    if c.output.try_exists()? {
        if !c.replace {
            return Err(super::output_exists(&c.output).into());
        }
        if Some(c.output.canonicalize()?) == file.map(Path::canonicalize).transpose()? {
            return Err("输出与源稿不能相同".into());
        }
    }
    let parent = c
        .output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
        .canonicalize()?;
    let root = parent.join(format!(".arachne-pack-{}", Uuid::new_v4()));
    fs::create_dir(&root)?;
    let _cleanup = Scratch(root.clone());
    let (archive, mut r) = if let Some(s) = scene {
        let input = root.join("parts.glb");
        part_scene::write_sized(&s.parts, &mut File::create(&input)?, s.format == FORMAT)?;
        let reg = root.join("registration");
        fs::create_dir(&reg)?;
        let cfg = root.join("config.json");
        local_workbench::write_json(&cfg, &json!({"input":input,"out":reg}))?;
        arachne_paint::register_glb(&cfg)?;
        let mut bytes = Vec::new();
        arachne_paint::write_glb_project(&reg, &reg, &Uuid::new_v4().to_string(), &mut bytes)?;
        let mut doc: Value = serde_json::from_slice(&bytes)?;
        if let Some(e) = doc["error"].as_str() {
            return Err(e.to_owned().into());
        }
        doc["name"] = json!(s.name);
        doc["revision"] = json!(s.revision);
        let archive = arachne_paint::paint_archive::pack_checked_snapshot(&doc, &root, &root)?;
        (archive, receipt(&s, file.unwrap()))
    } else {
        let (doc, data, id) = super::registered_scene::raw_snapshot(project, data)?;
        let assets = data.join("projects").join(&id).join("assets");
        let (archive, name, revision) = arachne_paint::paint_archive::pack_registered_bytes(
            doc, &id, &assets, &root,
        )?;
        (archive, json!({"project":id,"name":name,"revision":revision}))
    };
    if c.replace {
        fs::rename(archive, &c.output)?
    } else {
        fs::hard_link(archive, &c.output)?
    }
    r["archive"] = json!(c.output);
    r["follow"] = super::archive_parts::archive_status();
    Ok(r)
}
