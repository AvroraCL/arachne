//! Keep the common workflow small. The built-in `help [command...]` still
//! renders the complete clap definitions, including global options and examples.
use super::Cli;
use clap::{CommandFactory, FromArgMatches, Parser};
use std::ffi::OsString;

const ROOT: &str = r#"Arachne 命令速查
arachne <命令> -h 看用法，arachne help [命令] 看完整帮助，arachne guide 看流程。
--brief 精简 JSON，--json 完整 JSON。已有工程用 --project ID。
  project open 模型.obj --attachment 模型.mtl --brief   也支持 GLB、glTF、工程包
  draw --project ID --slot 槽名 --from layers.json --preview draft.png --brief
  material layers --project ID --slot 槽名 --kind text --fields id,name,content --brief
  text set --project ID --layer-id 图层ID --text 新编号 --if-revision N
  view --project ID --views top --size 768 --output proof.png
  project save --project ID --output result.arcd
工程 project list/rename/delete（移入回收站）/snapshot/diff/history/undo/redo、limits、asset import/derive、export glb、deliver scan/init/check/run（交付预设）
涂装 material slots/layers/layer/preview、layout、draw、check、text、image import-layered/export-layered（PSD、ORA）
建模 studio guide/schema/inspect、part、mesh、viewport、render
改原帧 animation edit --project ID --camera view --frame N --fov 度数
  一次自动查修订和原帧、带修订提交、工作台读回复核其余值和轨道。无需另查。其他参数/批量见 animation edit -h
动画 animation render/key/inspect/patch/schema、environment edit/inspect/patch、material-batch、composition、mmd   协作 ui guide、plugin、job、aep"#;

const ANIMATION: &str = r#"已有帧改值 animation edit -h，单值查询 key -h，查原帧 inspect -h，增删帧 patch -h。
出片 animation render -h。省略子命令会读取整段动画，插值采样加 --frame N。
完整参数 arachne help animation"#;

const FILM: &str = r#"arachne animation render --project ID --frames 1:120 --output film.mp4 --brief
视频 MP4/WebM 可加 --resume。自动混入工程内音轨，--audio on 要求齐全，--audio off 静音。PNG 用 --frame 1、--frames 1,60,120 或 --shots views.json，可加 --compare old.png。
默认路径追踪，可加 --resolution 1920x1080 --samples 8 --denoise oidn-detail。连续 OIDN 视频默认跨帧降噪，--temporal off 或续渲关闭。时序重建 --upscale quality|balanced|metalfx。快速预览用 --realtime。神经重建插件 --neural-material 名称 可重复，叠加起伏 --neural-relief 已选名称，海面 --neural-water --neural-waves 70。
完整参数 arachne help animation render"#;

const ENVIRONMENT_EDIT: &str = r#"arachne environment edit --project ID --fog 0.12 --height 1.2 --water-color '#124459' --brief
只填改动项，自动检查修订并复核。可加 --if-revision N。
天空 --hdr FILE [--hdr-width 1024|2048|4096] --environment-strength --azimuth --elevation --strength --rotation --background-ev --fog
海面 --level --height --swell --wind --direction --detail --wetness --water-color --foam --wake-foam
完整参数 arachne help environment edit"#;

const EDIT: &str = r#"arachne animation edit --project ID --camera view --frame N --fov 度数
通用 --kind KIND --target NAME --frame N --field FIELD --set VALUE
批量 --from FILE（- 读标准输入），示例 [{"kind":"camera","target":"view","frame":1,"field":"fov","value":50}]
自动读取原帧和修订、一次提交、读回复核。可额外限制 --if-revision REV。verified 为真即已复核，无需重查。
字段名或零起始下标。完整参数 arachne help animation edit"#;

const KEY: &str = "arachne animation key --project ID --kind KIND --target NAME --frame N [--channel FIELD] 查原帧或单值与修订。修改推荐 animation edit -h。旧写法加 --channel FIELD --set VALUE --if-revision REV";

const OPEN: &str = r#"arachne project open FILE [--attachment FILE]... --brief
将 .arcd/.zip/.obj/.glb/.gltf 打开为独立副本。回执 project 为工程 ID，import.material 为涂装槽。
外部 MTL、BIN、图片逐个加 --attachment。缺贴图用 --no-textures。
--material 指定材质原名。glTF/GLB 也可用从 0 起的编号，重名请用编号，纯数字或 default 名用 --material-name。OBJ 用 --up y 或 z。
无底色贴图的超界重复纹理可用 --repeat-uv，UDIM 勿用。详见 arachne help project open"#;

