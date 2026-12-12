//! Shell entry point. Ownership and project transactions are shared with the GUI.
mod archive_parts;
mod coatings;
#[allow(dead_code)]
#[path = "../local_workbench.rs"]
mod local_workbench;
mod media_cli;
mod project_history;
mod registered_scene;
mod render_cli;
mod scene;
#[allow(dead_code)]
#[path = "../service_lock.rs"]
mod service_lock;

fn is_project_archive(path: &std::path::Path) -> bool {
    path.extension().is_some_and(|ext| {
        ext.eq_ignore_ascii_case("arcd") || ext.eq_ignore_ascii_case("zip")
    })
}

use arachne_paint::material_command::{self, Error, Request};
use clap::{Args, Parser, Subcommand};
use serde_json::{json, Value};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::ExitCode,
};

const ROOT_HELP: &str = "\
{about}

选择编辑对象（以面板为例）
  --file design.json    编辑建模源稿：arachne part list --file design.json
  --project ID          编辑已打开的工作副本：arachne part list --project ID
  --archive panel.arcd  读取工程文件：arachne part list --archive panel.arcd；返工用 --output 另存新包
  arachne project list 显示实际数据目录。从源码仓库根目录查询当前工作台：arachne project list --data-dir workbench/console/data

已有 ZIP 的部件返工（独立副本，工作台无需启动）
  1. 读取一次部件清单，供选目标和判断方向：arachne part list --archive scene.zip --json | tee parts.json
     清单字段 name、materials、localDimensions、worldPosition 均可从 parts.json 筛选。worldMatrix 按行排列，前三列为局部 X/Y/Z 轴。
  2. 同移多个部件并另存：arachne part transform --archive scene.zip --output revised.zip --name Badge --name Label --relative-to Panel --translate=0.01,0,0 --json
     --name 可重复；位移沿参照轴，以米计。省略 --relative-to 使用世界轴。输出须为新文件。
     完成条件：verification.reopened 为真，positions 为重开后的前后世界位置和实测位移。
     unchangedNodes / unchangedMaterials 列出已逐项比对的其余部件和材质，cameras / lights 列出设备与变换检查，paintUnchanged 对比原涂装。
     这些值来自对输入和重开成品的比较，差异超出指定平移会拒绝交付。

  绕指定部件的局部轴旋转：arachne part transform --archive scene.zip --output tilted.zip --name Lens --pivot Mount --axis x --degrees 15 --json
  指定部件独立改材质：arachne part material --archive scene.zip --output result.zip --name FootLeft --name FootRight --make-unique --metallic 0.7 --json
     verification.bindings 列出实存部件、原槽、新槽和 PBR 值，unchangedUsersOfSourceSlots 列出仍用原槽的物体及保留的值；unchangedNodes 和 originalPaintAndMasksUnchanged 来自重开核对。

连续编辑工作台副本（兼容 .zip）
  arachne project open scene.arcd --json
  arachne part list --project ID --json
  arachne part material --project ID --name FootLeft --name FootRight --make-unique --roughness 0.45
  arachne project save --project ID --output result.arcd

从空工程建模（Y 向上，尺寸为旋转前局部包围盒，单位米；平面使用 X、Z）
  arachne project create --file design.json --name Kite
  arachne part add --file design.json --name Body --shape sphere
  arachne part transform --file design.json --name Body --size 1.6,0.8,2
  arachne part material --file design.json --name Body --material Shell --color '#eceae1' --metallic 0.1 --roughness 0.4
  arachne project save --file design.json --output Kite.zip
  批量创建：part add --from parts.json --file design.json，数组项含 name、shape，可含 position、size、rotation、material。

材质编辑速查（完整子命令参数见下方）
  arachne material set --name \"工程名称\" --layer \"图层全名\" --expect-roughness <旧值> --roughness <新值> --json
  arachne material inspect --name \"工程名称\" --object \"物体名\" --slot \"槽名\" --layer \"图层名\" --json
  arachne material set --project <工程ID> --layer-id <图层ID> --color '#886644' --metallic 0.3 --roughness 0.6 --verify-slot <槽名> --json

  arachne material fill --project ID --slot Shell --layer 主漆 --color '#364950' --roughness 0.78
  arachne material fill --project ID --slot Shell --layer 边缘抛光 --roughness 0.21 --edge-width 2
  arachne project checkpoint --project ID --if-revision N（显式保存当前工作副本，再用 material set 修改正式工程）
  arachne material preview --project ID --slot Shell --channel roughness --output wear.png
  arachne material preview --project ID --slot Shell --channel all --size 256 --output previews
  arachne material preview --project ID --all-slots --channel all --output materials
  arachne text set --project ID --text 'M-01' --x 0.5 --y 0.5 --json
  arachne text set --project ID --layer-id ID --text 'M-02' --if-revision N

