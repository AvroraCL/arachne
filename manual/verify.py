"""Check the static site under a non-root URL before publishing it."""
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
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


class Page(HTMLParser):
    def handle_starttag(self, tag, attrs):
        for key, value in attrs:
            if key in ("href", "src", "data-frame"):
                links.append((page, value))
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
    index = json.loads((folder/"search.json").read_text())
    for row in index:
        check_link(folder/"index.html", row["url"])
    commands = json.loads((folder/"operations.json").read_text())["operations"]
    for item in commands:
        assert item["command"] in (folder/"cli.md").read_text()
    assert {p.stem for p in folder.glob("*.html")} == {p.stem for p in Path("zh").glob("*.md")}
print(f"Verified {len(pages)} pages and {len(links)} HTML links")
