//! Local cosmetic assets only. No game process, network or persistent unpack cache.
mod model;
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    env, fs, io,
    path::{Path, PathBuf},
};
use wt_formats::grp::{class_id, GrpPack};
use wt_unpack::vehicle;

const TYPES: [&str; 3] = ["aircrafts", "tanks", "ships"];
const RES: [&str; 2] = ["content/base/res", "patch/content/base/res"];

fn steam_libraries(config: &str) -> impl Iterator<Item = PathBuf> + '_ {
    config.lines().filter_map(|line| {
        let mut fields = line.trim().split('"');
        if fields.nth(1)? != "path" {
            return None;
        }
        Some(PathBuf::from(fields.nth(1)?.replace("\\\\", "\\")))
    })
}
fn detect() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for steam in [r"C:\Program Files (x86)\Steam", r"C:\Program Files\Steam"] {
        let dir = Path::new(steam);
        let config =
            fs::read_to_string(dir.join("steamapps/libraryfolders.vdf")).unwrap_or_default();
        paths.extend(
            steam_libraries(&config)
                .chain([dir.to_owned()])
                .map(|p| p.join("steamapps/common/War Thunder")),
        );
    }
    paths.push(PathBuf::from(r"C:\Games\WarThunder"));
    paths
}
fn resolve_root(input: &str) -> Result<PathBuf> {
    let valid = |p: &PathBuf| p.is_absolute() && p.join(RES[0]).join("dynModelDesc.bin").is_file();
    let root = if input.trim().is_empty() {
        detect()
            .into_iter()
            .find(valid)
            .context("未检测到本地资源，请填写 War Thunder 安装目录")?
    } else {
        PathBuf::from(input.trim())
    };
    ensure!(
        valid(&root),
        "请选择包含 content/base/res/dynModelDesc.bin 的游戏目录"
    );
    Ok(root.components().collect())
}
fn packs(root: &Path) -> BTreeMap<String, PathBuf> {
    let mut out = BTreeMap::new();
    for prefix in RES {
        for kind in TYPES {
            for entry in fs::read_dir(root.join(prefix).join(kind))
                .into_iter()
                .flatten()
                .flatten()
            {
                let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                    continue;
                };
                if !name.ends_with(".grp")
                    || name.contains("_xray")
                    || !entry.file_type().is_ok_and(|f| f.is_file())
                {
                    continue;
                }
                out.insert(format!("{kind}/{name}"), entry.path());
            }
        }
    }
    out
}
fn list_pack(path: &Path) -> Result<Vec<String>> {
    let file = vehicle::map(path)?;
    let group = GrpPack::parse(&file)?;
    Ok(group
        .resources
        .iter()
        .filter(|r| {
            r.class_id == class_id::DYN_MODEL
                && group
                    .find(&format!("{}_skeleton", r.name), class_id::GEOM_NODE_TREE)
                    .is_some()
        })
        .map(|r| r.name.clone())
        .collect())
}
// Only expose exterior models. Resolve translated display names from the user's
// language pack, never ship a copy of the game's catalogue.
fn labels(root: &Path) -> Result<BTreeMap<String, [String; 2]>> {
    let vfs = wt_unpack::vromfs::Vromfs::parse(&fs::read(root.join("lang.vromfs.bin"))?)?;
    let table = vfs.get("lang/units.csv").context("缺少载具名称表")?;
    let mut lines = std::str::from_utf8(&table.data)?.lines();
    let zh = lines
        .next()
        .context("名称表为空")?
        .split(';')
        .position(|c| c.contains("<Chinese>"))
        .context("缺少中文列")?;
    let mut labels = BTreeMap::new();
    for line in lines {
        let mut cols = line.split("\";\"").map(|s| {
            s.trim_matches('"')
                .replace("\"\"", "\"")
                .replace('\u{200b}', "")
        });
        let Some(id) = cols.next() else { continue };
        if let Some(key) = id.strip_suffix("_shop") {
            let en = cols.next().unwrap_or_default();
            let title = cols.nth(zh.saturating_sub(2)).unwrap_or_default();
            labels.insert(key.to_ascii_lowercase(), [en, title]);
        }
    }
    Ok(labels)
}
fn exterior(pack: &str, names: &[String], labels: &BTreeMap<String, [String; 2]>) -> Vec<Value> {
    let (kind, file) = pack.split_once('/').unwrap();
    let stem = file.trim_end_matches(".grp");
    let country = stem
        .split('_')
        .next()
        .map(|s| match s {
            "jap" => "jp",
            "ger" => "germ",
            "se" => "sw",
            "us" => "usa",
            other => other,
        })
        .filter(|s| {
            matches!(
                *s,
                "usa"
                    | "us"
                    | "uk"
                    | "germ"
                    | "ussr"
                    | "cn"
                    | "jp"
                    | "fr"
                    | "it"
                    | "sw"
                    | "il"
                    | "isr"
                    | "japan"
                    | "italy"
                    | "france"
                    | "sweden"
                    | "china"
            )
        });
    let mut items = vec![];
    for name in names {
        let direct = name.to_ascii_lowercase();
        let key = country.map(|c| format!("{c}_{direct}")).unwrap_or_default();
        let title = labels
            .get(&key)
            .or_else(|| {
                if country == Some("usa") {
                    labels.get(&format!("us_{direct}"))
                } else {
                    None
                }
            })
            .or_else(|| labels.get(&direct));
        let paired = |suffix: &str| names.contains(&format!("{name}{suffix}"));
        let main = if kind == "aircrafts" {
            title.is_some() || paired("_cockpit")
        } else {
            paired("_dmg") || paired("_xray")
        };
        if main {
            items.push(json!({"pack":pack,"name":name,"country":country,"label":title}));
        }
    }
    items
}
fn run(method: &str, args: &Value, output: Option<&Path>) -> Result<Value> {
    let root = resolve_root(args["root"].as_str().context("缺少安装路径")?)?;
    let files = packs(&root);
    let labels = labels(&root);
    let translated = labels.is_ok();
    let labels = labels.unwrap_or_default();
    match method {
        "wt-assets.catalog" => {
            let mut items = Vec::new();
            let mut skipped = 0;
            for (pack, path) in files {
                match list_pack(&path) {
                    Ok(names) => {
                        items.extend(exterior(&pack, &names, &labels));
                    }
                    Err(_) => skipped += 1,
                }
            }
            ensure!(
                !items.is_empty(),
                "未找到可读取的载具资源，请检查游戏文件是否完整"
            );
            Ok(json!({"root":root,"items":items,"skipped":skipped,"translated":translated}))
        }
        "wt-assets.model" => {
            let name = args["name"].as_str().context("请选择模型")?;
            let pack = args["pack"].as_str().context("请选择资源包")?;
            let path = files.get(pack).context("资源包已变更，请重新扫描")?;
            ensure!(
                exterior(pack, &list_pack(path)?, &labels)
                    .iter()
                    .any(|v| v["name"] == name),
                "资源包中未找到该模型"
            );
            let lod = args["lod"]
                .as_u64()
                .filter(|n| *n <= 7)
                .context("模型精度无效")?;
            let size = args["size"]
                .as_u64()
                .filter(|n| matches!(n, 0 | 1024 | 2048 | 4096))
                .context("贴图精度无效")?;
            model::convert(
                &root,
                path,
                name,
                lod as usize,
                size as u32,
                output.context("请从导入模型菜单选择载具，或为 CLI 指定 GLB 文件")?,
            )
        }
        _ => bail!("未知命令"),
    }
}
fn main() -> Result<()> {
    // Standalone automation: read the same arguments as the plugin from stdin.
    let mut cli = env::args_os().skip(1);
    if let Some(method) = cli.next() {
        let args: Value = serde_json::from_reader(io::stdin())?;
        let out = cli.next().map(PathBuf::from);
        ensure!(
            out.as_ref()
                .is_none_or(|p| p.extension().is_some_and(|e| e == "glb")),
            "请指定新的 .glb 文件"
        );
        println!(
            "{}",
            run(
                &format!("wt-assets.{}", method.to_string_lossy()),
                &args,
                out.as_deref()
            )?
        );
    } else {
        let req: Value = serde_json::from_reader(io::stdin())?;
        let mut reply = json!({"jsonrpc":"2.0","id":req["id"]});
        let params = &req["params"];
        let out = (params["output"] == "model.glb").then_some(Path::new("model.glb"));
        match run(req["method"].as_str().unwrap_or(""), &params["args"], out) {
            Ok(value) => reply["result"] = value,
            Err(e) => reply["error"] = json!({"code":-32001,"message":format!("{e:#}")}),
        }
        println!("{reply}");
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_excludes_alternate_meshes_and_joins_translations() {
        let labels = BTreeMap::from([("us_example".into(), ["Example".into(), "样例".into()])]);
        let names = ["example", "example_dmg", "example_xray", "detail"].map(String::from);
        let rows = exterior("tanks/usa_example.grp", &names, &labels);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["label"][1], "样例");
        assert_eq!(rows[0]["country"], "usa");
        assert!(exterior("aircrafts/air.grp", &names, &labels).is_empty());
    }
    #[test]
    fn libraries_only() {
        let v = "\"path\"\t\"G:\\\\Steam Library\"\n\"label\" \"test\"";
        assert_eq!(
            steam_libraries(v).collect::<Vec<_>>(),
            [PathBuf::from(r"G:\Steam Library")]
        );
    }
}