已知工程名和图层全名时可直接条件写入。重名时按候选指定槽或 ID。
inspect 的物体、槽、层筛选均可省略或组合。editability 说明各属性可否直接写入及原因。
set 保存后从正式工程回读核对。回执 verification 即本次核对结果：含修订号、目标层实存值、原蒙版前后摘要与 SHA-256，以及全工程涂装一致性结果。--verify-slot 仅展开指定槽的图层值。

{all-args}";

#[derive(Parser)]
#[command(
    name = "arachne",
    version = local_workbench::app_version(),
    about = "创建可编辑部件并保存工作台工程，查询工程与修改材质",
    flatten_help = true,
    help_template = ROOT_HELP
)]
struct Cli {
    /// 输出机器可读的 JSON
    #[arg(long, global = true)]
    json: bool,
    /// 工程 ID、登记工程目录或 project.json。默认从当前目录向上查找
    #[arg(long, global = true, value_name = "ID_OR_PATH")]
    project: Option<String>,
    /// 工作台数据目录（默认使用桌面版数据或 ARACHNE_DATA_DIR）
    #[arg(long, global = true)]
    data_dir: Option<PathBuf>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// 执行网格操作，或读取可编辑操作栈。操作文件含 revision 和 operation 或 history
    Mesh {
        #[arg(long)]
        request: PathBuf,
    },
    /// 创建、变换和查询建模源稿的部件
    #[command(subcommand)]
    Part(scene::Edit),
    /// 新建、保存和查询工程
    #[command(subcommand, flatten_help = true)]
    Project(Project),
    /// 查询物体、材质槽与图层，修改指定图层
    #[command(subcommand, flatten_help = true)]
    Material(Material),
    /// 路径追踪 3D 渲染出图、批量机位出图与任务管理
    #[command(subcommand, flatten_help = true)]
    Render(render_cli::Render),
    /// 导入和管理工程图片素材
    #[command(subcommand, flatten_help = true)]
    Asset(media_cli::Asset),
    /// 创建或更新可编辑文字图层
    #[command(subcommand, flatten_help = true)]
    Text(media_cli::Text),
}
#[derive(Subcommand)]
enum Project {
    /// 打开工程包为独立的可编辑工作副本
    Open { archive: PathBuf },
    /// 新建空的建模工程源稿
    Create(scene::Create),
    /// 保存为工作台可重开的原生工程包
    Save(scene::Save),
    /// 将指定修订的工作副本保存到正式工程（同工作台保存按钮）
    Checkpoint {
        #[arg(long)]
        if_revision: u64,
    },
    /// 查看可撤销／重做的工程历史记录
    History,
    /// 撤销指定步数的工程修改
    Undo {
        #[arg(long)]
        if_revision: Option<u64>,
        #[arg(long, default_value_t = 1, value_parser = clap::value_parser!(u64).range(1..=1000))]
        steps: u64,
    },
    /// 重做指定步数的工程修改
    Redo {
        #[arg(long)]
        if_revision: Option<u64>,
        #[arg(long, default_value_t = 1, value_parser = clap::value_parser!(u64).range(1..=1000))]
        steps: u64,
    },
    /// 列出可打开的工程
    List,
}
#[derive(Subcommand)]
enum Material {
    /// 一次查询工程、物体的材质槽与各槽图层。可按工程名称、--project 或当前工程目录查询
    Inspect {
        /// 工程全名。重名时返回候选 ID
        #[arg(long, conflicts_with = "project")]
        name: Option<String>,
        /// 按物体全名筛选
        #[arg(long)]
        object: Option<String>,
        /// 按材质槽全名筛选
        #[arg(long)]
        slot: Option<String>,
        /// 按图层全名筛选
        #[arg(long)]
        layer: Option<String>,
    },
    /// 列出物体、各物体使用的材质槽及图层数量
    Slots,
    /// 查询一个槽内的图层、通道与蒙版
    Layers {
        #[arg(long)]
        slot: String,
    },
    /// 一次修改同一填充层的颜色、金属度或粗糙度。整体校验，一次保存、一次撤销
    Set(Set),
    /// 新建可编辑填充层，可用几何边缘蒙版限制到折角
    Fill(coatings::Fill),
    /// 将一个或多个材质槽的预览通道保存为 PNG
    Preview(coatings::Preview),
}
#[derive(Args)]
struct Set {
    /// 工程全名。与 --project 二选一
    #[arg(long, conflicts_with = "project")]
    name: Option<String>,
    /// 材质槽名；省略时在工程内精确匹配图层
    #[arg(long)]
    slot: Option<String>,
    /// 按唯一名称定位，与 --layer-id 二选一
    #[arg(
        long,
        required_unless_present = "layer_id",
        conflicts_with = "layer_id"
    )]
    layer: Option<String>,
    /// 按 layers 返回的图层 ID 定位
    #[arg(long, required_unless_present = "layer")]
    layer_id: Option<String>,
    /// 目标粗糙度，范围 0 到 1
    #[arg(long)]
    roughness: Option<f64>,
    /// 填充颜色，使用 #RRGGBB
    #[arg(long)]
    color: Option<String>,
    /// 金属度，范围 0 到 1
    #[arg(long)]
    metallic: Option<f64>,
    /// 在回执中展开该槽的图层值，可重复
    #[arg(long = "verify-slot")]
    verify_slots: Vec<String>,
    /// 仅当当前粗糙度等于此值时写入
    #[arg(long)]
    expect_roughness: Option<f64>,
    /// 仅在修订号匹配时写入
    #[arg(long)]
    if_revision: Option<u64>,
}

