## 计划 / Plan

以 [Arachne 0.4.0 的 f5f94a6f](https://github.com/AvroraCL/arachne/commit/f5f94a6f4ed64bb1efff66158b6766100438b8c5) 为基准，把分散在指南、命令和测试里的接口约定整理成一套可检索的文档。贡献者提交改动时，应能从一个接口找到对应需求、源码和验证办法。

**贡献者可以直接提交纯文字 PR。Camo 前端可选。** 两种写法均说明计划、需求、设计与测试，接受相同评审。

先核查行为与已有说明，再补充需求、设计、验证记录和默认 PR 模板。最后用 Camo Translator 的界面风格制作可选的离线阅读器，附一份填好的 PR 示例。请维护者重点检查兼容性结论和实际覆盖范围。改动限于文档、模板和样例，回退时撤销相应提交即可，无需迁移工程。

## 需求 / Requirements

- **R1**　每条需求都能定位到接口两端、设计、实现和验证证据。审查者能从用例反查需求。
- **R2**　插件开发者能区分命令定义与当前能力目录、预览与实际提交，并能选择 CLI 和 MCP 都接受的执行键。
- **R3**　不安装 Camo、生成 HTML 或附图时，也能以纯文字说明四节内容并逐项关联证据。小改动每节可写一句，接口变更须说明兼容、迁移和失败后的状态。
- **R4**　离线阅读器能搜索接口、跳转章节并复制模板或已填写的说明。界面沿用 Camo Translator 的字体、颜色、等高线和按钮，导航使用文字。没有预装字体或网络连接时也可阅读。

## 设计 / Design

**D1 对应 R1。** 在 `docs/interfaces/` 中按 GJB 438C—2021 附录 G、I 分列需求与设计，按 GJB 5000B—2021 的相关实践记录变更、复核和验证证据。保留未验证项，不对组织成熟度作结论。

**D2 对应 R2。** 在 `docs/community-plugins.zh-CN.md` 中拆分两种查询。`plugin schema` 提供 `actions` 和 `receipt`。`plugin capabilities` 提供 `host.capabilities` 和 `plugins[].commands[].input_schema`。补充跨入口执行键的首字符限制。现有协议和脚本保持不变。

**D3 对应 R3。** 从贡献指南和开发说明链接到 `docs/pull-requests.zh-CN.md`，用 `.github/pull_request_template.md` 提示四节内容。贡献者可删除表格，逐行列出需求、改动、检查和结果。维护者依据内容评审，CI 和分支保护不变。

**D4 对应 R4。** 打开 `examples/interface-reader/index.html` 可浏览本示例和空白模板。`build.py` 从仓库 Markdown 生成完整阅读器。两种页面共用同一套主题和交互代码，字体及等高线图保存在 `examples/interface-reader/assets/`。单文件版嵌入相同字节，不访问外部字体服务。

| 前端资产 | 样例内路径 | 使用位置 |
|---|---|---|
| [Camo Translator 0.6.0 主题](https://github.com/MinatoJT/WarThunder-Camo-Translator/blob/51f5e761fd23b7f44ea7a81d75cac533b93725ba/src/desktop/theme.rs) | `assets/camo-theme.css` | 将 egui 配色、间距、网格、分区栏和主按钮转写为 CSS |
| 原版等高线底图 | `assets/title-contours.png` | 页面标题右侧。小屏隐藏，避免遮挡标题 |
| Noto Sans CJK SC Regular 2.004 | `assets/fonts/NotoSansCJKsc-Regular.otf` | 中文正文及标题，来自 Camo 安装包 |
| Ubuntu Light 与 Hack Regular | `assets/fonts/Ubuntu-Light.ttf`、`assets/fonts/Hack-Regular.ttf` | 来自 Camo 所用的 egui 默认字体包，分别用于西文和代码 |

## 测试 / Tests

工作台验证基准为 `f5f94a6f`，环境为 Windows x64、Node.js 24.24.0、Python 3.12.7。原始运行条件与复测过程见 `docs/interfaces/verification.zh-CN.md`。

| 需求 | 检查与证据 | 结论 |
|---|---|---|
| R1 | 核对 7 个上层目标、30 条需求、15 组接口设计及其用例，检查文档链接与锚点 | 对应关系完整 |
| R2 | TC-08、TC-09、TC-10。分别核对预览与提交、查询返回值和执行键规则 | 已测场景通过。执行键差异按两端源码核对 |
| R3 | 对照四节模板和纯文字示例，检查移除表格后能否逐项追踪，复核补丁能否在基准上应用 | 本地检查通过。GitHub 自动填充待合入默认分支后确认 |
| R4 | 对照单文件和目录式页面，检查断网加载、实际渲染字库、搜索、章节跳转、复制及窄屏排版 | 本地浏览器检查通过，嵌入资产与样例文件一致 |

先前的接口验证中，常规 Node 测试 181 项、独立 Camo 测试 4 项、Python 测试 7 项、HTTP 检查 34 项通过，另有 4 个集成脚本正常退出。新增阅读器单独进行浏览器验证。未执行全仓跨平台 CI、真实模型服务、完整 Blender 写回、真实游戏安装或生产更新。
