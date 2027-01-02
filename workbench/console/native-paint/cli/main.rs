//! Shell entry point. Ownership and project transactions are shared with the GUI.
mod plugin;
mod animation_cli;
mod animation_edit;
mod scene_edit;
mod environment_edit;
mod scene_state;
mod film;

#[derive(clap::Subcommand)]
enum Environment {
    /// 查看环境参数，省略 HDR 二进制
    Inspect {
        /// 只返回海洋和航迹参数、工程修订
        #[arg(long)]
        ocean: bool,
    },
    /// 一次改动并复核。支持 --height、--swell、--water-color、--wake-foam、--fog 等
    Edit(environment_edit::Edit),
    /// 合并环境补丁或 --from file.hdr / file.exr，如 {"world":{"fog":0.1,"ocean":{"foam":0.7}}}
    Patch(scene_edit::Edit),
    /// 查看参数格式和示例
    Schema,
}
mod composition_cli;
mod archive_parts;
mod check;
mod coatings;
mod draw;
mod layout;
mod limits;
#[allow(dead_code)]
#[path = "../local_workbench.rs"]
mod local_workbench;
mod media_cli;
mod mmd_cli;
mod multipart;
mod model_open;
mod project_history;
mod plugin_cli;
mod query;
mod quick_help;
mod regions;
mod registered_scene;
mod render_cli;
mod studio;
mod delivery_cli;
mod delivery;
mod scene;
mod ui_cli;
mod viewport_cli;
#[allow(dead_code)]
#[path = "../service_lock.rs"]
mod service_lock;

fn is_project_archive(path: &std::path::Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("arcd") || ext.eq_ignore_ascii_case("zip"))
}

use arachne_paint::material_command::{self, Error, Request};
use clap::{Args, Parser, Subcommand};
use serde_json::{json, Value};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::ExitCode,
};

const ROOT_HELP: &str = r##"Arachne 产品建模、布光与渲染：先运行 arachne studio guide 看完整清单示例。
  studio schema [plan|parts|draw|camera|lighting|render|mesh|example|all]  离线 JSON 速查
  studio inspect --project ID --brief  查询物体编号、材质、灯光、相机和修订
  studio camera | lights | shade | run    render start --project ID --use-project-camera --output result.png
插件和任务
  mmd --model 角色.pmx --motion 动作.vmd --camera 镜头.vmd  导入到已启用 MMD 的工作台
  plugin list --json  查看本机插件、版本和权限。plugin describe ID --json 查看命令参数
  plugin list --available --query 关键词  按名称或用途查找可安装的扩展。需要下载时请先向用户提问
  plugin pack 目录 --output 扩展.zip  打包社区插件。plugin validate 扩展.zip  检查包结构
  plugin plan 命令ID --input input.json  预检后用 plugin run --plan 计划ID --key 操作ID --wait
  job status --key 操作ID  查询或恢复结果。job verify 任务ID  重新核对文件
离线涂装速查（UV 左上原点，右、下为正，范围 0..1）
  已有工程 ID 请直接复用。project open scene.arcd 打开工程，project open car.obj --brief 导入模型。
  MTL、BIN 和图片逐个用 --attachment 指定。回执 import.material 为目标材质。
  GLB/glTF 同样可直接打开。无底色贴图的跨界平铺用 --repeat-uv，缺贴图用 --no-textures。
  view --project ID --regions regions.json --output axes.png  只读方向图，红向右、绿向下
  layout --project ID --regions regions.json --brief  量可印面毫米尺寸。无区域文件可先用 --islands --json
  draw --project ID --regions regions.json --from layers.json --preview draft.png --brief
    按目标槽试绘，不写工程。可选 --views left,right,hero --tile 512。改同一 JSON 后加 --replace-preview 重试。
    满意后将所有试绘参数（含 --preview、--views、--tile、--replace-preview）
    换成 --confirm TOKEN（回执的 confirm）和 --check --size both，可加 --color "#FF9900" --count door=1 --text door=A12。
    整批提交一次并对照提交前验收。退出 6 表示已提交但检查失败，先看报告，勿重复叠层。
    数组从底到顶。region 可用区域名，局部 0..1，自动对齐 2048 像素。
    [{"region":"door","name":"漆","rect":[0,0,1,1],"color":"#263345","roughness":0.8},
     {"region":"door","text":"A12","fit":[0.1,0.2,0.8,0.6],"font":"plexMono","weight":700,"tracking":0}]
    图形需 name。polygon 为点数组，stripe 为两点，path 为折线，后两项需 width（区域短边比例）。文字与图形使用同一材质槽。
    无区域文件用 --slot 槽名 和全局坐标，省略 --check 和相关验收参数。
  check --project ID --baseline BASE --regions regions.json --size both --brief
    已有独立基准时可单独验收。--count 和 --text 可重复。
  project save --project ID --output result.arcd
  project rename --project ID --name NAME [--if-revision N]
  project delete --project ID [--if-revision N]  移入回收站
