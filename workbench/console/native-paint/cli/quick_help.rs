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
工程 project history/undo/redo、limits、asset import/derive、export glb
涂装 material slots/layers/layer/preview、layout、draw、check、text、image
建模 studio guide/schema/inspect、part、mesh、viewport、render
动画 animation key --kind camera --target view --frame 301 --channel 9 [--set 42 --if-revision N] 查询或改值并复核
动画 animation render/inspect/patch/schema、environment inspect/patch、material-batch、composition、mmd   协作 ui guide、plugin、job、aep"#;

const OPEN: &str = r#"arachne project open FILE [--attachment FILE]... --brief
将 .arcd/.zip/.obj/.glb/.gltf 打开为独立副本。回执 project 为工程 ID，import.material 为涂装槽。
外部 MTL、BIN、图片逐个加 --attachment。缺贴图用 --no-textures。
--material 指定 OBJ 材质名或 glTF/GLB 编号。OBJ 用 --up y 或 z。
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

pub(super) fn parse(args: Vec<OsString>) -> clap::error::Result<Cli> {
    // Only change help text. Let clap resolve nested commands, validate
    // arguments and handle '--' so help-like file names remain positional.
    if args.len() > 1 && !args.iter().skip(1).any(|a| a == "-h" || a == "--help") {
        return Cli::try_parse_from(args);
    }
    let mut matches = Cli::command()
        .override_help(ROOT)
        .mut_subcommand("project", |c| {
            c.mut_subcommand("open", |open| open.override_help(OPEN))
        })
        .mut_subcommand("animation", |c| c
            .mut_subcommand("inspect", |q|q.override_help("arachne animation inspect --project ID [--kind camera --target view --frame 301] 返回 revision 和指定原始关键帧，省略筛选只查计数。"))
            .mut_subcommand("patch", |q|q.override_help(r#"arachne animation patch --project ID --if-revision N --from file.json（- 读标准输入）
[{"kind":"camera","target":"view","keys":[{"frame":301,"values":[2,1,3,0,0,0,0,1,0,42,4,0]}]}]
只覆盖给出的字段。删除帧用 remove:[20]。"#)))
        .mut_subcommand("draw", |c| c.override_help(DRAW))
        .mut_subcommand("view", |c| c.override_help(VIEW))
        .try_get_matches_from(args)?;
    Cli::from_arg_matches_mut(&mut matches)
}
