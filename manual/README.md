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
- 已发布内容与开发版共用正文。尚未发布的变更用版本条件处理，用 `{{development}}` 标出仅开发版可见的后续章节。快捷键表第五项为 true 的条目仅用于开发版。
- 同一章节的局部差异可以分行写成 `{{release 0.4.0}}`、该版本正文、`{{otherwise}}`、新正文、`{{/release}}`。切换正式版后会采用新正文。中英文请同步更新并移除过期分支。
- `operations.json` 是 CLI 示例的唯一来源。用副本检查命令和回执后再更新。每版生成全文索引、Markdown、`llms.txt` 与操作描述。
- `zh/teaching.md` 与 `en/teaching.md` 供智能体直接阅读。两版的 `teaching.json` 和 `arachne ui guide --json` 由同一份 Rust 代码生成，首个 JSON 代码块会成为可下载的 `demo.json`。修改时请用 M-01 副本执行该示例，并重新构建 CLI。
- `screens/` 原图来自仓库示例 M-01 和 R17 的工作台截图。R17 两张图使用同一机位和不同面漆颜色。

## 手册插画与外观

`static/print-*.webp` 来自阿拉克涅 0.4.0 绘制工作区导出的四张分层作品。封面《流釉》取材于项目海报《釉彩》，《分光》用渐变与剪贴图层表现材质。《门廊》和《牵引》分别拼贴了皮拉内西的[《吊桥》](https://commons.wikimedia.org/wiki/File:Giovanni_Battista_Piranesi_-_Le_Carceri_d%27Invenzione_-_Second_Edition_-_1761_-_07_-_The_Drawbridge.jpg)和安东尼奥·坦佩斯塔的[阿拉克涅神话版画](https://commons.wikimedia.org/wiki/File:Minerva_verandert_Arachne_in_een_spin,_RP-P-OB-37.828.jpg)。

更新插画时，封面保留左侧约 43% 给标题，手机端会从右侧取景。三个入口图使用 960 × 432 像素，主体须避开两侧的裁切区域。

各章题图由阿拉克涅绘制工作区分层制作。按页面文件名导出浅色版 `static/ch-<章节名>.webp` 和黑色版 `static/night-ch-<章节名>.webp`，两版均为 1440 × 444。首页的黑色版使用 `night-print-` 前缀。网页只请求当前外观的插画，不对教程中的工程截图和渲染结果调色。页顶的太阳或月亮图标可选择跟随系统、浅色模式或黑色模式。

题图沿用项目中的工程渲染，以及以下历史素材。

- 安装与首次启动使用皮拉内西的[《罗马景观》斗兽场版画](https://commons.wikimedia.org/wiki/File:Giovanni_Battista_Piranesi_-_Views_of_Rome-_The_Colosseum_-_1922.225_-_Cleveland_Museum_of_Art.jpg)。
- 材质与图层使用 [1920 年棉纺织纪录片](<https://commons.wikimedia.org/wiki/File:Filature_et_Tissage_du_coton_(1920).webm>)的织机画面，剪辑章使用迈布里奇的[奔马连续摄影](https://commons.wikimedia.org/wiki/File:Muybridge_race_horse_animated.gif)。
- 首次 AI 协作使用委拉斯开兹的[《纺织女》](<https://commons.wikimedia.org/wiki/File:Vel%C3%A1zquez_-_La_F%C3%A1bula_de_Aracne_o_Las_Hilanderas_(Museo_del_Prado,_1657-58).jpg>)，教学模式使用上文坦佩斯塔版画的全幅构图。

## 自动发布

每次推送到 `main`，[Publish Arachne manual](https://github.com/AvroraCL/arachne/actions/workflows/manual.yml) 都会用 Rust 重新生成中英文手册，检查站内链接，并将 `manual/public/` 发布到 GitHub Pages。检查失败时保留上一次发布的站点。手册发布不修改软件版本，也不创建 GitHub Release。

修改功能时，请在同一次提交中更新对应章节。工作流只负责构建和发布，正文由维护者编写。

在 [revision.txt](https://avroracl.github.io/arachne/revision.txt) 可以查看当前网站对应的提交。需要重新发布时，在上述工作流页面选择 **Run workflow**，分支选 `main`。仓库的 Pages 来源应保持 **GitHub Actions**。旧的 `gh-pages` 分支仅保留历史静态文件。
