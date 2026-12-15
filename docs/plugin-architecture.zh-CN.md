# 插件宿主 v1 设计审核

本文保留第一版设计的审核记录。当前 API 2、CLI、MCP、参数面板、安装来源与按需运行组件见[社区插件指南](./community-plugins.zh-CN.md)。

**建议本轮只开放安装、读取与导出。** 用户可以从「窗口 → 插件管理」安装两个示例 ZIP，无须重新构建工作台。插件可以读取获准的数据，并在用户点击命令后返回文件。修改几何、工程图层、历史记录和后台任务仍由工作台管理。

![插件系统的两个扩展点及执行边界](./plugin-architecture.svg)

## 需要审核的设计决定

| 决定 | 当前实现 | 如果继续开放 |
|---|---|---|
| 哪些代码可以执行本机操作 | 随源码审查的内置模块可以注册本机服务。用户 ZIP 只在浏览器 Worker 中运行。 | 原生能力需要独立的授权、安装与审计方案。不要给用户包传入 Node 句柄或命令字符串。 |
| 插件能看见哪些数据 | 工作台命令按权限获取工程清单。纹理扩展只看到当前槽的布局和可选的 PNG。 | 新需求逐项新增版本化能力。保持数据副本与可写文档隔离。 |
| 工作台如何接入 | 服务端只有统一路由。菜单、纹理面板通过各自适配器监听插件目录。 | 增加扩展点时，给出输入、返回值、操作时机与失效条件，不把业务插件 ID 加进核心判断。 |
| Camo 如何兼容旧项目 | 继续使用原来的交接包、报告校验及 stdio MCP。普通启动不加载 Camo。可选启动器显式注册本机服务并保留原 URL。 | 将来允许用户包使用转换器时，宜单独设计受限的任务服务，保留本机程序的配置权。 |
| 什么时候开放写操作 | v1 没有第三方写接口。 | 先明确修订前提、去重、提交状态、撤销边界。参见 [CLI 规则审查](./cli-plugin-review.zh-CN.md)。 |

## 模块边界

下表路径相对于 `workbench/console/`。

| 模块 | 单一职责 | 不负责 |
|---|---|---|
| [server.mjs](../workbench/console/server.mjs) | 把 `/api/plugins` 交给插件宿主，提供现有的响应、请求和修订查询函数 | ZIP 解析、Python 命令或具体插件的路由判断 |
| [plugins/package.mjs](../workbench/console/plugins/package.mjs) | 在内存中检查包结构、清单版本、扩展点和权限 | 执行安装脚本 |
| [plugins/registry.mjs](../workbench/console/plugins/registry.mjs) | 记录启停、哈希、恢复和卸载，持久化成功后更新内存 | 修改工程、持有 UI |
| [plugins/host.mjs](../workbench/console/plugins/host.mjs) | 处理安装和生命周期请求，检查来源、状态和入口哈希 | 解释 Camo 业务 |
| [plugins/bundled.mjs](../workbench/console/plugins/bundled.mjs) | 接收启动时显式注册的可信模块及可选服务，默认列表为空 | 从用户路径导入后端代码 |
| [public/plugin-client.mjs](../workbench/console/public/plugin-client.mjs) | 共享目录、写入回执与跨标签页刷新 | 绘制按钮或运行插件 |
| [插件管理](../workbench/console/public/plugin-manager.mjs) · [菜单适配器](../workbench/console/public/plugin-commands.mjs) · [纹理适配器](../workbench/console/public/texture-plugins.mjs) | 展示权限与状态，按扩展点提供受限数据 | 将原始工程对象传入用户插件 |
| [公共 Worker 宿主](../workbench/console/public/plugin-worker.mjs) · [Worker 入口](../workbench/console/plugins/worker.mjs) | 创建独立执行实例，验证消息、PNG 读取与下载结果，结束时回收资源 | 注册 Node 后端或解释本地文件路径 |
| [Camo](../examples/camo-translator/plugin/) | 按报告打包，选择本地交接方式，调用 Python 适配器 | 修改 Arachne 的工程存储和撤销协议 |