const DRAW: &str = r##"arachne draw --project ID --slot 槽名 --from layers.json --preview draft.png --brief
试绘不写工程。可加 --views top,left --tile 512，覆盖草稿加 --replace-preview。
提交时保留工程、材质槽、输入等，删除 --preview、--views、--tile、--replace-preview，改加 --confirm TOKEN（回执 confirm）。不试绘会直接提交。
--from 数组从底到顶，UV 左上为原点，范围 0..1。也可用 --regions 文件指定命名区域。
[{"name":"底色","rect":[0,0,1,1],"color":"#163350"},{"text":"A12","fit":[0.1,0.2,0.8,0.6]}]
改已有文字用 material layers --kind text 查 ID，再用 text set --layer-id 图层ID --text 新编号，勿重复绘制。
--check 验收退出 6 表示已提交但未通过。图形、标识和验收参数见 arachne help draw"##;

const VIEW: &str = r#"arachne view --project ID --views left,right,hero --size 512 --output proof.png
离线固定光照。--views 可选 left,right,hero,front,back,top,bottom，逗号分隔，最多六个。
--size 每视角 128..1024。--focus 物体原名，--regions 文件标 UV 方向，--compare-materials 对照灰模和材质。
详见 arachne help view"#;

// Only suggest syntax. Never guess a value, revision or target for a write.
fn missing_argument(error: clap::Error) -> clap::Error {
    if error.kind() != clap::error::ErrorKind::MissingRequiredArgument {
        return error;
    }
    let text = error.to_string();
    let Some((missing, usage)) = text.split_once("Usage: ") else {
        return error;
    };
    let Some((_, action)) = usage.split_once(" animation ") else {
        return error;
    };
    let hint = if action.starts_with("key ") && missing.contains("--if-revision") {
        "缺少 --if-revision。先用 arachne animation key --project ID --kind KIND --target NAME --frame N 取修订，或用 animation edit 自动检查修订"
    } else if action.starts_with("edit ")
        && (missing.contains("--field") || missing.contains("--set"))
    {
        "字段和值需成对使用。arachne animation edit --project ID --kind KIND --target NAME --frame N --field FIELD --set VALUE"
    } else if action.starts_with("edit ")
        && (missing.contains("--target") || missing.contains("--kind"))
    {
        "轨道需要 --kind 和 --target。相机可简写为 arachne animation edit --project ID --camera view --frame N --fov DEGREES"
    } else {
        return error;
    };
    clap::Error::raw(error.kind(), hint)
}

pub(super) fn parse(args: Vec<OsString>) -> clap::error::Result<Cli> {
    // Only change help text. Let clap resolve nested commands, validate
    // arguments and handle '--' so help-like file names remain positional.
    if args.len() > 1 && !args.iter().skip(1).any(|a| a == "-h" || a == "--help") {
        return Cli::try_parse_from(args).map_err(missing_argument);
    }
    let mut matches = Cli::command()
        .override_help(ROOT)
        .mut_subcommand("project", |c| {
            c.mut_subcommand("open", |open| open.override_help(OPEN))
        })
        .mut_subcommand("animation", |c| c.override_help(ANIMATION)
            .mut_subcommand("render", |q|q.override_help(FILM))
            .mut_subcommand("edit", |q|q.override_help(format!("{EDIT}\n{}",super::animation_edit::field_help())))
            .mut_subcommand("key", |q|q.override_help(KEY))
            .mut_subcommand("inspect", |q|q.override_help("arachne animation inspect --project ID [--kind camera --target view --frame 301] 返回 revision 和指定原始关键帧，省略筛选只查计数。"))
            .mut_subcommand("patch", |q|q.override_help(r#"arachne animation patch --project ID --if-revision N --from file.json（- 读标准输入）
[{"kind":"camera","target":"view","keys":[{"frame":301,"values":[2,1,3,0,0,0,0,1,0,42,4,0]}]}]
只覆盖给出的字段。删除帧用 remove:[20]。"#)))
        .mut_subcommand("environment", |c| c.override_help("environment edit -h 直接修改并复核太阳、天空或海面。inspect [--ocean] 查参数。patch --if-revision N --from FILE 导入 HDR、EXR 或嵌套 JSON。")
            .mut_subcommand("edit", |q|q.override_help(ENVIRONMENT_EDIT)))
        .mut_subcommand("draw", |c| c.override_help(DRAW))
        .mut_subcommand("view", |c| c.override_help(VIEW))
        .try_get_matches_from(args)?;
    Cli::from_arg_matches_mut(&mut matches)
}
