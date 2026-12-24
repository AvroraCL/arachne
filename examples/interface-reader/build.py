"""Render the committed PR example or a self-contained Arachne reference."""
from __future__ import annotations

import argparse
import base64
import json
import posixpath
import re
from html import escape
from pathlib import Path
from urllib.parse import unquote, urlsplit

from markdown_it import MarkdownIt

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BASE = "f5f94a6f4ed64bb1efff66158b6766100438b8c5"
BLOB = f"https://github.com/AvroraCL/arachne/blob/{BASE}/"
PAGES = {
    "intro": ("现状审查", "docs/interfaces/README.md"),
    "irs": ("接口需求", "docs/interfaces/requirements.zh-CN.md"),
    "idd": ("接口设计", "docs/interfaces/design.zh-CN.md"),
    "vv": ("测试与证据", "docs/interfaces/verification.zh-CN.md"),
    "pr": ("PR 规范", "docs/pull-requests.zh-CN.md"),
    "sample": ("PR 样例", "examples/interface-reader/PR.zh-CN.md"),
    "template": ("PR 模板", ".github/pull_request_template.md"),
}
FILES = {
    "camo-theme.css": ("主题样式", "text/css"),
    "title-contours.png": ("标题等高线", "image/png"),
    "fonts/NotoSansCJKsc-Regular.otf": ("中文字体", "font/otf"),
    "fonts/Ubuntu-Light.ttf": ("西文字体", "font/ttf"),
    "fonts/Hack-Regular.ttf": ("代码字体", "font/ttf"),
    "LICENSE.txt": ("主题许可", "text/plain"),
    "fonts/OFL.txt": ("Noto Sans CJK 许可", "text/plain"),
    "fonts/UFL.txt": ("Ubuntu 字体许可", "text/plain"),
    "fonts/Hack-Regular.txt": ("Hack 字体许可", "text/plain"),
}
# Only the verification appendix needs a details/summary element.
MD = MarkdownIt("commonmark", {"html": False}).enable("table")


def read(path):
    return path.read_text(encoding="utf-8")


def slug(name):
    return re.sub(r"[^\w\- ]", "", name.lower()).replace(" ", "-")


def link(path, href, lookup):
    u = urlsplit(href)
    if u.scheme in ("https", "http"):
        return href
    if u.scheme or u.netloc:
        raise ValueError(href)
    target = posixpath.normpath(posixpath.join(posixpath.dirname(path), unquote(u.path))) if u.path else path
    anchor = unquote(u.fragment)
    if target == "examples/interface-reader/README.md":
        return "#sample"
    if target in lookup:
        return "#" + lookup[target] + ("--" + anchor if anchor else "")
    if not (ROOT / target).resolve().is_relative_to(ROOT) or not (ROOT / target).exists():
        raise ValueError(target)
    return BLOB + target + ("#" + anchor if anchor else "")


def page(key, name, path, lookup):
    raw = read(ROOT / path)
    if key == "template":
        body = ('<section class="sheet"><h2 class="section-bar" id="template--body">GitHub PR 模板</h2>'
                '<p>可在 GitHub 直接提交纯文字 PR。Camo 前端可选，无需附 HTML、截图或字体。'
                '保留四节并用实际内容替换提示，表格可以改为逐行说明。'
                '小改动每节一句即可。<a href="#sample">查看填写示例</a></p>'
                f'<pre id="tpl">{escape(raw)}</pre></section>')
        return "PR 填写模板", "计划、需求、设计、测试", body, [("h2", "template--body", "空白模板")]
    if key == "sample":
        title = "Arachne 接口规范与 PR 提交要求"
        scope = "可选的 Camo 前端样例，也可直接提交纯文字 PR"
    else:
        title, meta, raw = raw.split("\n\n", 2)
        title = title.lstrip("# ")
        scope = meta.strip("*")
        if raw.startswith("[1 范围]"):
            raw = raw.split("\n\n", 1)[1]
    # Rebuild only the known appendix disclosure, leaving other source HTML inert.
    summary = re.search(r"<details>\s*<summary>([^<>]*)</summary>", raw)
    if summary:
        raw = raw.replace(summary[0], "").replace("</details>", "")
    blocks = re.split(r"(?m)(?=^## )", raw)
    toc, body = [], []
    for part in blocks:
        if not part.strip():
            continue
        tokens = MD.parse(part)
        for i, token in enumerate(tokens):
            if token.type == "heading_open":
                text = tokens[i + 1].content
                dest = key + "--" + slug(text)
                token.attrSet("id", dest)
                if token.tag == "h2":
                    token.attrSet("class", "section-bar")
                toc.append((token.tag, dest, text))
            if token.type == "inline":
                for child in token.children or ():
                    if child.type != "link_open":
                        continue
                    href = link(path, child.attrGet("href"), lookup)
                    child.attrSet("href", href)
                    if not href.startswith("#"):
                        child.attrSet("target", "_blank")
                        child.attrSet("rel", "noopener noreferrer")
        html = MD.renderer.render(tokens, MD.options, {})
        html = html.replace("<table>", '<div class="tbl"><table>').replace("</table>", "</table></div>")
        if summary and part.startswith("## 附录 A"):
            html = html.replace("<pre>", "<details><summary>" + escape(summary[1]) + "</summary><pre>", 1)
            html += "</details>"
        body.append('<section class="sheet">' + html.strip() + "</section>")
    return title, scope, "\n".join(body), toc


