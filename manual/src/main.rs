mod teaching;
use pulldown_cmark::{html, Event, Options, Parser};
use serde_json::{json, Value};
use std::{fs, path::Path};

const STABLE: &str = "0.4.0";
const CHAPTERS: &[(&str, &str, &str, &str)] = &[
    ("index", "book", "手册首页", "Overview"),
    ("install", "download", "安装与首次启动", "Installation"),
    ("first", "bot", "第一次改色与出图", "Your first render"),
    ("workspace", "layout", "工作区与导航", "Workspaces"),
    ("files", "file", "工程与备份", "Projects and backups"),
    ("model", "cube", "建模与场景", "Modeling"),
    ("uv", "uv", "UV 编辑", "UV editing"),
    ("materials", "layers", "材质与图层", "Materials"),
    ("nodes", "layout", "材质节点", "Material nodes"),
    ("drawing", "pen", "二维绘制", "Drawing"),
    ("retouch", "pen", "蒙版与局部修图", "Mask retouching"),
    ("render", "camera", "相机、渲染与导出", "Rendering"),
    (
        "sequence",
        "list",
        "动画与视频剪辑",
        "Animation and editing",
    ),
    ("motion", "camera", "时间轴与运镜", "Camera animation"),
    ("mmd", "bot", "MMD 导入与检查", "MMD import"),
    ("m01", "bot", "M-01 逐野号", "M-01 rover"),
    ("r17", "box", "R17 潮位站", "R17 tide station"),
    ("inspection", "uv", "接缝与编号检查", "Seams and markings"),
    ("delivery", "box", "贴图与模型交付", "Asset delivery"),
    ("plugins", "layout", "安装与管理插件", "Manage plugins"),
    ("cad", "cube", "CAD 导出", "CAD export"),
    (
        "agent-start",
        "chat",
        "第一次与 AI 协作",
        "First agent task",
    ),
    ("cli", "terminal", "AI 协作与 CLI", "Agents and CLI"),
    ("teaching", "terminal", "AI 教学模式", "AI teaching mode"),
    ("s09", "list", "S-09 实测对比", "S-09 evaluation"),
    ("shortcuts", "keys", "快捷键速查", "Shortcuts"),
    ("help", "help", "常见问题", "Troubleshooting"),
];
// Use the first chapter of each group so adding a page does not shift later groups.
const GROUPS: &[(&str, &str, &str)] = &[
    ("index", "开始使用", "Get started"),
    ("model", "建模与绘制", "Model and paint"),
    ("render", "渲染与动画", "Render and animate"),
    ("m01", "实战与交付", "Projects and delivery"),
    ("plugins", "插件与协作", "Extend and automate"),
    ("s09", "参考资料", "Reference"),
];
fn icon(id: &str) -> String {
    format!(r##"<svg aria-hidden="true" class="icon"><use href="assets/icons.svg#{id}"/></svg>"##)
}
// Decorative artwork has two independently exported plates. Let CSS fetch
// just the one in use, including when the reader overrides the OS theme.
fn illustration(class: &str, name: &str) -> String {
    format!(
        r#"<div class="art {class}" aria-hidden="true" style="--day:url(assets/{name}.webp);--night:url(assets/night-{name}.webp)"></div>"#
    )
}
fn md(s: &str) -> String {
    let mut out = String::new();
    html::push_html(&mut out, Parser::new_ext(s, Options::ENABLE_TABLES));
    out.replace("<table>", "<div class=table><table>")
        .replace("</table>", "</table></div>")
}
fn plain(s: &str) -> String {
    Parser::new_ext(s, Options::ENABLE_TABLES)
        .filter_map(|e| match e {
            Event::Text(x) | Event::Code(x) => Some(x.to_string()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join(" ")
}
fn write(path: &Path, s: &str) {
    fs::write(path, s).unwrap()
}
fn main() {
    let out = Path::new("public");
    if out.exists() {
        assert!(
            out.join(".nojekyll").is_file(),
            "Expected a generated manual/public directory"
        );
        fs::remove_dir_all(out).unwrap();
    }
    let assets = out.join("assets");
    fs::create_dir_all(&assets).unwrap();
    write(&out.join(".nojekyll"), "");
    for folder in ["static", "screens"] {
        for entry in fs::read_dir(folder).unwrap() {
            let file = entry.unwrap();
            if matches!(
                file.path().extension().and_then(|s| s.to_str()),
                Some("js" | "css" | "jpg" | "svg" | "webp")
            ) {
                fs::copy(file.path(), assets.join(file.file_name())).unwrap();
            }
        }
    }
    for path in [
        "workbench/console/public/arachne-menubar.svg",
        "examples/m01/M-01.arcd",
        "examples/m01/M-01.png",
        "examples/tide-station-r17.zip",
        "docs/images/r17-tide-station.webp",
        "docs/images/r17-edit-zh-CN.webp",
        "docs/images/r17-edit-en.webp",
        "docs/images/s09-efficiency-zh.svg",
        "docs/images/s09-efficiency-en.svg",
        "docs/images/s09-cli-vs-blender-zh.svg",
        "docs/images/s09-cli-vs-blender-en.svg",
        "docs/images/s09-arachne-cli.png",
        "docs/images/s09-blender-mcp.png",
        "docs/images/s09-arachne-revised.png",
    ] {
        let src = Path::new("..").join(path);
        let dest = assets.join(src.file_name().unwrap());
        if path.starts_with("docs/images/s09-") && path.ends_with(".svg") {
            // Embedded SVGs inherit the host's color scheme. Keep the source
            // charts (also used by the repository README) intact.
            let chart = fs::read_to_string(&src).unwrap();
            let styles = include_str!("chart-theme.css");
            write(
                &dest,
                &chart.replace("</style>", &format!("{styles}</style>")),
            );
        } else {
            fs::copy(&src, dest).unwrap();
        }
    }
    for next in [false, true] {
        for en in [false, true] {
            build(out, next, en);
        }
    }
}
// Keep a returning reader's chart controls and layout in sync with the page.
fn asset_version(bytes: &[u8]) -> String {
    use std::hash::{DefaultHasher, Hasher};
    let mut h = DefaultHasher::new();
    h.write(bytes);
    format!("{:016x}", h.finish())
}
// Inline alternatives keep a shared chapter (including later sections) in
// both editions. A version bump automatically selects the newer wording.
fn edition_text(source: &str, release: Option<&str>) -> String {
    let mut text = String::with_capacity(source.len());
    let mut block = None;
    for line in source.split_inclusive('\n') {
        let tag = line.trim_end();
        if let Some(version) = tag
            .strip_prefix("{{release ")
            .and_then(|s| s.strip_suffix("}}"))
        {
            assert!(
                block.is_none() && !version.is_empty(),
                "invalid release block"
            );
            block = Some((release == Some(version), false));
        } else if tag == "{{otherwise}}" {
            let (matches, changed) = block.expect("otherwise outside release block");
            assert!(!changed, "repeated otherwise");
            block = Some((matches, true));
        } else if tag == "{{/release}}" {
            assert!(
                matches!(block.take(), Some((_, true))),
                "missing release alternative"
            );
        } else if block.is_none_or(|(matches, changed)| matches != changed) {
            text.push_str(line);
        }
    }
    assert!(block.is_none(), "unclosed release block");
    text
}

fn build(out: &Path, next: bool, en: bool) {
    let style_version = asset_version(include_bytes!("../static/style.css"));
    let script_version = asset_version(include_bytes!("../static/site.js"));
    let t = |zh: &'static str, eng: &'static str| if en { eng } else { zh };
    let lang = t("zh", "en");
    let version = if next {
        t("开发版", "Development")
    } else {
        STABLE
    };
    let prefix = if next { "next/" } else { "" };
    let path = format!("{}{}", prefix, t("", "en/"));
    let root = "../".repeat(path.matches('/').count());
    let dir = out.join(&path);
    fs::create_dir_all(&dir).unwrap();
    let mut operations: Value = serde_json::from_str(include_str!("../operations.json")).unwrap();
    if !next {
        operations["operations"]
            .as_array_mut()
            .unwrap()
            .retain(|op| op["development"] != true);
    }
    operations["version"] = json!(if next { "main" } else { STABLE });
    write(
        &dir.join("operations.json"),
        &serde_json::to_string_pretty(&operations).unwrap(),
    );
    let mut key_md = String::new();
    let keys: Value = serde_json::from_str(include_str!("../shortcuts.json")).unwrap();
    for k in keys.as_array().unwrap() {
        key_md += &format!(
            "\n## {}\n\n| {} | {} |\n|---|---|\n",
            k[en as usize].as_str().unwrap(),
            t("操作", "Action"),
            t("快捷键", "Shortcut")
        );
        for item in k[2].as_array().unwrap() {
            if !next && item[4] == true {
                continue;
            }
            let key = if en && item[3].is_string() {
                &item[3]
            } else {
                &item[0]
            };
            key_md += &format!(
                "| {} | `{}` |\n",
                item[1 + en as usize].as_str().unwrap(),
                key.as_str().unwrap()
            );
        }
    }
    let name = |i: usize| if en { CHAPTERS[i].3 } else { CHAPTERS[i].2 };
    let mut index = Vec::new();
    let mut llms = format!("# Arachne {version}\n\n[CLI operations](operations.json)\n\n");
    {
        let guide = teaching::guide(lang).expect("AI teaching guide");
        write(&dir.join("teaching.json"), &guide.to_string());
        write(&dir.join("demo.json"), &guide["example"].to_string());
        llms += "[AI teaching guide and runnable example](teaching.json)\n\n";
    }
    for (i, &(slug, _, _, _)) in CHAPTERS.iter().enumerate() {
        let mut nav = String::new();
        let mut group = "";
        for (j, &(id, img, _, _)) in CHAPTERS.iter().enumerate() {
            if let Some(&(_, z, e)) = GROUPS.iter().find(|g| g.0 == id) {
                let label = t(z, e);
                if j <= i {
                    group = label;
                }
                nav += &format!("<h3>{label}</h3>");
            }
            nav += &format!(
                r#"<a href="{id}.html" {}>{}{}</a>"#,
                if i == j { "aria-current=page" } else { "" },
                icon(img),
                name(j)
            );
        }
        let source = fs::read_to_string(format!("{lang}/{slug}.md")).unwrap();
        let mut text = edition_text(&source, (!next).then_some(STABLE));
        if let Some((stable, development)) = text.split_once("{{development}}") {
            text = if next {
                format!("{stable}{development}")
            } else {
                stable.to_owned()
            };
        }
        for op in operations["operations"].as_array().unwrap() {
            text = text.replace(
                &format!("{{{{{}}}}}", op["id"].as_str().unwrap()),
                &format!("```sh\n{}\n```", op["command"].as_str().unwrap()),
            );
        }
        let deletion = t("在建模视口或大纲选中一个或多个可编辑网格，按 `X` 打开删除菜单，或按 `Delete` / `Backspace` 直接删除。也可右击选择删除。编辑模式下按 `1`、`2`、`3` 选择顶点、边、面，删除顶点或边会连带移除相邻面。删空后可重新添加网格。按 `Ctrl / ⌘ + Z` 撤销。","Select editable meshes in the viewport or outliner. Press `X` for a menu, right-click or use `Delete` / `Backspace` directly. In Edit mode use `1`, `2` or `3` for vertices, edges or faces. Deleting vertices or edges removes incident faces. Add a new mesh to an empty scene or undo with `Ctrl / ⌘ + Z`.");
        let note = if next {
            t(
                "本页跟随 main 分支更新，部分功能可能尚未发布。",
                "This guide follows main and may include unreleased changes.",
            )
        } else {
            t("本手册对应桌面版 0.4.0。使用 main 分支时，可在顶部切换到开发版。", "This manual covers desktop 0.4.0. Switch to the development manual for changes on main.")
        };
        let uv_owners = if next {
            t("编辑模式下可同步多个物体。只会选中参与编辑且可见的物体。在「视图」中开启「固定当前贴图」，其他区域切换材质时，这个 UV 区仍显示原纹理集。固定贴图没有对应的 UV 时，三维选区保持不变。",
              "Edit mode syncs visible objects in the edit session. Choose 视图 → 固定当前贴图 to keep the current texture set in this UV editor when other areas switch materials. If a pinned texture has no matching UVs, the 3D selection stays unchanged.")
        } else {
            t("编辑模式一次同步一个物体。框选跨越几个物体时，留意底栏提示。",
              "Edit mode syncs one object at a time. Check the footer when a box selection spans objects.")
        };
        let uv_scope = if next {
            t("打包和展开按完整岛处理。开启「同步选择」后，默认只处理选区涉及的岛。空选时不会重排。勾选「处理整个纹理集」会纳入隐藏和未参与编辑的物体，仍可保留有固定点的岛。关闭同步时，清空选区或取消勾选「只处理选中的 … 个岛」可处理整个纹理集。",
              "Packing and unwrapping work on whole islands. With 同步选择 enabled, only islands touched by the selection move. An empty selection leaves the layout unchanged. Check 处理整个纹理集 to include hidden objects and objects outside Edit mode. Pinned islands can still stay fixed. With sync off, deselect all or clear 只处理选中的 … 个岛 to process the entire texture set.")
        } else {
            t("选中部分 UV 后，预览会按完整岛计数。勾选「只处理选中的 … 个岛」可固定其余岛。清空选区或取消勾选可处理整个纹理集。",
              "With a partial selection, the preview counts whole islands. Leave 只处理选中的 … 个岛 on to keep the rest fixed. Deselect all or clear the option to process the full texture set.")
        };
        text = text
            .replace("{{uvScope}}", uv_scope)
            .replace("{{uvOwners}}", uv_owners)
            .replace("{{deletion}}", deletion)
            .replace("{{version}}", note)
            .replace("{{keys}}", &key_md);
        let stub = |tag: &str| format!("{{{{{tag}}}}}");
        let mut raw = text.replace(
            &stub("downloads"),
            &format!(
                "[{} {STABLE}](https://github.com/AvroraCL/arachne/releases/tag/v{STABLE})",
                t("下载", "Download")
            ),
        );
        for (tag,zh,eng) in [
     ("start","[安装](install.md) · [第一次改色与出图](first.md) · [第一次与 AI 协作](agent-start.md)","[Install](install.md) · [Your first render](first.md) · [First agent task](agent-start.md)"),
     ("projects","[逐野号](m01.md) · [潮位站](r17.md)","[M-01](m01.md) · [R17](r17.md)"),
     ("tour","[搜索](assets/search.jpg) · [机位](assets/cameras.jpg) · [丝印](assets/top.jpg) · [材质](assets/material.jpg)","[Search](assets/search.jpg) · [Cameras](assets/cameras.jpg) · [Lettering](assets/top.jpg) · [Material](assets/material.jpg)"),
     ("stretch","[校正前](assets/stretch-before.jpg) · [打包预览](assets/stretch-packing.jpg) · [校正后](assets/stretch-after.jpg)","[Before](assets/stretch-before.jpg) · [Packing preview](assets/stretch-packing.jpg) · [After](assets/stretch-after.jpg)"),
     ("marks","[正视](assets/manual-mark.jpg) · [UV 贴图](assets/manual-uv.jpg)","[Surface proportions](assets/manual-mark.jpg) · [UV proportions](assets/manual-uv.jpg)"),
     ("shellCompare","[暖白外壳](assets/m01-before.jpg) · [灰蓝外壳](assets/m01-after.jpg)","[Warm white](assets/m01-before.jpg) · [Blue-gray](assets/m01-after.jpg)"),
     ("compare","[改色前](assets/r-before.jpg) · [改色后](assets/r-after.jpg)","[Before](assets/r-before.jpg) · [After](assets/r-after.jpg)") ]{
      raw=raw.replace(&stub(tag),t(zh,eng));
   }
        // Keep external URLs and command examples intact in the offline guide.
        for (chapter, ..) in CHAPTERS {
            raw = raw.replace(&format!("]({chapter}.html"), &format!("]({chapter}.md"));
        }
        raw = raw.replace("](assets/", &format!("]({root}assets/"));
        // Teaching Markdown must match the verbatim guide in teaching.json.
        if slug != "teaching" {
            let mut parts = raw.split("\n## ");
            let mut anchored = parts.next().unwrap().to_owned();
            for (k, section) in parts.enumerate() {
                anchored += &format!("\n<a id=\"s{}\"></a>\n\n## {section}", k + 1);
            }
            raw = anchored;
        }
        assert!(!raw.contains("{{"));
        write(&dir.join(format!("{slug}.md")), &raw);
        llms += &format!("- [{}]({slug}.md)\n", name(i));
        let mut sections = text.trim_start_matches("# ").split("\n## ");
        let (title, lead) = sections.next().unwrap().split_once('\n').unwrap();
        let mut body = String::new();
        let mut toc = String::new();
        let mut record = |anchor: &str, heading: &str, content: &str| {
            let searchable = content
                .lines()
                .filter(|line| !(line.trim().starts_with("{{") && line.trim().ends_with("}}")))
                .collect::<Vec<_>>()
                .join("\n");
            index.push(json!({
                "url":format!("{slug}.html{anchor}"),
                "title":title,
                "section":heading,
                "text":plain(&searchable)
            }));
        };
        record("", "", lead);
        for (k, part) in sections.enumerate() {
            let (heading, content) = part.split_once('\n').unwrap();
            let id = format!("s{}", k + 1);
            let html = md(content);
            toc += &format!(r##"<a href="#{id}">{heading}</a>"##);
            record(&format!("#{id}"), heading, content);
            body += &format!(
                r##"<section id="{id}"><h2><a href="#{id}">{heading}</a></h2>{html}</section>"##
            );
        }
        for (tag, html) in widgets(en) {
            body = body.replace(&format!("<p>{}</p>", stub(tag)), &html);
        }
        let mut pager = String::new();
        for (other, label, ic) in [
            (i.checked_sub(1), t("上一篇", "Previous"), "left"),
            (Some(i + 1), t("下一篇", "Next"), "right"),
        ] {
            if let Some(j) = other.filter(|&j| j < CHAPTERS.len()) {
                pager += &format!(
                    r#"<a href="{}.html" class="{ic}">{}<span><small>{label}</small>{}</span></a>"#,
                    CHAPTERS[j].0,
                    icon(ic),
                    name(j)
                );
            }
        }
        let header = if i == 0 {
            format!(
                r#"<div class="hero">{}<div class="intro"><h1>{title}</h1>{}<a href="install.html" class="primary">{}{}</a></div></div>"#,
                illustration("cover", "print-cover"),
                md(lead),
                t("开始使用", "Get started"),
                icon("arrow")
            )
        } else {
            // Keep the plate above any figures that precede the first section.
            let (intro, figures) = lead.split_once("\n\n").unwrap_or((lead, ""));
            format!(
                r#"<div class="crumb"><a href="index.html">{}</a> {} {group}</div><h1>{title}</h1>{}{}{}"#,
                t("使用手册", "Manual"),
                icon("right"),
                md(intro),
                illustration("chapter-art", &format!("ch-{slug}")),
                md(figures)
            )
        };
        let search_label = t("搜索手册", "Search manual");
        let mut page = include_str!("page.html").to_string();
        for (key, value) in [
            ("title", title),
            ("slug", slug),
            ("style_version", &style_version),
            ("script_version", &script_version),
            ("header", &header),
            ("body", &body),
            ("toc", &toc),
            ("nav", &nav),
            ("pager", &pager),
            ("lang", t("zh-CN", "en")),
            ("version", version),
            ("release", STABLE),
            ("manual", t("使用手册", "Manual")),
            ("other", t("English", "简体中文")),
            ("abbr", t("EN", "中文")),
            ("alternate", t("en", "zh-CN")),
            (
                "switch",
                &format!("{root}{prefix}{}{slug}.html", t("en/", "")),
            ),
            ("stable", &format!("{root}{}{slug}.html", t("", "en/"))),
            ("next", &format!("{root}next/{}{slug}.html", t("", "en/"))),
            ("dev", t("开发版", "Development")),
            ("search", search_label),
            ("onpage", t("本页目录", "On this page")),
            ("top", t("回到顶部", "Back to top")),
            ("source", t("阅读 Markdown", "View Markdown")),
            ("close", t("关闭", "Close")),
            ("theme", t("切换外观", "Change theme")),
            ("auto", t("跟随系统", "Use system setting")),
            ("light", t("浅色模式", "Light mode")),
            ("dark", t("黑色模式", "Dark mode")),
            ("menu", t("导航", "Navigation")),
            ("repo", t("项目仓库", "Repository")),
            ("filter", t("按操作或按键筛选", "Filter actions or keys")),
            ("feedback", t("反馈问题", "Report an issue")),
            ("notice", if next { note } else { "" }),
            ("root", &root),
        ] {
            page = page.replace(&stub(key), value);
        }
        assert!(!page.contains("{{"), "{slug}: missing template value");
        write(
            &dir.join(format!("{slug}.html")),
            &page.replace("assets/", &format!("{root}assets/")),
        );
    }
    write(&dir.join("llms.txt"), &llms);
    write(
        &dir.join("search.json"),
        &serde_json::to_string(&index).unwrap(),
    );
}

mod widgets;
use widgets::widgets;
