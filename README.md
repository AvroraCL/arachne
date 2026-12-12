<div align="center">

<img src="workbench/console/public/arachne-icon.png" alt="Arachne" width="88" height="88">

# 阿拉克涅 · Arachne

*以几何为经纬，以图像为丝线，让机器学会编织。*

[![Source version 0.1.0](https://img.shields.io/badge/source-0.1.0-586575?style=flat-square&logo=github&logoColor=white)](package.json)
[![macOS on Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-333333?style=flat-square&logo=apple&logoColor=white)](#apple-silicon-macos)
[![Windows x64](https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square)](#windows-x64)
[![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](#从源码启动)
[![Rust 1.89+](https://img.shields.io/badge/Rust-1.89%2B-555555?style=flat-square&logo=rust&logoColor=white)](#从源码启动)
[![GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-3D638C?style=flat-square)](LICENSE)

[English](README.en.md) · [下载](#下载桌面版) · [在线手册](https://avroracl.github.io/arachne/) · [详细说明](WORKBENCH.zh-CN.md) · [核心能力](#一件作品从造型到交付) · [可编辑作品](#打开作品看看) · [批量预览](#批量预览材质) · [从源码启动](#从源码启动) · [研究与实验](#设计执行环境)

</div>

**Arachne 是面向设计师与 AI 智能体（AI agent）的本地原生设计工作台。** 三维建模、基于物理的渲染（PBR）材质涂装、二维图像绘制与路径追踪出图都在同一份可编辑工程里完成，底层计算与命令行接口由 Rust 原生驱动。

它同时也是研究 **AI 原生设计执行环境** 的实验平台：设计师在视口里看到的部件，智能体能否准确寻址？智能体改过的表面，设计师能否随时接手续画？下面的真实工程可以直接下载打开，检验这两件事。

![Arachne 材质工作区。视口里是深海绿色的 R17 潮位站接线盒，右侧为 Substance 3D Painter 风格材质图层栈，展开了露铝磨损、表面噪声、涂装锚点与行内混合/不透明度控件。](docs/images/r17-workbench.png)

*R17 潮位站接线盒，截自工作台 4K 实时材质视口。盖边露出的铝、卡扣碰伤锚点和盖上的丝网校准字都保留在可编辑图层中。* [下载这份可编辑工程](examples/tide-station-r17.zip?raw=true)

---

## 一件作品，从造型到交付

- **建模与场景。** 从基础体、SVG 轮廓或 GLB 起步。用挤出、倒角、环切、阵列和布尔工具修改网格，右键切换平滑、平直或自动平滑渲染。
- **UV 编辑。** 自动展开或重新打包当前纹理集，先预览布局再应用。已有贴图、蒙版和笔触会随模型表面重新定位。右侧栏浮在画布上，开合时保持缩放和位置。
- **材质与绘制。** 每套材质都有独立的图层和蒙版。用边缘磨损、噪声、渐变和锚点叠加细节，也可以把二维画布中的文字和笔触绑定到材质通道，直接在模型上检查接缝。
- **相机与出图。** 在取景框下方切换机位、选择构图参考线、调整输出分辨率。开启视口降噪后，保持镜头静止。达到设定的起始采样数时，OIDN 就会开始降噪，采样继续进行。WebGPU 不可用时改用普通降噪。支持导出 PNG、线性 OpenEXR、GLB 和 4K PBR 贴图。
- **Rust 命令行。** 查询部件、修改材质、批量预览或另存工程。工作台关闭后也能查看历史、撤销和重做。写入时可指定工程修订号，避免覆盖别人的修改。

<details>
<summary><strong>高频操作速查（视口 / 材质 / 建模 / UV）</strong></summary>

| 场景 | 快捷操作 | 说明 |
| --- | --- | --- |
| 3D 视口浏览 | `中键` / `Shift + 中键` / `滚轮` | 旋转视角 / 平移 / 缩放 |
| 材质扫光检查 | `Shift + 右键拖动` | 实时旋转视口环境光（HDRI），检查高光与粗糙度 |
| 笔刷实时调节 | `Ctrl + 右键拖动`（或 `[` / `]`） | 左右拖动调笔刷半径、上下拖动调硬度；`X` 切换蒙版黑白 |
| 单通道检查 | `C` / `M` | 循环查看颜色、粗糙度、金属度、法线等单通道 / 返回完整材质 |
| 材质图层栈 | `Alt + 点击` 通道开关 / 眼睛 / 蒙版 | 独选单通道 / 独显图层 / 单独查看蒙版灰度；`Delete` 按焦点删效果、蒙版或图层 |
| UV 编辑器 | `U` / `Ctrl + P`（Mac 用 `⌘ + P`） / `N` | 自动展开 / 自动打包 / 开合右侧栏 |
| 建模与场景 | `Tab` / `G` `R` `S` / `Shift + A` | 切换物体与编辑模式 / 移动旋转缩放 / 添加网格、灯光与摄像机 |

</details>

---

## 打开作品看看

### M-01 逐野号 · 四足科考机器人

[下载可编辑工程（.arcd）](examples/m01/M-01.arcd?raw=true) · [查看渲染图和制作说明](examples/m01/)

![M-01 逐野号，暖白机身、橙色护套和青蓝色双目传感器](examples/m01/M-01.png)

选择「文件 → 打开工程文件」，载入 `M-01.arcd`。工作台会创建一份独立副本，里面有 **80 个部件、8 套纹理集和 6 个机位**。

1. **改外壳颜色。** 在「材质」中选 `Porcelain`，修改「暖白 · 陶瓷面漆」。切换到 `Signal` 可单独调节橙色护套。
2. **检查丝印。** 进入「俯视 · 检修盖丝印」机位，开关编号和斜纹图层，查看它们在盖板上的位置。
3. **对比灯光。** 切到「黄昏 · 双目巡航」观察传感器，再选「逐野 · 三分之四正面」恢复初始布光。

### R17 接线盒 · 只换面漆颜色

打开上面的 R17 示例。在材质区找到「01 · 深海绿粉末面漆」，可以直接点色块改色；装好 Rust CLI 后，也可以让智能体对同一工程执行下面两条命令——第一条核查这一层及可改通道，第二条只改面漆颜色：

```sh
arachne material inspect --name "潮位站 R17 · 季检后的遥测接线盒" --layer "01 · 深海绿粉末面漆" --json
arachne material set --name "潮位站 R17 · 季检后的遥测接线盒" --layer "01 · 深海绿粉末面漆" --color "#824c32" --json
```

在这份工程里，外壳材质槽 `Housing` 有 49 个图层条目。改色命令精确定位到指定面漆层，写入后从正式保存的工程读回新值，并核对其余涂装数据未被扰动。若另一位作者同时在编辑，给写入加上 `--if-revision` 与刚查到的修订号即可：对方先保存时命令会报冲突，设计师刚补的那一笔不会被过期指令盖掉。

![R17 面漆改色前后的 UV 预览。每张图有 262,144 个像素，颜色变化 258,993 个，粗糙度变化 0 个。](docs/images/r17-edit-zh-CN.webp)

*实测 · 面漆从 `#205453` 换为 `#824c32`。两次导出使用同一材质槽、通道和 512 × 512 分辨率。逐像素比较 RGBA，任一分量改变计一次（分母包含 UV 岛外像素，不代表机壳表面积占比）。*

如果反馈变成“让这层漆更亮一些”，查询会发现粗糙度由贴图驱动，直接写入单一数值会被拒绝——此时回到工作台，设计师可以快速定位到智能体改过的图层，在灯光下判断是整片面漆磨光还是只在常被手碰的部位提亮，或一键撤销这次改色。[CLI 安装说明](workbench/console/release-support/使用说明.md#终端操作材质) · [更多命令与返工示例](docs/cli-modeling.md)

### Mavic 4 Pro · 涂装后再改镜座

这件按公开照片估形的外观习作包含两次跨入口返工：作者先在工作台将右侧云台轴盖缩至初版直径的 78%，并在盖边放置白/琥珀校准标记；随后在「Infinity · 镜组」机位下发现主摄可以再往里收，于是回到建模源稿把镜座内缩量从 `1.8` 调到 `2.5` 并重新生成 GLB。

在原工程选择「文件 → 更新工程模型」，工作台会在新模型上重放缩盖步骤，校准标记继续沿用原 UV 区域；回到同一机位即可对比镜片前多出的内壁与标记间距。撤销更新时镜座回到上一版，先前的缩盖、标记、机位、灯光与粗糙度蒙版全部保留。

该流程适用于保留物体层级、材质槽、三角形索引与原 UV 的返工；若源稿与工作台改到同一组绝对顶点，更新会明确指出冲突物体。[精修工程 ZIP](examples/mavic-4-pro-studio.zip?raw=true) · [建模源稿、旧版与复现步骤](examples/mavic-4-pro-studio/README.md)

![Mavic 4 Pro 云台同机位返工对照，可观察镜座深度和侧盖标记](docs/images/mavic-4-pro-projection-update.webp)

### 汐羽 04 · 从轮廓到涂装

这台海岸巡检机由原创 SVG 轮廓挤出机壳与机臂：握持区被手套磨亮，散热盖边积了盐，检修口旁留着开盖细划。打开工程分别开关这三个材质层，能直观看到每一层的程序化蒙版与通道贡献。[机盖特写](docs/images/tidewing-04-hatch.webp) · [轮廓 SVG](examples/tidewing-04.svg) · [可编辑工程 ZIP](examples/tidewing-04.zip?raw=true)

---

## 下载桌面版

**Windows x64 0.1.0** · [安装版](https://github.com/AvroraCL/arachne/releases/download/v0.1.0/Arachne-0.1.0-windows-x64-setup.exe) · [便携版 ZIP](https://github.com/AvroraCL/arachne/releases/download/v0.1.0/Arachne-0.1.0-windows-x64.zip)。两种版本均未签名。使用便携版时，请完整解压后双击 `Arachne.exe`。

[下载 Mac 版 0.1.0](https://github.com/AvroraCL/arachne/releases/download/v0.1.0/Arachne-0.1.0-macos-arm64.zip)（Apple Silicon，macOS 14 及以上）。本版采用本地签名，未经 Apple 公证。

## 从源码启动

当前源码版本为 **0.1.0**。浏览器版连接本机服务，桌面版支持 Apple Silicon Mac 和 Windows x64。[源码 ZIP](https://github.com/AvroraCL/arachne/archive/refs/heads/main.zip) · [Mac 打包说明](WORKBENCH.zh-CN.md#构建-mac-应用) · [Windows 打包说明](WORKBENCH.zh-CN.md#windows-x64-桌面版)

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

在新终端中运行第一条命令，为正式出图安装 Chromium。要在正式出图时使用 OIDN，再运行第二条命令，并在「渲染属性 → 渲染采样」中单独开启降噪。

```sh
npm --prefix workbench/console exec -- playwright-core install --only-shell chromium
npm --prefix workbench/console run install:oidn
```

## 批量预览材质

打开 M-01 后，先查询工程列表，把第二条命令中的 `ID` 换成该副本的工程 ID。以下命令从仓库根目录运行。Windows 用户可将程序路径换为 `.\workbench\console\arachne.exe`。

```sh
./workbench/console/arachne --data-dir workbench/console/data project list --json
./workbench/console/arachne --data-dir workbench/console/data material preview --project ID --all-slots --channel all --size 256 --output m01-preview
```

命令会新建 `m01-preview`，按材质分目录保存 **8 套 × 8 通道，共 64 张 PNG**。`previews.json` 记录修订号、材质名和图片路径。只想对比机身和护套时，把 `--all-slots` 换成 `--slot Porcelain --slot Signal`。再次运行请换一个新目录，已有文件不会被覆盖。

**M-01 本机实测** · 在 Apple Silicon Mac 上用仓库中的工程包测试，每轮打开新副本，预热一次后测量 5 轮。离线导出全部 64 张 256 × 256 预览图的中位耗时为 **86 毫秒**，不含打开工程和核对图片的时间。各轮图片逐张校验一致。耗时会随硬件、模型和材质变化。

按[测速说明](docs/cli-modeling.md#对比命令行耗时)运行 `project_bench`，使用参数 `--archive ../../../examples/m01/M-01.arcd --all-slots --runs 5`。

[更多命令与返工示例](docs/cli-modeling.md) · [撤销、重做与保存](docs/cli-modeling.md#撤销重做与保存)

---

## 设计执行环境

> **核心问题**：导出的网格与贴图只保留了“最终结果”，却丢掉了结构、意图与可编辑边界。人类设计师靠记忆补齐这些关系，AI 智能体则只能靠反复推理和试错重建上下文。

传统数字内容创作（DCC）软件围绕人的视觉反馈组织：在 Blender 里选盖板边、在 Substance 3D Painter 里沿凸边画磨损、在 Photoshop 里排编号。只看导出文件，很难知道开盖会碰到哪条边、哪段编号还能改字、哪一版 UV 对应已经签样的漆面。即便智能体每一步都点对，也容易交回一张好看的图和一份难以二次修改的工程。

**设计执行环境（Design Execution Harness）**是本文对一组基础能力的统称：它决定操作者能观察哪些工程事实、能表达哪些原子动作、动作在哪一版数据上成立，以及如何核对或撤销结果。人和智能体共享同一套工程对象与操作语义，各自走最顺手的入口：

- **图形工作台（GUI）**：用于选表面、画蒙版、扫光看高光，随时定位并接手智能体刚改过的材质层。
- **原生 Rust CLI**：按工程 ID、部件、材质槽、图层与通道精确寻址，支持异步执行、修订条件写入、历史撤销/重做、素材文字与三维出图，返回可程序化核对的 JSON 回执。
- **外部协议对照（如 MCP）**：在后文的对照实验中，固定版本的 Blender MCP 作为通用外部协议入口参与对比；共享材质派生与过期写入保护仍取决于底层软件语义。[MCP 工具规范](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)

**设计原语（Design Primitive）**是目标、参数与结果都明确界定的操作——例如让两枚零件绕安装座局部轴同步旋转，或从共享材质槽派生独立材质仅替换选中脚垫。原语把坐标系、父子关系与材质绑定内化进工程数据，从而显著扩大模型在有限预算内**能够表达并验证的设计方案空间**。[已登记部件的返工命令](docs/cli-modeling.md) · [几何与材质回归用例](workbench/console/native-paint/cli/tests/registered_parts.rs)

### 实现与研究状态

| 状态 | 范围 |
| --- | --- |
| **已实现** | 建模、UV 展开与打包、分层绘制、Rust 并行烘焙与 BVH 几何引擎。Rust CLI 支持查询、修订校验、材质写入与回读、批量预览、历史操作及出图。[写入验证](workbench/console/tests/material-cli-check.mjs) |
| **实验性实现** | 在工程 ZIP 副本上按部件局部坐标变换、派生材质并重开核对。[归档实现](workbench/console/native-paint/cli/archive_parts.rs) |
| **正在研究** | 按目标逐步暴露可用操作与参数、材质/蒙版工具间路由，以及设计意图表示（DIR）、结构化执行轨迹（SET）与模型—环境交互实验。 |
| **长期研究** | 跨拓扑语义合并、跨资产技能晋升，以及经设计师审核的原语扩展机制。 |

每一次材质写入都遵循「定位目标与修订 → 联合校验提交 → 读回保存状态」的闭环：过期修订会被拒绝，已提交修改可在工作台一键撤销。回执证明“程序状态写对了”，最终仍由成品视图判断“是否符合设计简报”。外部交换继续沿用 GLB、PNG、OpenEXR 等通用格式，视口、布尔、编解码与路径追踪复用成熟开源组件。[第三方组件与许可](THIRD_PARTY.md)

## 设计意图与协作

### 设计意图表示（Design Intent Representation，DIR）

*正在研究 · 核心论点：**最终像素无法唯一反推创作意图。***

车门上一条拉花的最终像素，可能来自手绘、贴花，也可能来自受门缝约束的程序图案——三者成像完全相同，但车门加宽后应有截然不同的表现。DIR 旨在建立作者可声明、可核查、可修订的中间表示，显式保存语义身份（如“右侧维修盖编号”）、几何锚点与局部坐标系、材质属性、依赖关系、约束条件以及人工覆写范围。

以“拉花换色，保留磨损”为例：编号不跨门缝是硬约束，边距是带容差的软目标；漆层管颜色、磨损蒙版管露底，作者补画的划痕作为独立覆写保留。拟议的**可执行设计依赖图**将这些声明接到增量计算上：改色仅令依赖色值的合成与预览失效；改门缝则重新求解编号位置并核查划痕依附表面。

全量求值提供增量编译的正确性基准；“协调”“陈旧”等审美词要落地为可复现操作，则必须显式给出单位、参照物、容差与歧义裁决点。当前工程已具备通道引用与操作历史，通用 DIR 求解器仍是研究目标。[增量计算参考：Mokhov、Mitchell 与 Peyton Jones，2018](https://simon.peytonjones.org/build-systems-a-la-carte/)

### 语义三方合并（Semantic Three-Way Merge）

*长期研究方向 · 核心论点：**设计合并不仅比较文件差异，还必须检查改动在三维表面上的空间与语义相遇。***

设 **Base** 是双方打开的同一版云台，**Human Patch** 是设计师在盖边补的掉漆，**Agent Patch** 是智能体提交的缩盖与移标记。两份改动即使写在不同数据段里，也可能让标记挡住螺钉；反过来，触及同一片 UV 的改色与粗糙度调整却往往可以无冲突并存。[Git 三方合并](https://git-scm.com/docs/git-merge) · [OpenUSD 的图层与意见组合](https://openusd.org/release/glossary.html)

研究方案先将两份补丁映射到对象、通道和表面区域，再定位失效依赖：局部笔触保持相对表面的绑定，整组缩放传递子物体继承变换。几何锚点与“盖边”等语义锚点一致时，可预览局部重投影并检查间距、跨缝与遮挡；若发生重拓扑、重排 UV 或多候选表面歧义，则把原覆写、候选方案与冲突区交给作者裁决。上文 Mavic 工程展示了**表面对应已知**时的操作重放，是迈向通用语义合并的起点。

## 创作过程怎样产生可复用的知识

### 结构化执行轨迹（SET）

*正在研究 · 核心论点：**光靠撤销次数无法区分“改错”和“审美微调”。***

结构化执行轨迹（Structured Execution Trace）将每次编辑记为带因果链的事件：串联操作者、输入/输出修订、操作类型与参数、耗时、模型与可核算成本，以及前序依赖，并区分“显式意图 / 系统推断 / 未知”。例如改色回读成功后，设计师调淡划痕可能是补救失误，也可能是配新色后的审美决定。当前建模历史、CLI 回执与修订校验已提供局部证据，跨入口统一 SET 仍在设计阶段。[W3C PROV-DM 溯源模型](https://www.w3.org/TR/prov-dm/)

过程回放要求同时固定输入资产、工具版本与随机种子/采样设置，以沿因果链区分选错目标、数据过期、工具失效与审美返工。鉴于商业工程轨迹本身可能泄露造型与工艺，拟议采集严格遵循**本地存储、按项目显式开启、随时可删**原则：默认分析只保留目标类型、变更摘要与成本；几何、纹理、提示词与客户信息须另行授权方可导出。

### 从技能到设计原语

*长期研究方向 · 核心论点：**生产过程中反复出现的手工修复，正是底层缺失设计原语的信号。***

单块盖板的贴花坐标属于资产级经验，同系列字高与安全间距属于项目级规则，唯有在留出资产（不同尺寸、朝向与 UV）上依然成立的参数化过程，才有资格晋升为全局技能。

可借用**最小描述长度（MDL）**思想，比较“技能定义 + 调用参数 + 例外补丁”与“逐次记录原始操作”的编码长度来筛选候选，再以质量、节省的人工工时和维护成本决定晋升或淘汰。[Grünwald 的 MDL 教程](https://homepages.cwi.nl/~pdg/ftp/mdlintro.pdf) · [DreamCoder 程序抽象研究](https://arxiv.org/abs/2006.08381)

当多份轨迹反复出现作者手工重建同一种局部坐标关系时，即可提炼新的设计原语，在隔离工程中对比像素/几何误差、耗时与内存，经设计师审核行为与撤销边界后合入工具——这就是“生产过程反哺生产工具”。

## 怎样衡量设计生产力

### 模型与执行环境的双因素实验

*正在研究 · 核心假设：**强模型与原生设计执行环境之间存在非平凡的交互效应。***

单次推理更贵的模型可能更准确理解“保留原蒙版”，减少无效试错与人工返工，反而压低总交付成本；原生环境也可能放大这种能力，让模型在同等预算内检验更多方案。反之，更强的模型也可能擅长从通用接口重建上下文，缩小专用环境的相对优势。软件工程中的智能体接口效应已有实证研究，三维图形设计需要独立测量。[Yang 等，SWE-agent](https://arxiv.org/abs/2405.15793)

拟议实验以**模型**和**执行环境**为双因素：同一批模型分别在 Arachne 原生环境与固定版本的 Blender MCP 上完成等价可编辑资产任务，固定简报、单位、材质校准、权限、预算与机位。[Blender MCP 对照工具](https://github.com/ahujasid/mcp-for-blender)

![配对实验设计。两种模型分别使用 Arachne 和 Blender MCP。同一模型内先求交付成本差，再比较两个模型的成本差。](docs/images/model-harness-design-zh-CN.svg)

*实验设计 · 图中符号表示待估计的平均交付成本。按行比较环境，按列比较模型；两行差值之差给出成本尺度上的交互效应，主效应分别跨另一因素取平均。*

由于跨软件对比会混入宿主与资产表示差异，机制归因需在同一 Arachne 后端做**单因素消融实验**（如拆分联合查询、去掉回执核对摘要、对比全量命令列表与按需展开），保持执行能力、修订保护和独立评分器一致；某侧无法表达任务时单列能力覆盖与失败原因。

### 从工程正确性到商业交付

拟议基准测试覆盖改色、镜组返工、规格建模与开放创作四类任务，开跑前固定受保护元素、交付格式与评分细则：

| 评价维度 | 测量办法 |
| --- | --- |
| **几何与约束** | 在统一坐标系与单位下测量位移、轴角误差和曲面偏差；区分可编辑区与受保护区，分别报告硬约束违背与软容差偏移。 |
| **纹理与视角** | 固定过滤、色彩空间与纹素密度，采样连续接缝两侧（排除刻意材质分界）；在固定机位与灯光下核查标记位置、遮挡与多视角一致性。 |
| **艺术表现** | 专业设计师盲评随机交换左右的同机位成对作品，逐项判断结构可读性与磨损贴合度；记录平局与分歧，单独报告审美偏好。 |
| **生产效率** | 拆分输入、输出与推理 token（注明缓存口径）；将查询、执行、核对、重试与人工介入纳入统计，保留失败与超时样本，渲染单独计时。 |
| **交付成本** | 区分“交稿至验收”的人工修正耗时与“领题至验收”的总历时（time-to-ship）；按声明费率核算推理、算力与人工成本，未交付试次计入失败率。 |

实验按资产配对并随机化顺序，锁定模型/工具版本、预算、灯光与可控随机种子，以预实验波动确定样本规模，按独立资产聚类报告效应量与置信区间。在达标方案上绘制成本—工期—质量的**帕累托前沿**，识别至少一项更优且其余不退化的选择。注：上文 R17 像素对照仅验证单次编辑的局部性质，不等同于上述实验估计。[作品级验收示例](docs/design-direction.zh-CN.md)

---

## 参与项目

如果实际制作中有一步特别费劲，欢迎带一份可公开的小工程或前后对照图来提 Issue，写清想改哪里、哪些部分必须保留以及在哪一步卡住；也欢迎直接提交修复、示例工程或文档改进。[反馈问题](https://github.com/AvroraCL/arachne/issues) · [提交改动](https://github.com/AvroraCL/arachne/pulls)

Arachne 自有源码采用 GPL-3.0-only 许可，随附的开源组件与字体保留各自许可。[许可证](LICENSE) · [第三方声明](THIRD_PARTY.md)