def render(standalone):
    pages = PAGES if standalone else {k: PAGES[k] for k in ("sample", "template")}
    lookup = {path: k for k, (_, path) in pages.items()}
    nav, views, lists = [], [], []
    for i, (key, (name, path)) in enumerate(pages.items()):
        title, scope, body, headings = page(key, name, path, lookup)
        if not i:
            first, heading, caption = key, title, scope
        nav.append(f'<a class="tab" data-tab="{key}" href="#{key}">{name}</a>')
        views.append(f'<article id="{key}" data-title="{escape(title)}" data-scope="{escape(scope)}" '
                     f'data-tab="{name}"{" hidden" if i else ""}>\n{body}\n</article>')
        items = [f'<a class="{tag}" data-target="{dest}" href="#{dest}">{escape(text)}</a>'
                 for tag, dest, text in headings]
        lists.append(f'<section class="contents" data-list="{key}" hidden>' + "\n".join(items) + "</section>")
    downloads, bundled = [], {}
    for file, (label, mime) in FILES.items():
        href = (f' download="{Path(file).name}"' if standalone
                else f' href="assets/{file}" target="_blank" rel="noopener"')
        downloads.append(f'<a data-file="{file}"{href}>{label}'
                         f'<span>{Path(file).name}</span></a>')
        if standalone:
            binary = (HERE / "assets" / file).read_bytes()
            bundled[file] = [mime, base64.b64encode(binary).decode("ascii")]
    if standalone:
        css = ('<script type="text/plain" id="theme">' + read(HERE / "assets/camo-theme.css")
               + '</script>\n<style>' + read(HERE / "reader.css") + '</style>')
        js = ('<script type="application/json" id="bundled">' + json.dumps(bundled)
              + '</script>\n<script>' + read(HERE / "reader.js") + "</script>")
    else:
        css = '<link rel="stylesheet" href="assets/camo-theme.css">\n<link rel="stylesheet" href="reader.css">'
        js = '<script src="reader.js"></script>'
    script = escape(read(ROOT / PAGES["sample"][1]))
    return f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(heading)}</title>
{css}
</head>
<body>
<header class="toolbar">
  <div class="row">
    <a class="brand" href="#{first}">Arachne</a>
    <span class="note">v0.4.0</span>
    <button id="menu" aria-expanded="false" aria-controls="tabs side">目录与搜索</button>
    <nav id="tabs" aria-label="文档导航">{''.join(nav)}</nav>
  </div>
</header>
<div class="banner"><div class="row">
  <h1 id="title">{escape(heading)}</h1>
  <p id="scope">{escape(caption)}</p>
</div></div>
<div class="row workspace">
  <main>{''.join(views)}</main>
  <aside id="side">
    <div class="sheet search">
      <label for="q">全文搜索</label>
      <input id="q" type="search" placeholder="{'搜索接口编号、字段或命令' if standalone else '搜索说明或模板'}" autocomplete="off">
      <div id="hits" aria-live="polite" hidden></div>
    </div>
    <div class="sheet">
      <h2 class="section-bar">本页目录</h2>
      {''.join(lists)}
    </div>
    <div class="sheet assets" id="assets" hidden>
      <h2>前端资产</h2>
      <p class="note">Camo Translator 0.6.0</p>
      {''.join(downloads)}
    </div>
  </aside>
</div>
<footer class="action-bar">
  <div class="row">
    <span class="base">上游版本 <a href="https://github.com/AvroraCL/arachne/commit/{BASE}" target="_blank" rel="noopener">f5f94a6f</a></span>
    <button id="top">返回顶部</button>
    <button id="print">打印本页</button>
    <span class="space" aria-hidden="true"></span>
    <button class="primary" id="copy" aria-live="polite">复制 PR 模板</button>
  </div>
</footer>
<dialog id="manual">
  <label for="raw">请复制选中的 Markdown</label>
  <textarea id="raw" readonly></textarea>
  <button id="close">关闭</button>
</dialog>
<pre id="draft" hidden>{script}</pre>
{js}
</body>
</html>
"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--standalone", type=Path, help="Write a complete offline reader to this file")
    parser.add_argument("--check", action="store_true", help="Compare the checked-in example with its sources")
    args = parser.parse_args()
    example = HERE / "index.html"
    if args.check:
        if read(example) != render(False):
            raise SystemExit("Regenerate examples/interface-reader/index.html")
    if args.standalone:
        args.standalone.write_text(render(True), encoding="utf-8", newline="\n")
    elif not args.check:
        example.write_text(render(False), encoding="utf-8", newline="\n")