本机工作台服务已启动时可直接交付，无需 UI 协作页：
  image create --name 画布 --width 2048 --height 2048 --json
  image layers --project ID --json
  image stroke --project ID --layer LAYER_ID --from strokes.json --if-revision N
    [{"points":[[0.1,0.2],[0.8,0.5]],"radius":12,"color":"#227799"}]  左上原点，半径为像素
  image export --project ID --output canvas.png
  image export --project ID --document BOARD --mask-layer LAYER --output mask.png
  image import-svg --project ID --from badge.svg --if-revision N
  image render --project ID --job JOB --passes all --link --if-revision N  拆出多层 EXR 通道并关联
  image render-ids --project ID --job JOB
  image render --project ID --job JOB --material Porcelain --color '#f98427' --link --if-revision N
  image import-layered --project ID --from design.psd --if-revision N
  image import-layered --project ID --from design.ora --composite --if-revision N
  image export-layered --project ID --document BOARD --output design.ora
  image export-batch --project ID --comps --output boards.zip
  export glb --project ID --size 2048 --output model.glb  贴图上限 512、1024、2048、4096、8192
  animation edit --project ID --camera view --frame N --fov DEGREES  自动读取原帧和修订、提交并复核，成功无需再查
  animation edit -h 查看字段和批量格式。只读用 animation key，跨操作验收用 project snapshot/diff
  ui guide --json  读取 AI 教学模式说明和示例。ui connect --project ID --json 获取一次性协作链接
  viewport status | list | select | isolate | exit-local  查询或控制已连接的三维视口，详见 viewport -h
  plugin list | inspect ID | install SOURCE | enable ID | disable ID | update ID | rollback ID | remove ID
  plugin run ID.COMMAND --project ID --from args.json [--preview] [--if-revision N --if-preview TOKEN]
  plugin run ID.COMMAND --input request.json --key KEY --wait
  composition --project ID [--shots shots.json --if-revision N] --json  读取视频序列或替换三维镜头
  animation render --project ID --frames 1:120 --resolution 1920x1080 --samples 8 --denoise oidn --output film.mp4
  animation inspect | patch | schema    environment inspect | patch | schema    material-batch
  animation --project ID [--frame 24 | --frames 1:240:2 | --clip Walk --frame 0 | --from clip.json [--if-revision N]] --json
  material layers --slot Shell --project ID --kind text --fields id,color,bounds,content,editable --brief
  text set --project ID --layer-id ID --text A12 --tracking 4
  material set --project ID --slot Shell --layer-id FILL_ID --color "#123456" --draft --if-revision N  只改草稿
  material layer --project ID --slot Shell --layer-id LAYER_ID --hide  也可用 --show、--delete 或 --x 0.4 --scale 0.25
  material layer --project ID --slot Latch --layer-id SOURCE_LAYER_ID --restore-maps  补回旧版 GLB 副槽缺失的原始贴图
  material preview --project ID --all-slots --channel all --size original --output textures
  material preview --project ID --slot Shell --crop 0.2,0.3,0.5,0.4 --size 4096 --output crop.png
limits 查看本机容量，limits --set triangles=12000000 --accept-risk 自定上限，limits --reset 恢复自动。
每槽余量见 material slots 的 remainingLayers。--brief 精简回执，--json 完整回执。view --size 128..1024。
project 还支持 undo、redo、history。其他命令：part 建模、mesh 网格、asset 素材、render 路径追踪（须启动本机工作台）。
运行 arachne guide 重看此流程，命令参数见 arachne <命令> -h。"##;

