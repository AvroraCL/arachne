# Arachne 社区插件系统

设想你要把一批工程交给客户。你打开「工程交付清单」，填上客户指定的标题，选择是否包含修订号，就能导出 JSON。下次可以把同一件事交给 Agent。它能查到插件、知道缺哪个参数、向你提问，导出后还能回读文件核对结果。两种操作共用一份命令定义。

这套系统面向所有社区开发者。一个工具可以从两个文件开始，逐步接入工作台侧栏、命令行、内置智能体和外部 MCP 客户端。标准版以原生 CLI 为主，常规操作无需安装 Blender、运行 MCP 或启用 Camo。Blender 桥接、外部 MCP 和 Camo 均按需接入。带有独立发行配置的 Windows 社区便携包可以预装 Camo Translator。

## 使用插件

1. 打开「窗口 → 插件管理」，选择「安装 ZIP」。列表显示插件名称与启停状态。启用后，在视口的「项目」「工具」「视图」下方找到它。
2. 在插件面板填写参数并执行。开启「跟随智能体」后，工作台会显示与当前工程相关的插件调用和进度。可以随时暂停跟随。
3. 使用上游的 `.arcplugin` 包时，在「设置 → 插件与工具」检查来源、授权和版本。启用本机程序前应确认作者及程序内容。内置智能体与视频编辑可在这里开启。

想先试一下，可以打包 [工程交付清单](../examples/plugins/project-summary/) 或 [导出首瓦片底色](../examples/plugins/basecolor/)。前者适合了解多命令表单，后者演示如何只读取用户选中的纹理槽。

下图为另外安装了社区示例后的操作界面。初始列表取决于发行配置。

| 插件管理 | 工程交付清单 |
|---|---|
| ![安装和启停](./images/plugin-manager-activation.png) | ![宿主按照插件参数生成表单](./images/plugin-parameters-summary.png) |

## 交给 Agent

`arachne plugin list` 返回已安装的能力。第一次查询还会提醒 Agent 可以联网找工具，下载前需征得用户同意。没有合适插件时，可以继续搜索或尝试本地替代工具。插件安装记录区分用户和 Agent。用户新装插件后，Agent 会收到简短的介绍要求，每个插件最多三句话。

外部 MCP 默认开放四个工具。`plugin_find` 找命令和输入模板，`plugin_info` 查看用法、工程上下文和安装消息，`plugin_execute` 预检、执行并回读核验，`plugin_job` 查询、取消或复验已提交的任务。需要更细的控制时可切换到完整工具集。直接使用 CLI 的脚本也可通过 `plugin serve` 在无界面模式工作。

如果你只说“想让轮廓柔和一点”，Agent 可以先用 `plugin_info` 的 `context` 动作读取当前修订的模型尺寸和网格拓扑。对符合条件的轴对齐挤出体，还能读到轮廓半径、内角和厚度。几何摘要不适用时，Agent 仍能取得工程编号、修订号和材质槽，按需选择其他工具。

导出途中关闭了对话，下一次可以用原执行键查询任务。计划绑定输入、插件摘要和必要的工程修订。确认要把插件生成的模型写回原工程时，宿主会再次核对文件摘要和工程修订，并留下可撤销的历史。

## 选择扩展方式

| 适合的场景 | 如何接入 | 已验证的例子 |
|---|---|---|
| 工程信息、批量清单、绘制纹理导出 | API 2 社区 ZIP。声明参数和权限，由宿主生成表单并运行隔离 Worker | 清单查询、工程导出、纹理瓦片 |
| 修改材质、提供独立面板或调用本机程序 | 上游 AEP 1。`aep.` 前缀用于统一发现与预览，原生接口保留授权和提交 | 批量调色、Python 色板统计 |
| 复用已有 Blender 操作 | 原生模块在真实的 Blender 后台环境注册，通过受支持的操作符运行 | LoopTools、Magic UV、Extra Objects、Rigify、Node Wrangler |
| 需要专用格式及本机转换器 | 发行者审阅并单独注册可信适配器 | Camo Translator 的静态 Painter FBX、色彩补偿、贴纸去除及涂装导出 |

Windows x64 社区包不附带 Blender。Agent 首次安装需要它的模块时，在取得用户同意后核对[GitHub 固定清单](https://github.com/MinatoJT/arachne/blob/69804c423d28eac9ed72b4e6052ac04177f13e7d/workbench/console/plugins/blender/runtime-win32-x64.json)，再从[Blender 官方站](https://download.blender.org/release/Blender5.2/)下载 5.2.6 LTS。下载约 406 MB，展开约 955 MB，同一数据目录中可以复用。独立发布的扩展还会单独下载和核验。普通 ZIP 和 Camo 的涂装工作流无需 bpy。

### 兼容范围

在 Blender 5.2.6 LTS 上，固定目录中的 57 个模块有 50 个能列出后台候选操作。依赖专用编辑器、鼠标模态、实时视口或外部设备的插件需要逐项测试。Node Pie 1.2.57 在后台不注册菜单，无法在 Arachne 中调出它的饼状菜单。详见[验证记录](./blender-native.zh-CN.md)。

旧 API 1 ZIP 中只提供交互入口的插件需要升级到 API 2 才能由 CLI 执行。需要确认信任的 AEP 安装及敏感操作保留交互审批。自定义 Blender Python 和本机 RPC 能以当前系统账户执行代码，应先核对来源。

## Token 消耗对比

[![任务一、任务二和任务三的完整会话 Token 消耗](./images/token-models.png)](./plugin-benchmark.zh-CN.md)

见[统计口径、逐字配对范围和许愿式指令对照](./plugin-benchmark.zh-CN.md)。DeepSeek 第三题有两字前缀差异，完全匹配的前两题合计减少 66.5%。

## 开始开发

- 从[安装目录里的示例](../workbench/console/data/plugins-v1/examples/)复制一份模板，再按[社区插件指南](./community-plugins.zh-CN.md)运行第一条完整命令。
- 参考 [AEP 1](./extensions.zh-CN.md)、[Blender 原生操作符](./blender-native.zh-CN.md) 或 [Camo 适配器](./camo-agent.zh-CN.md)。
- 查阅[工作台与 Blender 源码对照](./architecture-camo.zh-CN.md)和 [Windows 社区便携包构建步骤](../examples/agent/README.md)。

![工作台、CLI、MCP 和执行环境之间的调用关系](./community-plugins.svg)