fn workspace() -> Result<PathBuf, Error> {
    let exe = env::current_exe()
        .and_then(fs::canonicalize)
        .map_err(Error::io)?;
    for dir in exe.ancestors().skip(1) {
        if dir.join("workspace-paths.json").is_file() {
            return Ok(dir.to_owned());
        }
        if cfg!(windows) && dir.file_name().is_some_and(|name| name == "bin") {
            let path = dir.join("../resources/workspace");
            if path.join("workspace-paths.json").is_file() {
                return path.canonicalize().map_err(Error::io);
            }
        }
    }
    Err(Error::new(
        "configuration",
        "找不到 workspace-paths.json，请使用工作台附带的命令",
    ))
}

fn location(
    project: Option<&str>,
    configured: Option<PathBuf>,
    list: bool,
) -> Result<(PathBuf, String), Error> {
    let cwd = env::current_dir().map_err(Error::io)?;
    let directory = match project {
        Some(arg) if Path::new(arg).exists() => Some(fs::canonicalize(arg).map_err(Error::io)?),
        None if !list => cwd
            .ancestors()
            .find(|dir| {
                dir.join("project.json").is_file() || dir.join(".save-pending.json").is_file()
            })
            .map(Path::to_owned),
        _ => None,
    };
    if let Some(path) = directory {
        let dir = if path.is_dir() {
            path.as_path()
        } else if path.file_name().is_some_and(|n| n == "project.json") {
            path.parent().unwrap()
        } else {
            return Err(Error::new("usage", "请选择登记工程目录或 project.json"));
        };
        let projects = dir
            .parent()
            .filter(|p| p.file_name().is_some_and(|n| n == "projects"))
            .ok_or_else(|| Error::new("usage", "工程须位于工作台数据目录的 projects 下"))?;
        let data = projects
            .parent()
            .ok_or_else(|| Error::new("usage", "缺少数据目录"))?
            .canonicalize()
            .map_err(Error::io)?;
        if configured.is_some_and(|p| p.canonicalize().ok().as_ref() != Some(&data)) {
            return Err(Error::new("usage", "指定工程与数据目录不一致"));
        }
        let id = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if !arachne_project_transaction::valid_project_id(id) {
            return Err(Error::new("usage", "登记工程目录名称无效"));
        }
        return Ok((data, id.into()));
    }
    let id = project.unwrap_or("");
    if !list && !arachne_project_transaction::valid_project_id(id) {
        return Err(Error::new(
            "usage",
            "请用 --project 指定已登记的工程 ID 或目录，可先运行 arachne project list",
        ));
    }
    let data = match configured {
        Some(path) => path,
        None => local_workbench::user_root()
            .map_err(Error::io)?
            .join("data"),
    };
    Ok((data, id.into()))
}

