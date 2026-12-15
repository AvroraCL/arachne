# 从源码启动

[返回首页](../README.md)　[English](development.en.md)

当前源码版本为 **0.2.0**。浏览器版连接本机服务，桌面版支持 Apple Silicon Mac 和 Windows x64。[源码 ZIP](https://github.com/AvroraCL/arachne/archive/refs/heads/main.zip) · [Mac 打包说明](../WORKBENCH.zh-CN.md#构建-mac-应用) · [Windows 打包说明](../WORKBENCH.zh-CN.md#windows-x64-桌面版)

在仓库根目录执行以下命令：

### Apple Silicon macOS

需要 macOS 14+、Node.js 24+、当前稳定版 Rust（含 Cargo）和 Xcode Command Line Tools。

```sh
npm --prefix workbench/console ci
cargo run --locked --quiet --manifest-path workbench/console/native-paint/build-tools/Cargo.toml -- native
npm start
```

### Windows x64

安装 Node.js 24+、稳定版 Rust MSVC 工具链与 Visual Studio C++ 生成工具，在 PowerShell 中运行：

```powershell
npm.cmd run setup:win
npm.cmd run start:win
```

启动后打开[本机工作台](http://127.0.0.1:8766/)，选择「文件 → 打开工程文件」，载入示例 `.arcd` 或工程 ZIP。

从源码运行时，在仓库根目录安装出图浏览器。桌面包已包含浏览器。

| 平台 | 命令 |
| --- | --- |
| macOS、Windows | `npm --prefix workbench/console exec -- playwright-core install --only-shell chromium` |
| Linux x64 | `npm --prefix workbench/console run install:chromium:linux` |

Linux 安装器使用 `curl` 和 `unzip`，按 Playwright 锁定的版本下载并校验 Chromium Headless Shell。Ubuntu 26.04 也可使用此命令。若设置了 `PLAYWRIGHT_BROWSERS_PATH`，请在安装和运行时使用同一个目录。

如需 OIDN 降噪，运行 `npm --prefix workbench/console run install:oidn`，再在「渲染属性 → 渲染采样」中开启降噪。

## 批量预览材质

打开 [M-01](../examples/m01/) 后，先查询工程列表，把第二条命令中的 `ID` 换成该副本的工程 ID。以下命令从仓库根目录运行。Windows 用户可将程序路径换为 `.\workbench\console\arachne.exe`。

```sh
./workbench/console/arachne --data-dir workbench/console/data project list --json
./workbench/console/arachne --data-dir workbench/console/data material preview --project ID --all-slots --channel all --size 256 --output m01-preview
```

命令会新建 `m01-preview`，按材质分目录保存 **8 套 × 8 通道，共 64 张 PNG**。`previews.json` 记录修订号、材质名和图片路径。只想对比机身和护套时，把 `--all-slots` 换成 `--slot Porcelain --slot Signal`。再次运行请换一个新目录，已有文件不会被覆盖。

**M-01 本机实测** · 在 Apple Silicon Mac 上用仓库中的工程包测试，每轮打开新副本，预热一次后测量 5 轮。离线导出全部 64 张 256 × 256 预览图的中位耗时为 **86 毫秒**，不含打开工程和核对图片的时间。各轮图片逐张校验一致。耗时会随硬件、模型和材质变化。

按[测速说明](cli-modeling.md#对比命令行耗时)运行 `project_bench`，使用参数 `--archive ../../../examples/m01/M-01.arcd --all-slots --runs 5`。

[更多命令与返工示例](cli-modeling.md) · [撤销、重做与保存](cli-modeling.md#撤销重做与保存)

## 内置智能体

内置智能体不需要额外的 Python 环境，直接由 `workbench/console` 的 Node 服务提供。使用说明见[内置智能体](agent.zh-CN.md)。

- 单元测试：`npm --prefix workbench/console test`（新增 `tests/agent-*.test.mjs`，使用临时数据目录和本地假 OpenAI 兼容服务，不访问外网、不需要 API key）。
- 端到端浏览器测试：`npm --prefix workbench/console run verify:agent`（需要已构建原生 CLI 与 Playwright Chromium，启动隔离工作台并用假模型服务完成审批、时间线、设置与回滚流程）。
- 修改 `native-paint/desktop_preferences.rs` 的编辑器目录后，需要重新生成 `public/project-transaction-kernel.wasm` 与 `public/uv-selection-kernel.wasm`（命令见 [WORKBENCH.zh-CN.md](../WORKBENCH.zh-CN.md) 的 WebAssembly 说明）。
- 智能体配置与事件保存在工作台数据目录的 `agent-config.json` 与 `agent/projects/<id>.jsonl`；可分别用环境变量 `ARACHNE_AGENT_CONFIG` 之外的 `ARACHNE_LLM_*` / `ARACHNE_AGENT_*` 覆盖，或设置 `ARACHNE_CLI` 指向额外构建的 `arachne` 可执行文件。