## 生命周期与 HTTP 契约

1. 管理器以同源 POST 提交 ZIP，宿主在内存校验。通过后以插件 ID 各保存一条记录，初始状态为停用。没有安装脚本。
2. 用户检查名称、版本、权限和 SHA-256，主动启用后扩展点才出现按钮。Camo 由可选启动器加载，启停由插件管理器统一控制。
3. 每次点击用户插件都新建模块 Worker。宿主发送元数据副本并按请求提供已授权的瓦片。返回下载前检查本地和服务器修订。切换纹理集或停用插件时终止对应任务。
4. 停用撤下入口并拒绝后续服务调用。卸载移除用户插件记录，保留工程与导出文件。内置项只可停用。持久化记录通过临时文件和同目录重命名写入。单写入实例沿用工作台的数据目录锁。

| 请求 | 效果 |
|---|---|
| `GET /api/plugins` | 获取已注册清单、来源、启用状态和加载错误，不返回源代码或本机路径 |
| `POST /api/plugins/install` | `application/zip`，成功返回 201。重复 ID 拒绝覆盖。 |
| `POST /api/plugins/{id}/enable`、`disable`、`uninstall` | JSON 提交当前 `hash`，过期状态返回 409。 |
| `GET /api/plugins/{id}/entry.mjs?v={hash}` | 只提供启用且版本匹配的入口。用户模块只响应 Worker 加载。 |
| `POST /api/plugins/camo/{action}` | 仅供有对应服务的内置模块，停用即拒绝。Python 直连由源码启动脚本选开。 |

## 能力边界和恢复

- 工作台只开放 `workspace.command` 和 `texture.export`。每个 ZIP 声明一个扩展点。支持范围见[插件开发示例](../examples/plugins/README.md)。
- Worker 不能直接访问页面 DOM。入口响应禁止网络连接、外部脚本和子 Worker。Worker 仍共享浏览器的部分源级资源，不能保证恶意脚本的内存隔离。仅安装来源可信的包。哈希用于检查文件一致性，不能证明发布者身份。
- 默认存储位置为工作台数据目录下的 `plugins-v1`。损坏的单个记录被隔离。若需恢复，先关闭工作台，把对应的 `ID.json` 移至工作台外备份，再启动并重新安装可信原包。升级用户包前请保留旧版 ZIP，卸载旧版再安装新版。
- 已下载的文件和已启动的外部转换任务不会因停用而自动回滚。独立的 Camo MCP 由客户端启动，其启停与工作台插件管理分开。
- 当前没有插件商店、签名验证、依赖解析或自动更新。用户包不能直接使用 Blender 的 `bpy`。可在外部 Blender 进程使用它支持的脚本，再与工作台交换模型或纹理。


## 跨版本验证

在 Windows 上以旧分支 8bb7676c 的工作台为第一轮集成环境，再从上游 8e1a0a84 独立克隆并重新构建原生组件。两边都显示 0.2.5。首次迁移时保留原版的通道枚举、内置按钮标识和 Camo 偏好。随后的独立插件版本移除了 Camo 专用偏好及默认注册项。

- 加载上一轮留下的三条状态记录，确认两条用户记录哈希与旧值一致，运行已安装的权限与隔离检查。再次读取三条记录，内容没有变化。
- 在新工作台安装两个 ZIP，分别从窗口菜单与纹理集运行。检查用户包初始停用、启用后显示、下载结果、停用、卸载和重启恢复。
- 用同一份本机美术测试工程经 Camo 0.6.0 检查 16 个材质槽和 26 组瓦片。新旧两次运行分别生成 104 张 PNG、26 张 DDS 和一份 BLK，按文件名逐一比对 SHA-256，全部一致。交接清单包含新工程 ID，不要求 ZIP 文件本身完全相同。
- 这项压力测试重新映射了旧槽名，在副本上筛除了 4 个零面积面，再把整组材质标记为 Reused。两版均提示 195,643 个共享颜色冲突像素。相同的导出结果只能说明兼容这组输入，不能说明其适合实际发布。
