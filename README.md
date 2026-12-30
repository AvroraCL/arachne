<div align="center">

<a href="docs/images/arachne-banner-marble.jpg?raw=true"><img src="docs/images/arachne-banner-marble.jpg" alt="《经纬》大理石胸像与蓝色网格" width="100%"></a>

<a href="docs/images/arachne-banner-vase.jpg?raw=true"><img src="docs/images/arachne-banner-vase.jpg" alt="《釉彩》金色丝线环绕的描金瓷瓶" width="100%"></a>

<a href="docs/images/arachne-banner-horse.jpg?raw=true"><img src="docs/images/arachne-banner-horse.jpg" alt="《驰骋》朱红圆盘前的金马" width="100%"></a>

# 阿拉克涅 Arachne

**以几何为经纬，以图像为丝线，让机器学会编织。**

[![Release 0.5.0](https://img.shields.io/badge/release-0.5.0-586575?style=flat-square&logo=github&logoColor=white)](https://github.com/AvroraCL/arachne/releases/tag/v0.5.0)
[![Windows x64](https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square)](#安装与更新)
[![macOS on Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-333333?style=flat-square&logo=apple&logoColor=white)](#安装与更新)
[![Linux x64 实验版 DEB](https://img.shields.io/badge/Linux%20x64-Experimental-586575?style=flat-square&logo=linux&logoColor=white)](#安装与更新)
[![GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-3D638C?style=flat-square)](LICENSE)

<p align="center">
  <a href="https://upstar.dev/r/AvroraCL/arachne"><picture><source media="(prefers-color-scheme: dark)" srcset="https://upstar.dev/badge/AvroraCL/arachne/day/design-tools-dark.svg"><img alt="Upstar 设计工具日榜冠军 · 2026 年 12 月 15 日" src="https://upstar.dev/badge/AvroraCL/arachne/day/design-tools.svg" height="54"></picture></a>&ensp;
  <a href="https://trendoday.com/github/rising/2026/12/15?entry=%2Favroracl%2Farachne#entry-%2Favroracl%2Farachne" title="Trendoday 新星榜第 14 名 · 2026 年 12 月 15 日"><picture><source media="(prefers-color-scheme: dark)" srcset="https://trendoday.com/badge/github/repo/avroracl/arachne.svg?v=rank-history-3&amp;source=github-rising&amp;date=2026-12-15&amp;theme=dark"><img src="https://trendoday.com/badge/github/repo/avroracl/arachne.svg?v=rank-history-3&amp;source=github-rising&amp;date=2026-12-15" alt="Trendoday 新星榜第 14 名 · 2026 年 12 月 15 日" height="54"></picture></a>
</p>

**AI原生、开放、可扩展的数字内容创作平台（DCC）。**
从工程数据结构与操作语义重新设计人机协同创作，让设计师与AI智能体在统一的可编辑工程中共同完成建模、UV、材质、绘制、动画与渲染。

**下载 0.5.0**　[Windows安装版](https://github.com/AvroraCL/arachne/releases/download/v0.5.0/Arachne-0.5.0-windows-x64-setup.exe)　[Windows便携版](https://github.com/AvroraCL/arachne/releases/download/v0.5.0/Arachne-0.5.0-windows-x64.zip)　[Mac版](https://github.com/AvroraCL/arachne/releases/download/v0.5.0/Arachne-0.5.0-macos-arm64.zip)

**社区插件**　[功能介绍](docs/plugins-overview.zh-CN.md)　[插件开发指南](docs/community-plugins.zh-CN.md)　原生CLI可独立运行，Blender、MCP与Camo按需接入。

**快捷导航**　[为什么是阿拉克涅](#为什么是阿拉克涅) · [练习工程](#从海报里挑一个模型) · [快速体验](#只隐藏版画保留金边) · [安装与更新](#安装与更新) · [实验简报](#实验简报arachne-cli-vs-blender-mcp) · [衍生项目](#衍生项目推荐) · [技术内容](#技术内容) · [贡献者](CONTRIBUTING.md) · [English](README.en.md)

</div>

---

<div align="center">

### 与全球开发者一同，确保开源DCC惠及人类

</div>

---

> [!TIP]
> **第一次使用阿拉克涅？建议先看[在线说明书](https://avroracl.github.io/arachne/)。** 从安装、打开工程到绘制与导出均有分步教程；只想直接创作的用户可跳过文末的技术内容。[English manual](https://avroracl.github.io/arachne/en/)

<div align="center">

<a href="docs/images/arachne-qq-group.png?raw=true"><img src="docs/images/arachne-qq-group.png" width="100%" alt="阿拉克涅的浮士德 QQ 交流群二维码，群号 1139506898"></a>

用 QQ 扫码，或搜索群号 `1139506898` 加入

</div>

## 为什么是阿拉克涅

**为什么要让AI使用一款为人类设计的软件？**

传统数字内容创作（DCC）软件围绕人类的视觉反馈与界面操作建立。尽管通用交换格式可以保留网格、材质参数、层级、变换与动画，图层边界、局部约束与参数化依赖等部分设计意图与编辑约束往往在跨软件交换过程中丢失。当AI智能体通过外部胶水协议操作这类软件时，往往不得不耗费大量上下文去反复试错、重建场景认知，最终交付的也常是一张静态渲染图，人类设计师难以继续接手精修。

阿拉克涅从底层重新思考人类与AI共同生产数字内容的方式，将工程本身构建为面向双方共享的设计执行环境：

| 架构支柱 | 核心能力与工程价值 |
| :--- | :--- |
| **共享底座的GUI与CLI** | 图形工作台与原生Rust CLI共用同一套工程数据、Rust并行计算引擎与WASM内核。设计师在三维视口直接推敲造型、笔触与光影，智能体通过精确寻址的命令行读写同一份工程。 |
| **结构化设计意图** | 通过明确界定的设计原语（部件、局部坐标、材质槽、命名区域、参数化图形、文字与蒙版通道）记录创作意图，使关键约束得以保留、继承与精确执行，在模型迭代后依然维持可编辑性。 |
| **连续可验证的人机协作** | 每次写入均支持修订号条件校验（防止并发覆盖）、结构化JSON回执、离线多视角与单通道预览，以及工作台内的原子撤销与实时接手。人机之间可以反复交接同一份工程。 |
| **跨工作区统一管线** | 在单一工程内贯通三维建模、UV展开与打包、多纹理集与UDIM分层PBR涂装、二维矢量与像素绘制、关键帧及骨骼动画、原生路径追踪出图，减少多软件往返导致的数据扁平化。 |
| **面向智能体的Token经济性** | 通过离线自解释Schema、单清单多材质槽原子提交、局部原位图层替换（`replace`）与精简回执（`--brief`），降低智能体的探索轮次、上下文膨胀与无效返工成本。 |
| **统一插件协议与开放生态** | 借助API 2社区ZIP与AEP 1插件协议，一份命令与参数声明即可同时接入工作台面板、CLI、内置智能体与外部MCP客户端，便于第三方开发者按需扩展垂直领域工具、格式转换器或外部渲染器。 |

### 能力边界与演进阶段

下表列出稳定版已有的功能和长期研究目标。

| 阶段 | 当前覆盖范围 |
| :--- | :--- |
| **已实现（0.5.0稳定版）** | 桌面图形工作台、网格建模与UV编辑、多纹理集分层PBR绘制与UDIM多瓦片绘制、二维绘制、时间轴与动画导出、原生路径追踪与OIDN降噪、原生Rust CLI（查询、修订校验、材质与图层读写、批量预览、历史撤销重做与出图）。 |
| **[0.5.0 新增与改进](https://github.com/AvroraCL/arachne/releases/tag/v0.5.0)** | 用[几何节点](https://avroracl.github.io/arachne/model.html#s21)沿曲线排列零件、按条件分配材质，并把节点组带到其他工程。改进多物体编辑、跨瓦片绘制和关键帧预览。 |
| **长期研究目标** | 通用设计意图表示（DIR）与可执行依赖图、面向三维表面空间关系的语义三方合并、跨入口结构化执行轨迹（SET），以及从重复生产经验自动提炼新设计原语的闭环机制。[查看研究方案](docs/research.zh-CN.md) |

阿拉克涅遵循GPL-3.0协议完全开源、本机运行，致力于降低专业数字内容生产的技术门槛与经济成本。无论你是独立创作者、小型工作室，还是正在构建三维AI工作流与行业插件的开发者，都可以自由使用、审阅并扩展这套基础设施。

## 从海报里挑一个模型

下图是三张海报的局部。点击图下的链接，下载对应的 **3D 练习工程**，每个约 12 MB。

| ![《经纬》大理石胸像与蓝色网格](docs/images/poster-bust.jpg) | ![《釉彩》带有铜版画的描金瓷瓶](docs/images/poster-vase.jpg) | ![《驰骋》深蓝背景上的金马](docs/images/poster-horse.jpg) |
| :---: | :---: | :---: |
| [**经纬**　大理石胸像](examples/poster/bust.arcd?raw=true) | [**釉彩**　青花瓷瓶](examples/poster/vase.arcd?raw=true) | [**驰骋**　金马](examples/poster/horse.arcd?raw=true) |
| 按住 Shift 拖动右键，观察光影 | 分别开关版画、蓝线和金边 | 隐藏「鎏金」，露出白瓷 |

想改海报[《织造》](docs/images/arachne-banner.jpg)？下载 **分层海报工程**，在「绘制」里调整排版、丝线和故障效果。里面的模型已渲染成图片。

[宽幅头图（3∶1，35 MB）](examples/poster/Arachne-README.arcd?raw=true)　[社交分享图（2∶1，38 MB）](examples/poster/Arachne-Social.arcd?raw=true)　[图层说明与素材来源](examples/poster/)

## 只隐藏版画，保留金边

1. 下载上面的《釉彩》。启动阿拉克涅，点「打开工程文件」，选择 `vase.arcd`。
2. 切到「材质」，点右侧「阿拉克涅 铜版画」旁的眼睛。瓶身的版画消失，蓝线和金边保留。再点一次恢复。
3. 按住鼠标中键拖动，看看瓶身另一面。用滚轮放大，检查纹样细节。

![阿拉克涅 0.2.0 材质工作区，左侧是瓷瓶，右侧可分别开关描金、双弦纹和铜版画](docs/images/vase-workbench.jpg)

按 `Ctrl + S`（Mac 用 `⌘ + S`）保存到本机。打开工程文件会创建独立副本，原下载包保持不变。

## 接下来可以做什么

- **做自己的模型**　从立方体开始建模，或导入已有的 GLB、OBJ 模型。[建模入门](https://avroracl.github.io/arachne/model.html)
- **画一套涂装**　直接在模型上画，给不同部位加图案、划痕和磨损，再导出贴图。[材质绘制](https://avroracl.github.io/arachne/materials.html)
- **让作品转起来**　在「动画」里点「创建 360° 转台」，按空格预览，再导出视频。[动画与导出](https://avroracl.github.io/arachne/workspace.html#s6)
- **和 AI 一起改稿**　接入能运行命令的 AI 助手，让它只改指定图层。你可以在工作台里检查、接着画或撤销。[配置 AI 协作](https://avroracl.github.io/arachne/cli.html)　可在「设置 → 插件与工具」启用[内置智能体](docs/agent.zh-CN.md)，再从「窗口」打开。

## 安装与更新

- **Windows 64 位**　运行安装程序。用便携版时先完整解压，再打开 `Arachne.exe`。两个版本均未签名。
- **Mac**　需要 Apple 芯片和 macOS 14 或更新版本。解压后将「阿拉克涅」拖进「应用程序」。此版本使用本地签名，未经 Apple 公证。
- **Linux x64（实验性支持）**　在 Ubuntu 24.04 或 26.04 上[从源码构建 DEB](docs/development.zh-CN.md#桌面打包)。更新时手动安装新版 DEB，暂不接入正式发布渠道。

Windows 和 Mac 用户从 0.1.0 升级时请手动安装 0.5.0。0.2.0、0.2.5、0.3.0、0.3.2、0.3.4 和 0.4.0 用户可在「设置 → 更新中心」管理更新和回滚。回滚软件会保留工程修改，切换版本前建议[导出工程备份](https://avroracl.github.io/arachne/install.html#s4)。

[发布说明](https://github.com/AvroraCL/arachne/releases/tag/v0.5.0)　[功能与快捷键](docs/features.zh-CN.md)　[反馈问题](https://github.com/AvroraCL/arachne/issues)

## 实验简报：Arachne CLI vs Blender MCP

![S-09 Token 换分效率对比图：Arachne CLI 与 Blender MCP 在每万扣除缓存得分、每万输出得分、每分扣缓存消耗与每分费用指数 B 上的对比](docs/images/s09-efficiency-zh.svg)

> **换算方式**（基于下方基础实测指标与三位独立评委盲评均分直接计算）：
> - `每万扣除缓存得分` = 盲评均分 ÷（扣除缓存 Token ÷ 10,000），其中 `扣除缓存 Token` = 未缓存输入 + 模型输出
> - `每万输出得分` = 盲评均分 ÷（模型输出 Token ÷ 10,000）
> - `每分消耗费用指数 B` = 费用指数 B ÷ 盲评均分，其中 `费用指数 B` = 未缓存输入 × 1 + 缓存读取 × 0.1 + 输出 × 8（相对估算模型，非真实 API 账单）

![S-09 基础实测指标对比图：Arachne CLI 与 Blender MCP 在盲评得分、输出 Token、扣除缓存 Token、相对费用指数与耗时上的对比](docs/images/s09-cli-vs-blender-zh.svg)

| ![Arachne CLI 渲染的 S-09 桌面声学信号发生器成品](docs/images/s09-arachne-cli.png) | ![Blender MCP 渲染的 S-09 桌面声学信号发生器成品](docs/images/s09-blender-mcp.png) |
| :---: | :---: |
| **Arachne CLI**（三评委盲评 **93.5 / 100** · 55 个可编辑图层） | **Blender MCP**（三评委盲评 **64.3 / 100** · 静态烘焙贴图） |

在相同模型（`gemini-4-neon-high`）、相同硬件（Apple M6）与统一规格下，由全新空白上下文的 AI 从零完成桌面声学信号发生器 **S-09** 的建模、UV 涂装、无缝弧形摄影棚搭建、三点布光与 `1200 × 900` 64 采样路径追踪渲染。Arachne CLI 组在严格黑盒（`0` 次源码阅读、`0` 次 CLI 报错）条件下自主完成全部流程：三位独立盲评评委均分 **93.5 分**（领先 Blender MCP **+29.2 分**），**Token 换分效率显著更高**——每 1 万扣除缓存 Token 换得 **4.64 分**（Blender MCP `3.43` 分，高 **+35.4%**），按模型输出 Token 算每 1 万输出换得 **15.06 分**（Blender MCP `7.73` 分，高 **+94.8%**），模型输出总量减少 **25.4%**（`62,071` vs `83,216`），相对费用指数 B（`1 : 0.1 : 8`）略低于 Blender MCP（`-1.7%`）；软件实际执行共 **47 秒**（终版渲染加保存仅 **7 秒**），总耗时 **584 秒**、扣除缓存 Token **201,384** 略高于 Blender MCP（`535 秒` / `187,597`，含 3 轮自主试渲精修）。交付的 `.arcd` 工程保留 55 个可编辑图层，独立返工测试验证可在不重建工程的前提下跨槽原位修改并单步撤销还原。

以上为单次冷启动实测结果。完整指标、六维盲评明细、七阶段拆解与独立局部返工记录请在说明书中查看：[在线说明书 · S-09 实测对比](https://avroracl.github.io/arachne/s09.html)　[仓库文档](manual/zh/s09.md)

## 衍生项目推荐

[![Chromove 随形布色 · 直接在 3D 模型上设计涂装](https://raw.githubusercontent.com/HAREKAZE-467/Chromove/main/docs/images/Chromove-J35.png)](https://github.com/HAREKAZE-467/Chromove)

**[HAREKAZE-467](https://github.com/HAREKAZE-467) / [Chromove 随形布色](https://github.com/HAREKAZE-467/Chromove)** —— 基于阿拉克涅继续开发的 3D 模型涂装与贴图创作工具（从《战争雷霆》涂装出发，也适用于载具与各类三维道具）。围绕已有模型的涂装工作流强化了 3D/2D 双视图联动贴花、曲面蒙版、DDS/BLK 导出核对以及悬浮 AI 改稿与盲选对比体验。

---

## 技术内容

> [!NOTE]
> **以下内容面向开发者和研究者。** 如果你只想使用软件，到这里就可以了。需要查操作步骤时，请看[在线说明书](https://avroracl.github.io/arachne/)。

[贡献指南](#贡献指南)　[设计执行环境](#设计执行环境)　[命令行改色](#用-rust-cli-修改瓷瓶纹样)　[研究与实验](#设计意图与协作)　[从源码启动](#从源码启动)　[插件开发与安装](docs/extensions.zh-CN.md)

### 贡献指南

欢迎开发者、3D 创作者与社区衍生项目共同完善阿拉克涅：

- **提交代码与文档**　请先阅读[提交 PR 指南](CONTRIBUTING.md#提交-pr)。小修复可直接提交，大改动先讨论。按[从源码启动](#从源码启动)在本地验证后，集中推送同一轮改动并附上实测结果。核心逻辑优先使用 Rust。
- **社区插件与衍生项目**：欢迎开发独立扩展（见[插件开发指南](docs/community-plugins.zh-CN.md)）或基于 GPL-3.0 协议构建垂直场景衍生项目并向社区分享。
- **非代码参与**：不会写代码同样欢迎通过 [GitHub Issues](https://github.com/AvroraCL/arachne/issues) 提交真实工作流痛点、复现工程或审美交互建议。

完整参与方式、专业顾问与社区贡献者致谢请见 [CONTRIBUTING.md](CONTRIBUTING.md)。

### 设计执行环境

一张渲染图可以展示瓷瓶的外观，却无法告诉 AI 助手哪一层是铜版画、哪一层是描金，以及作者刚刚修改了哪块蒙版。阿拉克涅把这些可编辑对象留在工程里，让设计师和助手通过不同入口操作同一份数据。

| 入口 | 能做什么 | 如何核对 |
| --- | --- | --- |
| 图形工作台 | 选择表面、绘制蒙版、调整材质与灯光 | 在不同机位下检查外观，接手修改或撤销 |
| Rust 命令行（CLI） | 按工程、材质槽、图层和通道定位目标，指定写入所依据的修订号 | 读取 JSON 回执，检查修改范围和保存值，批量导出通道预览 |
| UI 操作脚本 | 通过控件标识驱动工作台，回放笔触和拖拽 | 对工程状态做断言，保存截图，或录制操作演示 |

**设计原语**把一项操作的目标、参数和结果定义清楚。例如，只给选中的零件换材质时，需要先识别哪些零件共用材质槽，再为目标零件派生独立材质。把这段逻辑交给底层工具，助手就能用一次明确的操作表达修改范围。[部件操作与回归测试](workbench/console/native-paint/cli/tests/registered_parts.rs)　[UI 编排与回放](docs/ui-flow.md)

### 用 Rust CLI 修改瓷瓶纹样

目标是把《釉彩》的铜版画从深蓝改为赭色，保留蓝线、金边和釉面反光。先[安装命令行工具](https://avroracl.github.io/arachne/cli.html#s1)，打开一份新的 [vase.arcd](examples/poster/vase.arcd?raw=true)，在「文件 → 工程详情」里找到工程 ID，替换下面的 `PROJECT_ID`。

**1. 查询图层并导出原始预览。** 确认材质槽是「瓷胎」，目标图层的 `editability.color.editable` 为 `true`，并记下 `revision`。

```sh
arachne material inspect --project PROJECT_ID --layer "阿拉克涅 铜版画" --json
arachne material preview --project PROJECT_ID --all-slots --channel all --size 256 --output vase-before
```

**2. 只写颜色，再次导出。** 把 `REVISION` 换成上一步读到的修订号。若期间有人保存了修改，命令会返回 `conflict`。此时应重新查询并核对修改范围。

```sh
arachne material set --project PROJECT_ID --layer "阿拉克涅 铜版画" --color "#824c32" --if-revision REVISION --json
arachne material preview --project PROJECT_ID --all-slots --channel all --size 256 --output vase-after
```

**3. 核对结果。** 检查回执中的 `changes`，确认只有 `values.color`。对比导出贴图，确认双弦纹和其他通道保持不变。

| 原始颜色 `#0e2d62` | 修改后 `#824c32` |
| :---: | :---: |
| ![瓷瓶改色前的颜色贴图，版画和双弦纹均为深蓝色](docs/images/vase-print-before.png) | ![瓷瓶改色后的颜色贴图，版画变为赭色，双弦纹仍为深蓝色](docs/images/vase-print-after.png) |

导出目录须使用新名称。回执能核对工程里改了什么，最终配色仍要回到三维视口里判断。[撤销、重做与保存](docs/cli-modeling.md#撤销重做与保存)　[写入验证代码](workbench/console/tests/material-cli-check.mjs)

### 设计意图与协作

目前已经实现了图层与通道引用、修订校验、操作历史和命令回执。下面三项仍在研究中。

- **设计意图表示（DIR）**。同一圈金边，可能是手绘笔触，也可能是离瓶口固定距离的装饰线。瓶口变形时，两者应该怎样跟随？研究目标是让作者显式声明几何锚点、约束、依赖和手工覆写范围。
- **语义三方合并**。以共同修订为基准，将设计师与助手的修改映射到物体、表面和通道。两人即使修改了不同图层，移动后的版画也可能遮住金边，需要检查空间冲突。
- **结构化执行轨迹（SET）**。把操作、输入输出修订、依赖、耗时与返工原因串起来，区分工具出错和审美调整。跨入口的统一记录仍在设计中，拟由用户按工程主动开启并保存在本机。

### 怎样衡量设计生产力

原研究方案把**模型**与**执行环境**作为两个独立因素。让每个模型分别使用两套工具完成配对任务，固定简报、单位、预算、灯光和机位。先在同一模型内比较两套工具的交付成本，再对比两组差值，检验模型能力是否改变了工具带来的收益。

![双因素实验设计示意图，每个模型分别使用两套工具。图中符号代表待估计的成本。](docs/images/model-harness-design-zh-CN.svg)

评估同时记录几何误差、纹理接缝、盲评结果、缓存命中、失败重试和人工返工时间。跨软件对比还会混入宿主软件与资产格式的差异。要单独验证某项优化的贡献，需要在同一后端一次只改变一个因素，例如是否按需返回可用命令。

[完整研究方案与评价指标](docs/research.zh-CN.md)　[作品级验收示例](docs/design-direction.zh-CN.md)

### 从源码启动

[![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](workbench/console/package.json)
[![Rust 1.89+](https://img.shields.io/badge/Rust-1.89%2B-555555?style=flat-square&logo=rust&logoColor=white)](workbench/console/native-paint/Cargo.toml)

在仓库根目录执行对应平台的命令。使用桌面安装包的用户可以跳过本节。

#### Apple Silicon macOS

需要 macOS 14 或更新版本、Node.js 24+、稳定版 Rust（含 Cargo）和 Xcode Command Line Tools。

```sh
npm --prefix workbench/console ci
cargo run --locked --quiet --manifest-path workbench/console/native-paint/build-tools/Cargo.toml -- native
npm start
```

#### Windows x64

安装 Node.js 24+、稳定版 Rust MSVC 工具链与 Visual Studio C++ 生成工具，在 PowerShell 中运行以下命令。

```powershell
npm.cmd run setup:win
npm.cmd run start:win
```

启动后打开[本机工作台](http://127.0.0.1:8766/)。从源码运行时，Linux x64 可用 `npm --prefix workbench/console run install:chromium:linux` 安装出图浏览器。桌面包已内置浏览器。[渲染依赖与批量预览](docs/development.zh-CN.md)　[工作台与打包说明](WORKBENCH.zh-CN.md)

[返回顶部](#阿拉克涅-arachne)　[贡献指南](CONTRIBUTING.md)　[命令行参考](docs/cli-modeling.md)　[GPL-3.0-only](LICENSE)　[第三方声明](THIRD_PARTY.md)
