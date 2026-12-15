# Arachne 社区插件系统

设想你要把一批工程交给客户。你打开「工程交付清单」，填上客户指定的标题，选择是否包含修订号，就能导出 JSON。下次可以把同一件事交给 Agent。它能查到插件、知道缺哪个参数、向你提问，导出后还能回读文件核对结果。两种操作共用一份命令定义。

这套系统面向所有社区开发者。一个工具可以从两个文件开始，逐步接入工作台侧栏、命令行、内置智能体和外部 MCP 客户端。Windows 社区便携包只默认启用 Camo Translator，其他 Blender 插件按需安装。Camo 由发行配置单独注册，插件宿主和普通社区插件均可独立运行。

## 使用插件

1. 打开「窗口 → 插件管理」，选择「安装 ZIP」。列表显示插件名称与启停状态。启用后，在视口的「项目」「工具」「视图」下方找到它。
2. 在插件面板填写参数并执行。开启「跟随智能体」后，工作台会显示与当前工程相关的插件调用和进度。可以随时暂停跟随。
3. 使用上游的 `.arcplugin` 包时，在「设置 → 插件与工具」检查来源、授权和版本。启用本机程序前应确认作者及程序内容。内置智能体与视频编辑可在这里开启。

想先试一下，可以打包 [工程交付清单](../examples/plugins/project-summary/) 或 [导出首瓦片底色](../examples/plugins/basecolor/)。前者适合了解多命令表单，后者演示如何只读取用户选中的纹理槽。

下图为另外安装了社区示例后的操作界面。首次运行的插件管理列表只有 Camo Translator。

| 插件管理 | 工程交付清单 |
|---|---|
| ![安装和启停](./images/plugin-manager-activation.png) | ![宿主按照插件参数生成表单](./images/plugin-parameters-summary.png) |

## 交给 Agent

`arachne plugin list` 返回已安装的能力。第一次查询还会提醒 Agent 可以联网找工具，下载前需征得用户同意。没有合适插件时，可以继续搜索或尝试本地替代工具。插件安装记录区分用户和 Agent。用户新装插件后，Agent 会收到简短的介绍要求，每个插件最多三句话。

外部 MCP 默认开放四个工具。`plugin_find` 找命令和输入模板，`plugin_info` 查看用法、工程上下文和安装消息，`plugin_execute` 预检、执行并回读核验，`plugin_job` 查询、取消或复验已提交的任务。需要更细的控制时可切换到完整工具集。直接使用 CLI 的脚本也可通过 `plugin serve` 在无界面模式工作。

在一项导出执行到一半时关闭了对话，下一次可以用原执行键查询任务。计划绑定输入、插件摘要和必要的工程修订。确认要把插件生成的模型写回原工程时，宿主会再次核对文件摘要和工程修订，并留下可撤销的历史。

## 选择扩展方式

| 适合的场景 | 如何接入 | 已验证的例子 |
|---|---|---|
| 工程信息、批量清单、绘制纹理导出 | API 2 社区 ZIP。声明参数和权限，由宿主生成表单并运行隔离 Worker | 清单查询、工程导出、纹理瓦片 |
| 修改材质、提供独立面板或调用本机程序 | 上游 AEP 1。`aep.` 前缀用于统一发现与预览，原生接口保留授权和提交 | 批量调色、Python 色板统计 |
| 复用已有 Blender 操作 | 原生模块在真实的 Blender 后台环境注册，通过受支持的操作符运行 | LoopTools、Magic UV、Extra Objects、Rigify、Node Wrangler |
| 需要专用格式及本机转换器 | 发行者审阅并单独注册可信适配器 | Camo Translator 的静态 Painter FBX、色彩补偿、贴纸去除及涂装导出 |

Windows x64 社区包不附带 Blender。Agent 首次安装需要它的模块时，在取得用户同意后核对 [GitHub 固定清单](https://github.com/MinatoJT/arachne/blob/2ee29573df21fc2ccde63613f927c4dfcb39aadb/workbench/console/plugins/blender/runtime-win32-x64.json)，再从 [Blender 官方站](https://download.blender.org/release/Blender3.2/) 下载 3.2.1，下载约 261 MB，展开约 774 MB。此后同一数据目录中的模块复用它。常规 ZIP 和 Camo 的涂装工作流无需 bpy。

### 兼容范围

在 Blender 3.2.1 的 101 个随附模块中，58 个至少真实执行了一种操作。依赖专用编辑器、鼠标模态、实时视口、外部设备或其他 Blender 版本的插件需要逐项测试。一个操作成功只代表该操作与所选参数可用，不能证明插件完整兼容。Arachne 仍使用自己的工程、材质和历史系统，不能直接加载 Blender 的整个界面。

旧 API 1 ZIP 中只提供交互入口的插件需要升级到 API 2 才能由 CLI 执行。需要确认信任的 AEP 安装及敏感操作保留交互审批。自定义 Blender Python 和本机 RPC 能以当前系统账户执行代码，应先核对来源。

## 同一组建模任务用了多少 Token

在 DeepSeek Harness 的 V4.1 Flash 1214 High 中，每次只接入一套三维 MCP 服务，分别要求制作七角星、18 齿齿轮和十二边宝石。逐题使用同一段文字，逐次开启独立会话。最终轮三项合计为 **437,774 对 1,139,447**，Arachne 少用 **61.6%**。六份 GLB 的指定尺寸均通过独立回读。两份齿轮文件逐字节一致，内圈均有 144 条开放边。七角星和宝石采用不同的三角剖分。

![最终一轮的完整会话用量](./images/plugin-token-comparison.svg)

初版将 16 项操作分别暴露给 Agent，首轮总量高出 46.5%。后来把常规调用集中到四个工具，按需查询参数，将预检、执行和核验串到一次工具调用中。调整后两轮分别少用 73.4% 和 61.6%。模型选择、重试及缓存命中都会改变用量。三道题无法代表其他工作流，也不能用总 token 数直接估算费用。[查看方法、分项和限制](./plugin-benchmark.zh-CN.md)

## 开始开发

- 从[社区插件指南](./community-plugins.zh-CN.md)运行第一条完整命令，了解参数、权限、通知、超时恢复与结果验证。
- 参考 [AEP 1](./extensions.zh-CN.md)、[Blender 原生操作符](./blender-native.zh-CN.md) 或 [Camo 适配器](./camo-agent.zh-CN.md)。
- 查阅[工作台与 Blender 源码对照](./architecture-camo.zh-CN.md)和 [Windows 社区便携包构建步骤](../examples/agent/README.md)。

![工作台、CLI、MCP 和执行环境之间的调用关系](./community-plugins.svg)
