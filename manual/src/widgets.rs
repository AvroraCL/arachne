use super::{icon, STABLE};
pub fn widgets(en: bool) -> Vec<(&'static str, String)> {
    let t = |a: &'static str, b: &'static str| if en { b } else { a };
    let mut start = String::from("<div class=tiles>");
    for (id, art, z, e, zh, eng) in [
        (
            "install",
            r#"<img src="assets/gears.svg" alt=""/>"#,
            "安装与启动",
            "Installation",
            "下载桌面版，打开第一个工程",
            "Install and open a project",
        ),
        (
            "first",
            include_str!("art/horse.html"),
            "第一次改色与出图",
            "Your first render",
            "用 M-01 练习选层、改色和保存",
            "Recolor M-01 and save a render",
        ),
        (
            "agent-start",
            r#"<img src="assets/weave.svg" alt=""/>"#,
            "第一次与 AI 协作",
            "Your first agent task",
            "只读检查、授权修改、核对结果",
            "Inspect, approve and verify an edit",
        ),
    ] {
        start += &format!(
            r#"<a href="{id}.html"><div class="plate">{art}</div>{}<b>{}</b><small>{}</small></a>"#,
            icon("diagonal"),
            t(z, e),
            t(zh, eng)
        );
    }
    start += "</div>";
    let mut projects = String::from("<div class=projects>");
    for (id, img, z, e, zh, eng) in [
        (
            "m01",
            "M-01.png",
            "M-01 逐野号",
            "M-01 field rover",
            "给陶瓷外壳换色，用机位检查丝印",
            "Recolor the shell and inspect markings",
        ),
        (
            "r17",
            "r17-tide-station.webp",
            "R17 潮位站",
            "R17 tide station",
            "只改面漆颜色，保留磨损与粗糙度",
            "Change paint while preserving wear",
        ),
    ] {
        projects += &format!(
            r#"<a href="{id}.html"><div><img src="assets/{img}" alt=""/></div>{}<b>{}</b><small>{}</small></a>"#,
            icon("arrow"),
            t(z, e),
            t(zh, eng)
        );
    }
    projects += "</div>";
    let mut downloads = String::from("<div class=downloads>");
    for (file, os, label) in [
        (
            "macos-arm64.zip",
            "macOS",
            t(
                "Apple Silicon · macOS 14 及以上",
                "Apple Silicon · macOS 14+",
            ),
        ),
        (
            "windows-x64-setup.exe",
            "Windows",
            t("x64 · 安装版 EXE", "x64 · Installer EXE"),
        ),
        (
            "windows-x64.zip",
            "Windows",
            t("x64 · 便携版 ZIP", "x64 · Portable ZIP"),
        ),
    ] {
        downloads += &format!(
            r#"<a href="https://github.com/AvroraCL/arachne/releases/download/v{STABLE}/Arachne-{STABLE}-{file}">{}<b>{os}</b> {label}</a>"#,
            icon("download")
        );
    }
    downloads += &format!(
        r#"<a href="https://github.com/AvroraCL/arachne/releases/tag/v{STABLE}">{} {}</a></div>"#,
        icon("diagonal"),
        t("发布说明与校验文件", "Release notes and checksums")
    );
    let tour = frames(
        en,
        &[
            ("search", "搜索右前腿", "Find the leg"),
            ("cameras", "查找机位", "Find cameras"),
            ("top", "检查丝印", "Check lettering"),
            ("material", "切换材质", "Open Material"),
        ],
    );
    let stretch = frames(
        en,
        &[
            ("stretch-before", "校正前 · 4,263", "Before · 4,263"),
            ("stretch-packing", "打包预览", "Packing preview"),
            ("stretch-after", "校正后 · 588", "After · 588"),
        ],
    );
    let marks = frames(
        en,
        &[
            ("manual-mark", "模型表面比例", "Surface proportions"),
            ("manual-uv", "原始 UV 比例", "Texture proportions"),
        ],
    );
    let compare = |project: &str, before: &str, after: &str, left: &str, right: &str| {
        format!(
            r#"<div class=compare><img src="assets/{project}-after.jpg" alt="{after}"><img src="assets/{project}-before.jpg" alt="{before}"><input type="range" min="0" max="100" value="50" aria-label="{}"><span>↔</span></div><div class=labels><span>{} {left}</span><span>{} {right}</span></div>"#,
            t("拖动对比面漆", "Compare finishes"),
            t("修改前", "Before"),
            t("修改后", "After")
        )
    };
    vec![
        ("start", start),
        ("projects", projects),
        ("downloads", downloads),
        ("tour", tour),
        ("stretch", stretch),
        ("marks", marks),
        (
            "compare",
            compare(
                "r",
                t("深海绿", "Deep green"),
                t("铜棕", "Copper"),
                "#205453",
                "#824c32",
            ),
        ),
        (
            "shellCompare",
            compare(
                "m01",
                t("暖白外壳", "Warm white shell"),
                t("灰蓝外壳", "Blue-gray shell"),
                "#E8E4D8",
                "#72869A",
            ),
        ),
    ]
}

fn frames(en: bool, items: &[(&str, &str, &str)]) -> String {
    let mut html = String::from("<div class=tour>");
    for (i, &(id, zh, eng)) in items.iter().enumerate() {
        html += &format!(
            r#"<button data-frame="assets/{id}.jpg" aria-pressed="{}">{} · {}</button>"#,
            i == 0,
            i + 1,
            if en { eng } else { zh }
        );
    }
    let (id, zh, eng) = items[0];
    html += &format!(
        r#"</div><img class="demo" src="assets/{id}.jpg" alt="{}">"#,
        if en { eng } else { zh }
    );
    html
}
