# 阿拉克涅在线手册

[正式版](https://avroracl.github.io/arachne/) · [开发版](https://avroracl.github.io/arachne/next/) · [English](https://avroracl.github.io/arachne/en/)

在此目录使用稳定版 Rust、Python 3.9+。构建时仅复制指定的公开工程和图像。生成目录 `public/` 由构建器维护，请将源文件放在该目录之外。

```sh
cargo run --locked
python3 verify.py
python3 -m http.server 8784 --bind 127.0.0.1 --directory public
```

在浏览器打开 http://127.0.0.1:8784/ 。可选的 `node test.mjs` 使用工作台已有的 Playwright 与 Chromium 测试搜索、移动导航、版本切换与教程。可用 `ARACHNE_BROWSER` 指定 Chromium 可执行文件。

- 在 `zh/` 和 `en/` 同步编辑 Markdown。每篇从一个一级标题开始，接简介和二级标题。章节顺序决定锚点编号。新增章节时同步更新 `src/main.rs` 中的导航与分组。
- 已发布内容与开发版共用正文。尚未发布的变更用版本条件处理，参照 `{{deletion}}`。快捷键表第五项为 true 的条目仅用于开发版。
- `operations.json` 是 CLI 示例的唯一来源。用副本检查命令和回执后再更新。每版生成全文索引、Markdown、`llms.txt` 与操作描述。
- `screens/` 原图来自仓库示例 M-01 和 R17 的工作台截图。R17 两张图使用同一机位和不同面漆颜色。
- 将源码推送到 main 后，在此目录运行 `sh publish.sh`。脚本会核对 main、重新生成并检查站点，然后只把生成目录的内容推送到 gh-pages 分支。GitHub Pages 从该分支根目录发布，不更新软件版本和 GitHub Release。