// Even catalog reads may finish an interrupted save. Wait for another short CLI
// transaction while checking whether a long-lived desktop has claimed the store.
enum Access {
    Desktop(service_lock::Owner),
    Offline(fs::File),
}

fn access(data: &Path) -> Result<Access, Error> {
    use std::fs::TryLockError;
    use std::time::{Duration, Instant};
    let deadline = Instant::now() + Duration::from_secs(3);
    let lock =
        arachne_paint::open_process_lock(&data.join(".service/.build.lock")).map_err(Error::io)?;
    loop {
        if let Some(owner) = service_lock::active_owner(data).map_err(Error::io)? {
            return Ok(Access::Desktop(owner));
        }
        match lock.try_lock() {
            Ok(()) => {
                return Ok(match service_lock::active_owner(data).map_err(Error::io)? {
                    Some(owner) => Access::Desktop(owner),
                    None => Access::Offline(lock),
                })
            }
            Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10))
            }
            Err(TryLockError::WouldBlock) => {
                return Err(Error::new("busy", "工程存储仍在处理另一条命令"))
            }
            Err(TryLockError::Error(error)) => return Err(Error::io(error)),
        }
    }
}

fn scene_error(err: Box<dyn std::error::Error>) -> Error {
    if err.is::<arachne_paint::part_scene::DuplicatePartName>() {
        return Error::new("duplicate_part", err.to_string());
    }
    if let Some(io) = err.downcast_ref::<std::io::Error>() {
        let code = match io.kind() {
            std::io::ErrorKind::AlreadyExists => "already_exists",
            std::io::ErrorKind::NotFound => "not_found",
            _ => "storage",
        };
        return Error::new(code, io.to_string());
    }
    match err.downcast::<Error>() {
        Ok(typed) => *typed,
        Err(other) => {
            let message = other.to_string();
            operation_error("scene", &message).unwrap_or_else(|| Error::new("scene", message))
        }
    }
}

fn operation_error(code: &str, message: &str) -> Option<Error> {
    let reply = serde_json::from_str::<Value>(message).ok()?;
    let reason = reply["error"].as_str()?.trim();
    if reason.is_empty() {
        return None;
    }
    if let Some(revision) = reply["currentRevision"].as_u64() {
        let mut error = Error::new("conflict", reason);
        error.details = Some(json!({"currentRevision":revision}));
        return Some(error);
    }
    Some(Error::new(code, reason))
}

fn worker_start(program: &std::ffi::OsStr, err: std::io::Error) -> Error {
    Error::new(
        "worker_start",
        format!("无法启动辅助程序 {:?}：{}", program, err),
    )
}

fn output_exists(path: &Path) -> Error {
    Error::new("already_exists", format!("文件已存在：{}", path.display()))
}

fn worker_failed(program: &std::ffi::OsStr, output: &std::process::Output) -> Error {
    let diagnostic = String::from_utf8_lossy(&output.stderr);
    if let Some(error) = diagnostic
        .lines()
        .next_back()
        .and_then(|line| operation_error("worker_failed", line))
    {
        return error;
    }
    Error::new(
        "worker_failed",
        format!("{:?} ({})：{}", program, output.status, diagnostic.trim()),
    )
}