#[derive(Parser)]
#[command(
    name = "arachne",
    version = local_workbench::app_version(),
    about = "创建可编辑部件并保存工作台工程，查询工程与修改材质",
    help_template = ROOT_HELP
)]
struct Cli {
    /// 输出机器可读的 JSON
    #[arg(long, global = true)]
    json: bool,
    /// 精简 JSON，列表只保留定位信息，省略冗长验证明细
    #[arg(long, global = true)]
    brief: bool,
    /// 忽略本机默认输出格式，使用此命令的原始输出
    #[arg(long, global = true, conflicts_with_all = ["brief", "json"])]
    default_output: bool,
    /// 工程 ID、登记工程目录或 project.json。默认从当前目录向上查找
    #[arg(long, global = true, value_name = "ID_OR_PATH")]
    project: Option<String>,
    /// 工作台数据目录（优先于 ARACHNE_DATA_DIR，源码版默认使用控制台旁的 data，桌面版使用用户目录）
    #[arg(long, global = true)]
    data_dir: Option<PathBuf>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// 用 MMD 插件创建独立工程，要求本机工作台已开启
    Mmd(mmd_cli::Options),
    /// 插件管理、能力描述、规划和执行。默认返回 JSON
    #[command(subcommand, visible_alias = "plugins")]
    Plugin(plugin_cli::Plugin),
    /// 原版 AEP 插件中心命令
    #[command(subcommand, visible_alias = "extension")]
    Aep(plugin::Plugin),
    /// 插件任务进度、取消、验收或显式提交
    #[command(subcommand)]
    Job(plugin_cli::Job),
    /// 从试绘到验收的离线操作指南
    Guide,
    /// 查看和设置本机工程容量，0 表示自动
    Limits(limits::Options),
    /// 产品棚拍、批量图层、相机、灯光与平滑着色
    #[command(subcommand)]
    Studio(studio::Studio),
    /// 读取、采样或替换工程动画（需启动工作台）
    Animation(animation_cli::Animation),
    /// 查看或局部调整太阳、HDR、海洋、高度雾和灯光
    #[command(subcommand)]
    Environment(Environment),
    /// 原子修改多个 GLB 源材质。输入 [{name,patch}]，纹理集请使用图层
    MaterialBatch(scene_edit::Edit),
    /// 读取合成或编排当前工程的三维镜头（需启动工作台）
    Composition(composition_cli::Composition),
    /// AI 工作台协作、教学演示及自动化测试
    #[command(subcommand)]
    Ui(ui_cli::Ui),
    /// 操作已连接工作台的三维视口，批量选择、显隐、独显和聚焦
    Viewport(viewport_cli::Viewport),
    /// 按交付分辨率验收越界、受保护通道、色块数和文字位置
    Check(check::Check),
    /// 交付预设：预检、四视图、战雷涂装包、可选 GLB 和验收报告
    #[command(subcommand)]
    Deliver(delivery::Deliver),
    /// 测量可印面、列出 UV 岛与可复用的区域坐标
    Layout(layout::Layout),
    /// UV 矢量绘制、参数化图形、文字与原位返工，支持批量
    Draw(draw::Draw),
    /// 离线多视角 GLB 涂装预览（固定光照，非路径追踪）
    View(coatings::View),
    /// 执行网格操作，或读取可编辑操作栈。操作文件含 revision 和 operation 或 history
    Mesh {
        #[arg(long)]
        request: PathBuf,
    },
    /// 创建、变换和查询建模源稿的部件
    #[command(subcommand)]
    Part(scene::Edit),
    /// 新建、保存和查询工程
    #[command(subcommand)]
    Project(Project),
    /// 查询物体、材质槽与图层，修改指定图层
    #[command(subcommand)]
    Material(Material),
    /// 画板、矢量路径、渲染关联、图层复合与批量导出（须运行工作台，无需前台窗口）
    #[command(subcommand)]
    Image(delivery_cli::Image),
    /// 交付带材质的模型（须运行工作台）
    #[command(subcommand)]
    Export(delivery_cli::Export),
    /// 须运行工作台。离线出图用 view，查询物体用 material inspect
    #[command(subcommand)]
    Render(render_cli::Render),
    /// 导入和管理工程图片素材
    #[command(subcommand)]
    Asset(media_cli::Asset),
    /// 创建或更新可编辑文字图层
    #[command(subcommand)]
    Text(media_cli::Text),
}
#[derive(Subcommand)]
enum Project {
    /// 打开工程包或直接导入 OBJ、GLB、glTF 为独立可编辑副本
    Open(model_open::Options),
    /// 新建空的建模工程源稿
    Create(scene::Create),
    /// 保存为工作台可重开的原生工程包
    Save(scene::Save),
    /// 将指定修订的工作副本保存到正式工程（同工作台保存按钮）
    Checkpoint {
        #[arg(long)]
        if_revision: u64,
    },
    /// 重命名已关闭的工程，不发布未保存的草稿
    Rename {
        #[arg(long)]
        name: String,
        #[arg(long)]
        if_revision: Option<u64>,
    },
    /// 将已关闭的工程移入系统回收站，不清理共享资源
    Delete {
        #[arg(long)]
        if_revision: Option<u64>,
        /// 默认行为，不支持永久删除
        #[arg(long)]
        to_recycle: bool,
    },
    /// 保存工作台当前工程各部分的指纹，不写入工程
    Snapshot {
        #[arg(long)]
        output: PathBuf,
    },
    /// 对比工程指纹，仅返回变化的部分和轨道
    Diff {
        #[arg(long)]
        from: PathBuf,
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
        #[command(flatten)]
        query: query::Query,
    },
    /// 列出物体、各物体使用的材质槽及图层数量
    Slots,
    /// 查询一个槽内的图层、通道与蒙版
    Layers {
        #[command(flatten)]
        query: query::Query,
        #[arg(long)]
        slot: String,
    },
    /// 更新填充层颜色、金属度或粗糙度。默认写入正式工程，--draft 编辑草稿
    Set(Set),
    /// 新建可编辑填充层，可用几何边缘蒙版限制到折角
    Fill(coatings::Fill),
    /// 按图层 ID 显隐、删除或原位调整贴花，一次提交可撤销
    Layer(coatings::LayerEdit),
    /// 将一个或多个材质槽的预览通道保存为 PNG
    Preview(coatings::Preview),
}
#[derive(Args)]
struct Set {
    /// 编辑工作副本，须指定 --if-revision。省略时只写无草稿的正式工程
    #[arg(long, requires = "if_revision")]
    draft: bool,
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

// Resolve from the executable, never the caller's working directory. Packaged
// workbenches also ship server.mjs, but do not include the CLI source tree.
fn default_data_dir() -> Result<PathBuf, Error> {
    if env::var_os("ARACHNE_USER_DATA_DIR").is_none_or(|value| value.is_empty()) {
        let exe = env::current_exe().map_err(Error::io)?;
        if let Some(console) = exe.parent() {
            if console.join("server.mjs").is_file()
                && console.join("native-paint/cli/Cargo.toml").is_file()
            {
                return Ok(console.join("data"));
            }
        }
    }
    Ok(local_workbench::user_root().map_err(Error::io)?.join("data"))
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
        None => default_data_dir()?,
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
    let mut filter = None;
    let request = match cli.command {
        Command::Mmd(opts) => return mmd_cli::run(configured, opts).map_err(scene_error),
        Command::Plugin(p) => return plugin_cli::plugin(project, configured, p).map_err(scene_error),
        Command::Aep(p) => return plugin::run(project, configured, p).map_err(scene_error),
        Command::Job(j) => return plugin_cli::job(project, configured, j).map_err(scene_error),
        Command::Studio(cmd) => return studio::run(project, configured, cmd).map_err(scene_error),
        Command::Limits(opts) => return limits::run(project, configured, opts).map_err(scene_error),
        Command::Guide => return Ok(json!({"guide":ROOT_HELP})),
        Command::Deliver(c) => return delivery::run(project, configured, c).map_err(scene_error),
        Command::Check(c) => return check::run(project, configured, c).map_err(scene_error),
        Command::View(c) => return coatings::view(project, configured, c).map_err(scene_error),
        Command::Draw(c) => return draw::run(project, configured, c).map_err(scene_error),
        Command::Layout(c) => return layout::run(project, configured, c).map_err(scene_error),
        Command::Mesh { request } => {
            let body = std::fs::read(&request).map_err(|err| scene_error(err.into()))?;
            let input = serde_json::from_slice(&body).map_err(|err| scene_error(err.into()))?;
            return registered_scene::mesh_edit(project, configured, input).map_err(scene_error);
        }
        Command::Project(Project::Open(options)) => {
            return model_open::run(options, configured).map_err(scene_error)
        }
        Command::Project(Project::Create(c)) => return scene::create(c).map_err(scene_error),
        Command::Project(Project::Save(c)) => {
            return scene::save(c, project, configured).map_err(scene_error)
        }
        Command::Project(Project::Rename { name, if_revision }) =>
            return registered_scene::manage(project, configured, Some(name), if_revision).map_err(scene_error),
        Command::Project(Project::Delete { if_revision, .. }) =>
            return registered_scene::manage(project, configured, None, if_revision).map_err(scene_error),
        Command::Project(Project::Checkpoint { if_revision }) => {
            return registered_scene::checkpoint(project, configured, if_revision)
                .map_err(scene_error)
        }
        Command::Project(Project::Snapshot { output }) =>
            return scene_state::snapshot(project, configured, output).map_err(scene_error),
        Command::Project(Project::Diff { from }) =>
            return scene_state::diff(project, configured, from).map_err(scene_error),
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
        Command::Ui(c) => return ui_cli::run(project, configured, c).map_err(scene_error),
        Command::Viewport(c) => return ui_cli::run(project, configured, ui_cli::Ui::Viewport(c)).map_err(scene_error),
        Command::Composition(c) => return composition_cli::run(project, configured, c).map_err(scene_error),
        Command::MaterialBatch(e) => return scene_edit::edit(project,configured,e,"sourceMaterial").map_err(scene_error),
        Command::Environment(a) => return match a {
            Environment::Inspect { ocean } => scene_edit::inspect(project,configured,None).map(|v| {
                if ocean {serde_json::json!({"revision":v["revision"],"ocean":v["lighting"]["world"]["ocean"]})}else{v}
            }).map_err(scene_error),
            Environment::Edit(e) => environment_edit::run(project,configured,e).map_err(scene_error),
            Environment::Patch(e) => scene_edit::edit(project,configured,e,"environmentPatch").map_err(scene_error),
            Environment::Schema => Ok(scene_edit::schema()),
        },
        Command::Animation(c) => return animation_cli::run(project, configured, c).map_err(scene_error),
        Command::Image(c) => return delivery_cli::image(project, configured, c).map_err(scene_error),
        Command::Export(c) => return delivery_cli::export(project, configured, c).map_err(scene_error),
        Command::Render(c) => return render_cli::run(project, configured, c).map_err(scene_error),
        Command::Asset(c) => {
            return media_cli::run_asset(project, configured, c).map_err(scene_error)
        }
        Command::Text(c) => {
            return media_cli::run_text(project, configured, c).map_err(scene_error)
        }
        Command::Part(c) => return scene::edit(c, project, configured).map_err(scene_error),
        Command::Material(Material::Layer(edit)) => {
            return coatings::edit_layer(project, configured, edit).map_err(scene_error)
        }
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
            query,
        }) => {
            filter = Some(query);
            Request::Inspect {
                name,
                object,
                slot,
                layer,
            }
        }
        Command::Material(Material::Slots) => Request::Slots,
        Command::Material(Material::Layers { slot, query }) => {
            filter = Some(query);
            Request::Layers { slot }
        }
        Command::Material(Material::Set(Set {
            draft,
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
            draft,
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
        result["cliVersion"] = json!(local_workbench::app_version());
        if result.get("workbench").is_none() {
            result["workbench"] = Value::Null;
        }
        return Ok(result);
    }
    let mut result = run_material(&data, &id, request)?;
    if let Some(q) = filter {
        q.apply(&mut result)?;
    }
    Ok(result)
}

fn workspace_build_id(workspace: &Path) -> Result<Option<String>, Error> {
    let build = workspace.parent().unwrap_or(workspace).join("build-info.json");
    if !build.try_exists().map_err(Error::io)? {
        return Ok(None);
    }
    let info = local_workbench::read_json(&build).map_err(Error::io)?;
    let id = info["buildId"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or_else(|| Error::new("configuration", "发布包缺少构建标识"))?;
    Ok(Some(id.to_owned()))
}

fn offline_status(id: &str) -> Value {
    json!({"mode":"offline","project":id,"published":false,
        "hint":"本数据目录没有工作台服务，修改仅保存在此工程。请核对 --data-dir 和工程 ID。"})
}

fn run_material(data: &Path, id: &str, request: Request) -> Result<Value, Error> {
    let data = data.canonicalize().map_err(Error::io)?;
    let workspace = workspace()?;
    let access = access(&data)?;
    if let Access::Desktop(owner) = &access {
        let service = local_workbench::Workbench::from_url(&owner.url).map_err(Error::io)?;
        let build_id = workspace_build_id(&workspace)?;
        let payload = json!({"data":data,"version":local_workbench::app_version(),"buildId":build_id,"project":id,"request":request});
        let mut result = service
            .post("/api/cli/material", payload.as_object().unwrap().clone())
            .map_err(|error| {
                serde_json::from_str::<Error>(&error.to_string())
                    .unwrap_or_else(|_| Error::new("service", error.to_string()))
            })?;
        if result.get("projects").is_some() && result.get("workbench").is_none() {
            result["workbench"] = json!({"service":service.base});
        }
        return Ok(result);
    }
    let Access::Offline(_ownership) = access else {
        unreachable!()
    };
    let mut result = material_command::execute(
        &data,
        id,
        &offline_layout(&workspace)?,
        request,
        &timestamp()?,
    )?;
    if result["changed"] == true {
        result["follow"] = offline_status(result["project"].as_str().unwrap_or(id));
    }
    Ok(result)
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
    if value.get("studio").is_some() {
        println!("{value}");
        return;
    }
    if let Some(guide) = value["guide"].as_str() {
        println!("{guide}");
        return;
    }
    if value.get("undo").is_some() && value.get("redo").is_some() {
        project_history::print(value);
        return;
    }
    if value.get("drawn").is_some()
        || value.get("panels").is_some()
        || value.get("partCount").is_some()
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
        println!("材质写入提示：{reason}");
    }
    if let Some(rows) = value["projects"].as_array() {
        println!(
            "数据目录：{}",
            value["dataDir"].as_str().unwrap_or_default()
        );
        if let Some(url) = value["workbench"]["service"].as_str() {
            println!("工作台：{url}（订阅数不代表已开启自动定位）");
        } else {
            println!("此目录未连接工作台，离线修改不会发送跟随通知。");
        }
        if rows.is_empty() {
            println!("此目录中没有已登记的工程。");
        }
        for row in rows {
            println!(
                "{}\t{}\tr{}{}{}",
                row["id"].as_str().unwrap_or(""),
                row["name"].as_str().unwrap_or(""),
                row["revision"],
                row["sizeBytes"].as_u64().map(|n| format!("\t{n} B")).unwrap_or_default(),
                row["subscribers"].as_u64().map(|n| format!("\t{n} 个订阅")).unwrap_or_default()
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
        if let Some(hint) = value["follow"]["hint"].as_str() {
            println!("{hint}");
        }
        println!(
            "{} / {} · r{} · {}",
            value["slot"],
            value["layer"],
            value["revision"],
            if value["changed"] == true {
                if value["draft"] == true { "已更新草稿" } else { "已保存" }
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
                "已核对{}修订 r{}，其余涂装数据一致",
                if value["draft"] == true { "工作副本" } else { "正式" },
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
        for key in ["logWarning", "pruneWarning", "cleanupWarning"] {
            if let Some(w) = value[key].as_str() {
                eprintln!("{w}")
            }
        }
    }
}

fn compact_check(report: &mut Value) {
    if report["passed"] == true {
        let count = report["checks"].as_object().map_or(0, |v| v.len());
        if let Some(obj) = report.as_object_mut() {
            obj.remove("checks");
            obj.remove("maxDelta");
            obj.remove("baseline");
            obj.remove("baselineRevision");
            obj.insert("checkedRegions".into(), json!(count));
        }
    } else if let Some(checks) = report.get_mut("checks").and_then(Value::as_object_mut) {
        checks.retain(|_, v| v["text"]["passed"] == false || v["patches"]["passed"] == false);
    }
}

fn brief(mut value: Value, projected: bool) -> Value {
    if value["delivery"] == true {
        if value["passed"] == true {
            if let Some(scan) = value.get_mut("inspection") {
                trim(scan, &["objects","seamEdges","materialBoundaries","sampled","sampled8k","fineSampled","supplemental","sparse","sparseContrast","filteredRisk","notSampled","review","labels","editable","candidates","recognized","partial","readings","unavailable"]);
            }
            trim(&mut value, &["passed","project","revision","output","preset","warnings","views","dds","inspection","sync"]);
        }
        return value;
    }
    if value["drawMs"].is_number() && value["drawn"].is_number() && value["count"].is_number() {
        return film::brief(value);
    }
    if let Some(slots) = value.get("unpaintedSlots").and_then(Value::as_array) {
        if slots.len() > 4 {
            value["unpaintedSlotCount"] = json!(slots.len());
            value.as_object_mut().unwrap().remove("unpaintedSlots");
        }
    }
    if value["opened"] == true && value.get("import").is_some() {
        value.as_object_mut().unwrap().remove("follow");
    }
    if value["studio"] == true {
        value.as_object_mut().unwrap().remove("createdLayers");
        value.as_object_mut().unwrap().remove("updatedLayers");
        if let Some(bounds) = value.get_mut("bounds").filter(|b| b.is_object()) {
            trim(bounds, &["scene","subject","excluded","lightOrigin","lightRadius","unit","up"]);
            for name in ["scene","subject"] { trim(&mut bounds[name], &["center","size"]); }
        }
        if let Some(objects) = value.get_mut("objects").and_then(Value::as_array_mut) {
            for row in objects {
                *row = json!([row["node"], row["name"], row["slots"]]);
            }
            value["columns"] = json!(["node", "name", "slots"]);
            trim(&mut value["lighting"], &["preset"]);
            trim(
                &mut value["camera"],
                &["projection", "eye", "target", "fov", "orthoHeight"],
            );
        }
        if let Some(settings) = value.get_mut("settings") {
            trim(settings, &["width", "height", "samples", "oidn", "device"]);
        }
        if value.get("committed").is_some() {
            value.as_object_mut().unwrap().retain(|key,v| match key.as_str() {
                "settings" => !v.is_null(),
                "scene" => v.as_array().is_some_and(|ops| !ops.is_empty()),
                "slotCounts" => v.as_object().is_some_and(|counts| !counts.is_empty()),
                _ => true,
            });
        }
        return value;
    }
    fn trim(row: &mut Value, keys: &[&str]) {
        if let Some(fields) = row.as_object_mut() {
            fields.retain(|k, _| keys.contains(&k.as_str()));
        }
    }
    fn layers(v: &mut Value, projected: bool) {
        if projected {
            if let Some(rows) = v.get_mut("layers").and_then(Value::as_array_mut) {
                for row in rows {
                    if let Some(fields) = row.get_mut("editability").and_then(Value::as_object_mut)
                    {
                        for summary in fields.values_mut() {
                            *summary = summary["editable"].take();
                        }
                    }
                }
            }
            return;
        }
        if let Some(rows) = v.get_mut("layers").and_then(Value::as_array_mut) {
            for row in rows {
                if row["type"] == "text" {
                    trim(
                        row,
                        &[
                            "id", "name", "kind", "type", "visible", "locked", "color", "x", "y",
                            "bounds",
                        ],
                    );
                } else {
                    trim(row, &["id", "name", "kind", "visible", "locked"]);
                }
            }
        }
    }
    if value.get("coordinates").is_some() && value["panels"].is_object() {
        // --regions consumes material and regions. Retain both unchanged.
        for panel in value["panels"].as_object_mut().unwrap().values_mut() {
            trim(panel, &["mm","reason","world","clock","shape","surface","px"]);
            panel.as_object_mut().unwrap().retain(|_, v| !v.is_null());
        }
        trim(&mut value["coordinates"], &["world","uv","clock"]);
        return value;
    }
    if value.get("passed").is_some() {
        // Keep failures actionable. The full report remains available via --json.
        if let Some(reports) = value.get_mut("reports").and_then(Value::as_array_mut) {
            for report in reports {
                compact_check(report);
                if report["passed"] == true {
                    trim(
                        report,
                        &["size", "passed", "protectedPixelsChanged", "checkedRegions"],
                    );
                }
            }
        } else {
            compact_check(&mut value);
        }
    }
    layers(&mut value, projected);
    if let Some(rows) = value.get_mut("slots").and_then(Value::as_array_mut) {
        for row in rows {
            layers(row, projected);
            if let Some(n) = row["layerCount"].as_u64() {
                row["remainingLayers"] =
                    json!((arachne_paint::material_layer_budget() as u64).saturating_sub(n));
            }
        }
        if let Some(fields) = value.as_object_mut() {
            fields.remove("objects");
        }
    }
    if let Some(rows) = value.get_mut("parts").and_then(Value::as_array_mut) {
        for row in rows {
            trim(row, &["id", "name", "materials"]);
        }
    }
    if value.get("drawn").is_some()
        && (value.get("reports").is_some() || value.get("confirmed").is_some())
    {
        value["drawnCount"] = json!(value["drawn"].as_array().map_or(0, Vec::len));
        value.as_object_mut().unwrap().remove("drawn");
    }
    if let Some(panels) = value.get_mut("panels").and_then(Value::as_object_mut) {
        for info in panels.values_mut() {
            trim(info, &["mm", "px", "reason"]);
        }
        if value.get("islands").is_none() {
            value.as_object_mut().unwrap().remove("regions");
        }
    }
    if let Some(obj) = value.as_object_mut() {
        obj.remove("placements");
    }
    if let Some(rows) = value.get_mut("drawn").and_then(Value::as_array_mut) {
        for row in rows {
            trim(row, &["id", "name", "updated"]);
        }
    }
    if let Some(v) = value.get_mut("verification") {
        if let Some(fields) = v.as_object_mut() {
            fields.retain(|_, v| v.is_boolean() || v.is_number());
        }
    }
    value
}

fn delegate_update() -> Result<Option<ExitCode>, Box<dyn std::error::Error>> {
    if env::var_os("ARACHNE_SLOT_CLI").is_some() { return Ok(None); }
    let Ok(ws) = workspace() else { return Ok(None) };
    let Some(resources) = ws.parent() else { return Ok(None) };
    if !resources.join("build-info.json").is_file() || !local_workbench::host_node(resources).is_file() {
        return Ok(None);
    }
    let Some(slot) = local_workbench::update_action(resources, "current")? else { return Ok(None) };
    let status = std::process::Command::new(slot.console.join("arachne").with_extension(env::consts::EXE_EXTENSION))
        .args(env::args_os().skip(1)).env("ARACHNE_SLOT_CLI", "1")
        .env("ARACHNE_NODE", local_workbench::host_node(resources)).env("ARACHNE_BUILD_ID",slot.build_id).status()?;
    Ok(Some(ExitCode::from(status.code().unwrap_or(1) as u8)))
}

// Read only the normalized local profile. Explicit flags always win, and a
// missing or damaged profile never prevents offline commands from running.
fn output_preference(cli: &Cli) -> Option<String> {
    if cli.json || cli.brief || cli.default_output {
        return None;
    }
    let root = cli.data_dir.clone()
        .or_else(|| env::var_os("ARACHNE_DATA_DIR").map(PathBuf::from))
        .or_else(|| default_data_dir().ok())?;
    if !root.join("workbench-settings.json").is_file() {
        return None;
    }
    let profile = arachne_project_transaction::storage_value(&root, "load-settings", Value::Null).ok()?;
    profile.pointer("/settings/preferences/studio/cliOutput")?.as_str().map(str::to_owned)
}

// Clap has no parsed command on syntax errors. Only classify the first
// subcommand, never a native command's file name, project ID or option value.
fn plugin_invocation(args: &[std::ffi::OsString]) -> bool {
    let mut args = args.iter().skip(1);
    while let Some(arg) = args.next() {
        match arg.to_str() {
            Some("--project" | "--data-dir") => { args.next(); }
            Some(s) if s.starts_with('-') => continue,
            Some("plugin" | "plugins" | "job" | "aep" | "extension") => return true,
            _ => return false,
        }
    }
    false
}

fn main() -> ExitCode {
    match delegate_update() {
        Ok(Some(code)) => return code,
        Err(error) => { eprintln!("{error}"); return ExitCode::FAILURE; }
        Ok(None) => {}
    }
    let args: Vec<_> = env::args_os().collect();
    let json_output = args.iter().any(|arg| arg == "--json" || arg == "--brief");
    let plugin_args = plugin_invocation(&args);
    let cli = match quick_help::parse(args) {
        Ok(cli) => cli,
        Err(error) if !(json_output || plugin_args) || !error.use_stderr() => error.exit(),
        Err(error) => {
            let issue = json!({"code":"usage","message":error.to_string()});
            if plugin_args {
                eprintln!("{}", json!({"protocol":"arachne.plugins/2","passed":false,"error":issue}));
            } else {
                eprintln!("{}", issue);
            }
            return ExitCode::from(2);
        }
    };
    let root = cli.data_dir.clone().or_else(|| env::var_os("ARACHNE_DATA_DIR").map(PathBuf::from));
    if let Ok((data, _)) = location(cli.project.as_deref(), root.clone(), true) {
        limits::configure(&data);
    }
    let schema = matches!(&cli.command, Command::Studio(studio::Studio::Schema { .. }) | Command::Limits(_));
    let plugin_command = matches!(&cli.command, Command::Plugin(_) | Command::Job(_) | Command::Aep(_));
    let checking = matches!(&cli.command, Command::Deliver(_) | Command::Check(_) | Command::Draw(_) | Command::Ui(_) | Command::Viewport(_)
        | Command::Part(scene::Edit::CheckGeometry { .. }));
    let projected = matches!(&cli.command, Command::Material(Material::Layers{query,..}|Material::Inspect{query,..}) if !query.fields.is_empty());
    // Executable recipes and plugin protocol replies have fixed JSON shapes.
    // Ordinary commands never open the plugin catalog or start its runtime.
    let fixed_json = schema || plugin_command || matches!(&cli.command,
        Command::Project(Project::Snapshot { .. } | Project::Diff { .. })) ||
        matches!(&cli.command, Command::Animation(c) if c.structured_reply());
    let preference = if fixed_json { None } else { output_preference(&cli) };
    let short = !fixed_json && (cli.brief || preference.as_deref() == Some("brief"));
    let json_output = fixed_json || json_output || short || preference.as_deref() == Some("json");
    // Long pose ranges stream only after the complete request passes its budget.
    let reply = match &cli.command {
        Command::Animation(c) if c.frames.is_some() => c.output_frames(cli.project.as_deref(), root, json_output)
            .map(|()| None).map_err(scene_error),
        _ => run(cli).map(Some),
    };
    match reply {
        Ok(None) => ExitCode::SUCCESS,
        Ok(Some(mut value)) => {
            if !fixed_json && value["follow"].is_object() {
                let follow = &mut value["follow"];
                follow["cliVersion"] = json!(local_workbench::app_version());
                if follow["subscribers"] == 0 {
                    follow["hint"] = json!("此工程没有窗口订阅。请在同一服务中打开对应工程，核对 ID 并开启跟随。");
                }
            }
            let value = if short {
                brief(value, projected)
            } else {
                value
            };
            output(&value, json_output || projected || checking);
            if plugin_command && value["passed"] == false {
                plugin_cli::exit_status(&value)
            } else if checking && value["passed"] == false {
                ExitCode::from(6)
            } else {
                ExitCode::SUCCESS
            }
        }
        Err(err) => {
            if plugin_command {
                eprintln!("{}", json!({"protocol":"arachne.plugins/2","passed":false,"error":err}));
            } else if json_output {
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
