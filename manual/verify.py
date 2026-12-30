"""Check the static site under a non-root URL before publishing it."""
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
from hashlib import sha256
import json
import re

root = Path("public").resolve()
pages = {}
links = []


def check_link(base, url):
    target = urlsplit(url)
    if target.scheme == "https":
        return
    assert not target.scheme and not url.startswith("/"), (base, url)
    path = (base.parent / target.path).resolve() if target.path else base
    assert root in path.parents and path.is_file(), (base, url)
    if target.fragment and path.suffix == ".html":
        assert target.fragment in pages[path], (base, url)
    if target.fragment and path.suffix == ".md":
        assert f'id="{target.fragment}"' in path.read_text(), (base, url)


class Page(HTMLParser):
    def handle_starttag(self, tag, attrs):
        for key, value in attrs:
            if key in ("href", "src", "data-frame"):
                links.append((page, value))
            if key == "style" and "--day:" in value:
                day, night = re.findall(r"url\(([^)]+)\)", value)
                assert Path(night).name == "night-" + Path(day).name, page
                if page.stem != "index":
                    assert Path(day).name == f"ch-{page.stem}.webp", page
                links.extend([(page, day), (page, night)])
            if key == "id":
                assert value not in pages[page], (page, value)
                pages[page].add(value)


for page in root.rglob("*.html"):
    pages[page] = set()
    Page().feed(page.read_text())
for base, href in links:
    check_link(base, href)
for folder in [root, root/"en", root/"next", root/"next/en"]:
    for file in [*folder.glob("*.md"), folder/"llms.txt"]:
        for url in re.findall(r"\]\(([^)]+)\)", file.read_text()):
            check_link(file, url)
    search = (folder/"search.json").read_text()
    assert "{{" not in search, folder
    index = json.loads(search)
    # Language and version switching preserve #sN. A valid but shifted link
    # can jump to an unrelated chapter even when every anchor exists.
    zh_folder = folder.parent if folder.name == "en" else folder
    baseline = json.loads((zh_folder/"search.json").read_text())
    assert [r["url"] for r in index] == [r["url"] for r in baseline], folder
    headings = {r["url"]: r["section"] for r in index}
    for url, zh, en in [
        ("model.html#s10", "复制", "Duplicate"),
        ("model.html#s12", "开口", "holes"),
        ("model.html#s13", "切刀", "Knife"),
        ("model.html#s14", "滑移", "Slide"),
        ("materials.html#s11", "换材质", "Assign a material"),
        ("uv.html#s2", "打包", "Pack"),
        ("sequence.html#s4", "权重", "weight"),
        ("cli.html#s13", "GLB", "GLB"),
    ]:
        assert (en if folder.name == "en" else zh) in headings[url], (folder, url)
        assert f'href="{url}"' in (folder/"index.html").read_text(), (folder, url)
    for row in index:
        check_link(folder/"index.html", row["url"])
    commands = json.loads((folder/"operations.json").read_text())["operations"]
    for item in commands:
        assert item["command"] in (folder/"cli.md").read_text()
    version = "main" if "next" in folder.relative_to(root).parts else "0.5.0"
    workspace = (folder/"workspace.md").read_text()
    for feature in ("Shift+K", "Alt+K", "Shift+D"):
        assert feature in workspace, (folder, feature)
    assert 'id="s21"' in (folder/"model.html").read_text()
    assert "imageBoardImport" in {item["id"] for item in commands}
    assert "{{release " not in workspace and "{{otherwise}}" not in workspace
    assert json.loads((folder/"operations.json").read_text())["version"] == version
    downloads = (folder/"install.html").read_text()
    for suffix in ("macos-arm64.zip", "windows-x64-setup.exe", "windows-x64.zip"):
        assert "/releases/download/v0.5.0/Arachne-0.5.0-" + suffix in downloads
    guide = json.loads((folder/"teaching.json").read_text())
    assert guide["lang"] == ("en" if folder.name == "en" else "zh")
    assert guide["guide"] == (folder/"teaching.md").read_text()
    assert guide["example"] == json.loads((folder/"demo.json").read_text())
    assert "(teaching.json)" in (folder/"llms.txt").read_text()
    assert {p.stem for p in folder.glob("*.html")} == {p.stem for p in Path("zh").glob("*.md")}

    assert {"glb", "uiStatus"} <= {op["id"] for op in commands}
    for page in folder.glob("*.html"):
        lang = "zh-CN" if folder.name == "en" else "en"
        html = page.read_text()
        assert f'hreflang="{lang}"' in html, page
        assert html.count("--day:url(") == (4 if page.stem == "index" else 1), page

assert {p.name for p in Path("zh").glob("*.md")} == {p.name for p in Path("en").glob("*.md")}
assert sha256((root/"assets/M-01.arcd").read_bytes()).hexdigest() == (
    "1451045898b29be77d9c4c2e736f0313e9c40c73e76d5a77ef4ab0358f7c95bb"
)
for path in root.rglob("*"):
    assert not path.name.startswith(("handoff", "benchmark", "paired-", "study-", "uv-lettering", "q4-")), path
print(f"Verified {len(pages)} pages and {len(links)} links across both languages and versions")