fn run(cli: Cli) -> Result<Value, Error> {
    let configured = cli
        .data_dir
        .or_else(|| env::var_os("ARACHNE_DATA_DIR").map(PathBuf::from));
    let project = cli.project.as_deref();
    let request = match cli.command {
        Command::Mesh { request } => {
            let body = std::fs::read(&request).map_err(|err| scene_error(err.into()))?;
            let input = serde_json::from_slice(&body).map_err(|err| scene_error(err.into()))?;
            return registered_scene::mesh_edit(project, configured, input).map_err(scene_error);
        }
        Command::Project(Project::Open { archive }) => {
            return registered_scene::open(&archive, configured).map_err(scene_error)
        }
        Command::Project(Project::Create(c)) => return scene::create(c).map_err(scene_error),
        Command::Project(Project::Save(c)) => {
            return scene::save(c, project, configured).map_err(scene_error)
        }
        Command::Project(Project::Checkpoint { if_revision }) => {
            return registered_scene::checkpoint(project, configured, if_revision)
                .map_err(scene_error)
        }
        Command::Project(Project::History) => {
            return registered_scene::history(project, configured).map_err(scene_error)
        }
        Command::Project(Project::Undo { if_revision, steps }) => {
            return registered_scene::travel(project, configured, "undo", if_revision, steps)
                .map_err(scene_error)
        }
        Command::Project(Project::Redo { if_revision, steps }) => {
            return registered_scene::travel(project, configured, "redo", if_revision, steps)
                .map_err(scene_error)
        }
        Command::Render(c) => {
            return render_cli::run(project, configured, c).map_err(scene_error)
        }
        Command::Asset(c) => {
            return media_cli::run_asset(project, configured, c).map_err(scene_error)
        }
        Command::Text(c) => {
            return media_cli::run_text(project, configured, c).map_err(scene_error)
        }
        Command::Part(c) => return scene::edit(c, project, configured).map_err(scene_error),
        Command::Material(Material::Fill(fill)) => {
            return coatings::fill(project, configured, fill).map_err(scene_error)
        }
        Command::Material(Material::Preview(preview)) => {
            return coatings::preview(project, configured, preview).map_err(scene_error)
        }
        Command::Project(Project::List) => Request::Projects,
        Command::Material(Material::Inspect {
            name,
            object,
            slot,
            layer,
        }) => Request::Inspect {
            name,
            object,
            slot,
            layer,
        },
        Command::Material(Material::Slots) => Request::Slots,
        Command::Material(Material::Layers { slot }) => Request::Layers { slot },
        Command::Material(Material::Set(Set {
            name,
            expect_roughness,
            slot,
            layer,
            layer_id,
            roughness,
            color,
            metallic,
            verify_slots,
            if_revision,
        })) => Request::Set {
            name,
            expect_roughness,
            slot,
            layer,
            layer_id,
            roughness,
            color,
            metallic,
            verify_slots,
            if_revision,
        },
    };
    let (data, id) = location(
        cli.project.as_deref(),
        configured,
        matches!(request, Request::Projects) || request.project_name().is_some(),
    )?;
    if matches!(request, Request::Projects) {
        let absolute = std::path::absolute(&data).map_err(Error::io)?;
        let mut result = if data.try_exists().map_err(Error::io)? {
            run_material(&data, &id, request)?
        } else {
            json!({"projects":[]})
        };
        result["dataDir"] = json!(absolute);
        return Ok(result);
    }
    run_material(&data, &id, request)
}

fn run_material(data: &Path, id: &str, request: Request) -> Result<Value, Error> {
    let data = data.canonicalize().map_err(Error::io)?;
    let workspace = workspace()?;
    let access = access(&data)?;
    if let Access::Desktop(owner) = &access {
        let service = local_workbench::Workbench::from_url(&owner.url).map_err(Error::io)?;
        let build = workspace
            .parent()
            .unwrap_or(&workspace)
            .join("build-info.json");
        let build_id = if build.try_exists().map_err(Error::io)? {
            Some(
                local_workbench::read_json(&build).map_err(Error::io)?["buildId"]
                    .as_str()
                    .ok_or_else(|| Error::new("configuration", "发布包缺少构建标识"))?
                    .to_owned(),
            )
        } else {
            None
        };
        let payload = json!({"data":data,"version":local_workbench::app_version(),"buildId":build_id,"project":id,"request":request});
        return service
            .post("/api/cli/material", payload.as_object().unwrap().clone())
            .map_err(|error| {
                serde_json::from_str::<Error>(&error.to_string())
                    .unwrap_or_else(|_| Error::new("service", error.to_string()))
            });
    }
    let Access::Offline(_ownership) = access else {
        unreachable!()
    };
    material_command::execute(&data, id, &offline_layout(&workspace)?, request, &timestamp()?)
}

fn offline_layout(workspace: &Path) -> Result<Value, Error> {
    if env::var_os("ARACHNE_PATH_ALIASES").is_none() {
        let aliases = local_workbench::user_root()
            .map_err(Error::io)?
            .join("install-roots.json");
        if aliases.is_file() {
            env::set_var("ARACHNE_PATH_ALIASES", aliases)
        }
    }
    arachne_project_transaction::workspace_layout(workspace).map_err(Error::io)
}

fn timestamp() -> Result<String, Error> {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .map_err(Error::io)
}

fn print_layer(row: &Value) {
    println!("  {}  {}  {}", row["id"], row["name"], row["values"]);
    for field in ["color", "metallic", "roughness"] {
        let access = &row["editability"][field];
        println!(
            "    {field}: {}",
            access["reason"].as_str().unwrap_or("可编辑")
        );
    }
    println!("    蒙版 {}", row["mask"]);
}

