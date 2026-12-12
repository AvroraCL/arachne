use super::icon;
pub fn widgets(en: bool) -> Vec<(&'static str, String)> {
    let t = |a: &'static str, b: &'static str| if en { b } else { a };
    let mut start = String::from("<div class=tiles>");
    for (id, ic, z, e, zh, eng) in [
        (
            "install",
            "download",
            "安装与启动",
            "Installation",
            "下载桌面版，打开第一个工程",
            "Install and open a project",
        ),
        (
            "workspace",
            "layout",
            "认识工作区",
            "Workspaces",
            "熟悉视口、面板与导航",
            "Explore editors and navigation",
        ),
        (
            "shortcuts",
            "keys",
            "快捷键速查",
            "Shortcuts",
            "按区域查询常用操作",
            "Find keys by editor",
        ),
    ] {
        start += &format!(
            r#"<a href="{id}.html">{}{}<b>{}</b><small>{}</small></a>"#,
            icon(ic),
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
            r#"<a href="https://github.com/AvroraCL/arachne/releases/download/v0.1.0/Arachne-0.1.0-{file}">{}<b>{os}</b> {label}</a>"#,
            icon("download")
        );
    }
    downloads += &format!(
        r#"<a href="https://github.com/AvroraCL/arachne/releases/tag/v0.1.0">{} {}</a></div>"#,
        icon("diagonal"),
        t("发布说明与校验文件", "Release notes and checksums")
    );
    let mut tour = String::from("<div class=tour>");
    for (i, (id, z, e)) in [
        ("search", "搜索右前腿", "Find the leg"),
        ("cameras", "查找机位", "Find cameras"),
        ("top", "检查丝印", "Check lettering"),
        ("material", "切换材质", "Open Material"),
    ]
    .iter()
    .enumerate()
    {
        tour += &format!(
            r#"<button data-frame="assets/{id}.jpg" aria-pressed="{}">{} · {}</button>"#,
            i == 0,
            i + 1,
            t(z, e)
        );
    }
    tour += &format!(
        r#"</div><img class="demo" src="assets/search.jpg" alt="{}">"#,
        t("搜索右前腿", "Find the leg")
    );
    let compare = format!(
        r#"<div class=compare><img src="assets/r-after.jpg" alt="{}"><img src="assets/r-before.jpg" alt="{}"><input type="range" min="0" max="100" value="50" aria-label="{}"><span>↔</span></div><div class=labels><span>{} · #205453</span><span>{} · #824c32</span></div>"#,
        t("铜棕", "Copper"),
        t("深海绿", "Deep green"),
        t("拖动对比面漆", "Compare finishes"),
        t("修改前", "Before"),
        t("修改后", "After")
    );
    vec![
        ("start", start),
        ("projects", projects),
        ("downloads", downloads),
        ("tour", tour),
        ("compare", compare),
    ]
}
