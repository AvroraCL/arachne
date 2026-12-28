# 从源码启动

[返回首页](../README.md)　[English](development.en.md)

准备提交 PR 时，可参考[简短模板](../.github/pull_request_template.md)。变更命令、事件、插件或工程数据时，可在[接口索引](interfaces/README.md)查找现行约定、源码入口和回归用例。

浏览器版连接本机服务。[源码 ZIP](https://github.com/AvroraCL/arachne/archive/refs/heads/main.zip) · [桌面打包](#桌面打包)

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

源码构建的 `workbench/console/arachne` 与源码工作台默认共用 `workbench/console/data`。升级后请重新构建原生工具。旧版 CLI 写入个人目录的工程仍保留在原处，可用桌面版 CLI 查看，或用 `--data-dir` 指向原数据目录。用 `project list --json` 的 `dataDir` 核对路径。显式指定时，CLI 按 `--data-dir`、`ARACHNE_DATA_DIR`、`ARACHNE_USER_DATA_DIR` 下的 `data` 依次选择。

```sh
./workbench/console/arachne project list --json
./workbench/console/arachne material preview --project ID --all-slots --channel all --size 256 --output m01-preview
```

命令会新建 `m01-preview`，按材质分目录保存 **8 套 × 8 通道，共 64 张 PNG**。`previews.json` 记录修订号、材质名和图片路径。只想对比机身和护套时，把 `--all-slots` 换成 `--slot Porcelain --slot Signal`。再次运行请换一个新目录，已有文件不会被覆盖。

**M-01 本机实测** · 在 Apple Silicon Mac 上用仓库中的工程包测试，每轮打开新副本，预热一次后测量 5 轮。离线导出全部 64 张 256 × 256 预览图的中位耗时为 **86 毫秒**，不含打开工程和核对图片的时间。各轮图片逐张校验一致。耗时会随硬件、模型和材质变化。

按[测速说明](cli-modeling.md#对比命令行耗时)运行 `project_bench`，使用参数 `--archive ../../../examples/m01/M-01.arcd --all-slots --runs 5`。

[更多命令与返工示例](cli-modeling.md) · [撤销、重做与保存](cli-modeling.md#撤销重做与保存)

## 桌面打包

| 平台 | 仓库根目录的构建命令 | 产物 |
| --- | --- | --- |
| Apple Silicon Mac | `npm run package:mac` | [应用与 ZIP](../WORKBENCH.zh-CN.md#构建-mac-应用) |
| Windows x64 | `npm run package:win` | [便携 ZIP](../WORKBENCH.zh-CN.md#windows-x64-桌面版) |
| Linux x64 | `npm run package:linux` | `workbench/console/release/arachne_0.3.0_amd64.deb` 和 SHA-256 校验文件 |

Linux x64 目前为实验性支持。在 Ubuntu 24.04 或 26.04 上打包时，使用 Node.js 24 官方二进制版、稳定版 Rust 和 Cargo。安装 `build-essential xz-utils curl unzip dpkg-dev desktop-file-utils`，在仓库根目录运行 `npm --prefix workbench/console ci`，再执行表中的打包命令。首次打包会下载并校验 Electron 和渲染浏览器。构建器根据本机库生成 DEB 依赖，请在目标发行版上构建。

在安装包所在目录运行 `sudo apt install ./arachne_0.3.0_amd64.deb`，更新时换成新版文件名。安装后从应用菜单或用 `arachne-desktop` 启动，也可直接打开 `.arcd` 文件。包内自带 Node、绘制引擎、CLI 和渲染浏览器。桌面程序与 `arachne project list` 共用 `$XDG_DATA_HOME/arachne/data`，默认目录为 `~/.local/share/arachne/data`。已有的源码工程保留在原位置，可通过导出、打开 `.arcd` 转入桌面版。

**Linux 便携包**。在 Linux x64 上运行 `npm --prefix workbench/console run package:linux:portable`。在 `workbench/console/release` 下用 `sha256sum -c Arachne-*-linux-x64.tar.gz.sha256` 校验后解压。在解压目录运行 **`./arachne-desktop`**，也可用 `./arachne-desktop "/路径/工程.arcd"` 打开工程。命令行入口为 `./arachne`。便携包需要兼容的系统库，不进入签名更新渠道。

启动器优先使用 Electron。系统限制用户命名空间时，可复用系统中权限合规的 Chromium 沙箱助手。缺少可用助手时，启动器会自动用系统 Chrome、Firefox 或 Chromium 打开本机工作台。浏览器使用单独的配置目录，工程和 CLI 共用原有数据目录，关闭窗口后释放本次启动的服务。此模式使用浏览器的文件选择和下载功能。需要原生桌面集成或没有可用浏览器时，请使用 DEB。用 `./arachne-desktop --print-launch-mode` 可查看启动方式。

Linux CI 在 Ubuntu 24.04 和 26.04 上分别构建，先测便携包，再安装 DEB。以普通用户在图形会话中运行 `npm --prefix workbench/console run verify:linux-portable`，无显示器时可加前缀 `xvfb-run -a -s '-screen 0 1640x1040x24'`。测试会校验压缩包，解压到含空格的临时目录，检查实际启动方式、渲染进程沙箱、瓷瓶工程、PNG 渲染、GLB 导出和关闭后的离线 CLI。自动化检查支持 Electron 和系统 Chrome/Chromium。测试不修改 AppArmor 或内核策略。

后台渲染始终要求 Chromium 沙箱。Linux 系统拒绝随包浏览器创建沙箱时，工作台会尝试权限受保护的系统浏览器。若仍无法启动，确认系统浏览器可信后，可在启动前将 `ARACHNE_LINUX_BROWSER_FALLBACK` 设为 `google-chrome-stable`、`chromium` 或 `chromium-browser`。该选项只使用 `/usr/bin/` 下的对应启动器，仍要求沙箱。GitHub 托管的 Ubuntu 测试机显式选用 `google-chrome-stable`。

开发者安装 DEB 后可在图形会话中运行 `npm --prefix workbench/console run verify:linux-desktop`。测试用独立的 XDG 目录打开瓷瓶示例，校验 PNG 和 GLB，并在退出桌面程序后离线导入工程。

## 内置智能体

内置智能体不需要额外的 Python 环境，直接由 `workbench/console` 的 Node 服务提供。使用说明见[内置智能体](agent.zh-CN.md)。

- 单元测试：`npm --prefix workbench/console test`（新增 `tests/agent-*.test.mjs`，使用临时数据目录和本地假 OpenAI 兼容服务，不访问外网、不需要 API key）。
- 端到端浏览器测试：`npm --prefix workbench/console run verify:agent`（需要已构建原生 CLI 与 Playwright Chromium，启动隔离工作台并用假模型服务完成审批、时间线、设置与回滚流程）。
- 修改 `native-paint/desktop_preferences.rs` 的编辑器目录后，需要重新生成 `public/project-transaction-kernel.wasm` 与 `public/uv-selection-kernel.wasm`（命令见 [WORKBENCH.zh-CN.md](../WORKBENCH.zh-CN.md) 的 WebAssembly 说明）。
- 智能体配置与事件保存在工作台数据目录的 `agent-config.json` 与 `agent/projects/<id>.jsonl`；可分别用环境变量 `ARACHNE_AGENT_CONFIG` 之外的 `ARACHNE_LLM_*` / `ARACHNE_AGENT_*` 覆盖，或设置 `ARACHNE_CLI` 指向额外构建的 `arachne` 可执行文件。

## 动画检查图

在 `workbench/console` 安装项目依赖后，直接使用导出的 PNG。第一条命令读取解压后的序列，第二条按指定顺序排列视角图。

```sh
node scripts/frame-sheet.mjs --frames ./frames --count 12 --columns 4 --output review.png
node scripts/frame-sheet.mjs front.png left.png right.png --columns 3 --output views.png
```

序列按 `frame_数字.png` 的原始帧号排序。默认最多取 12 张，在现有文件间均匀抽取，保留首尾和每张原文件名，缺帧不补号。单张序列也能使用。可指定 2 到 64 张、1 到 8 列。输出须为新 PNG，不打开工程，不重新渲染。感谢 [@zdu881 的建议](https://github.com/AvroraCL/arachne/issues/25)。