fn output(value: &Value, json_output: bool) {
    if json_output {
        println!("{value}");
        return;
    }
    if value.get("undo").is_some() && value.get("redo").is_some() {
        project_history::print(value);
        return;
    }
    if value.get("partCount").is_some()
        || value.get("archive").is_some()
        || value.get("selected").is_some()
        || value.get("opened").is_some()
        || value.get("savedAt").is_some()
        || value.get("createdLayer").is_some()
        || value.get("preview").is_some()
        || value.get("action").is_some()
        || value.get("status").is_some()
        || value.get("jobs").is_some()
        || value.get("asset").is_some()
        || value.get("textSaved").is_some()
    {
        println!("{}", serde_json::to_string_pretty(value).unwrap());
        return;
    }
    if let Some(reason) = value["writeBlocker"]["message"].as_str() {
        println!("工程暂不可写：{reason}");
    }
    if let Some(rows) = value["projects"].as_array() {
        println!(
            "数据目录：{}",
            value["dataDir"].as_str().unwrap_or_default()
        );
        if rows.is_empty() {
            println!("此目录中没有已登记的工程。");
        }
        for row in rows {
            println!(
                "{}\t{}\tr{}",
                row["id"].as_str().unwrap_or(""),
                row["name"].as_str().unwrap_or(""),
                row["revision"]
            )
        }
    } else if let Some(slots) = value["slots"].as_array() {
        println!("工程 {} · r{}", value["project"], value["revision"]);
        for obj in value["objects"].as_array().into_iter().flatten() {
            println!("{}\t{}", obj["name"], obj["slots"]);
        }
        for slot in slots {
            println!("{}\t{} 层", slot["name"], slot["layerCount"]);
            if let Some(layers) = slot["layers"].as_array() {
                for layer in layers {
                    print_layer(layer);
                }
            }
        }
    } else if let Some(rows) = value["layers"].as_array() {
        println!("{} · r{}", value["slot"], value["revision"]);
        for row in rows {
            print_layer(row);
        }
    } else {
        println!(
            "{} / {} · r{} · {}",
            value["slot"],
            value["layer"],
            value["revision"],
            if value["changed"] == true {
                "已保存"
            } else {
                "值相同"
            }
        );
        for change in value["changes"].as_array().into_iter().flatten() {
            println!(
                "  {}  {} → {}",
                change["field"], change["before"], change["after"]
            );
        }
        let verification = &value["verification"];
        if verification["otherPaintUnchanged"] == true {
            println!(
                "已核对正式修订 r{}，其余涂装数据一致",
                verification["revision"]
            );
            if let Some(digest) = verification["mask"]["after"]["sha256"].as_str() {
                if verification["mask"]["after"]["summary"].is_null() {
                    println!("目标层无蒙版");
                } else {
                    println!("原蒙版一致 · SHA-256 {digest}");
                }
            }
            for entry in verification["slotDetails"].as_array().into_iter().flatten() {
                println!("槽 {}  {}", entry["slot"], entry["layers"]);
            }
        }
        for key in ["logWarning", "pruneWarning"] {
            if let Some(w) = value[key].as_str() {
                eprintln!("{w}")
            }
        }
    }
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args_os().collect();
    let json_output = args.iter().any(|arg| arg == "--json");
    let cli = match Cli::try_parse_from(args) {
        Ok(cli) => cli,
        Err(error) if !json_output || !error.use_stderr() => error.exit(),
        Err(error) => {
            eprintln!("{}", json!({"code":"usage","message":error.to_string()}));
            return ExitCode::from(2);
        }
    };
    match run(cli) {
        Ok(value) => {
            output(&value, json_output);
            ExitCode::SUCCESS
        }
        Err(err) => {
            if json_output {
                eprintln!("{}", json!(err))
            } else {
                eprintln!("{}", err.message);
                if let Some(details) = &err.details {
                    eprintln!("{details}")
                }
            }
            ExitCode::from(match err.code.as_str() {
                "usage" | "duplicate_part" => 2,
                "not_found" => 3,
                "conflict" | "busy" | "unsaved_draft" | "already_exists" => 4,
                "locked" | "driven_channel" | "inactive_channel" | "ambiguous"
                | "inactive_slot" => 5,
                _ => 1,
            })
        }
    }
}
