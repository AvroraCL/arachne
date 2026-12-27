# 可安装的工作台插件

从「窗口 → 插件管理 → 安装 ZIP」选择一个包，点击「启用」。插件出现在视口侧栏的「视图」下方。管理器仅显示名称和启停操作。卸载、查看权限与校验值通过 CLI 进行。更多接口及适配器边界见[社区开发指南](../../docs/community-plugins.zh-CN.md)。

## AEP 1 视口预设

[低角度验漆](./grazing/) 在「着色设置」里提供左、右掠射光，便于观察凹凸和接缝。执行 `arachne plugin pack examples/plugins/grazing --output grazing.arcplugin`，安装并启用后，在三维视口里打开。见[面板消息协议](../../docs/extensions.zh-CN.md#同机位漆面校对预设)。

## 可直接打包的示例

第一次写 API 2 插件，可从[源码安装目录中的两个模板](../../workbench/console/data/plugins-v1/examples/)开始。复制其中一个目录即可修改，模板不会自动出现在插件列表中。

| 目录 | 入口 | 输入 | 输出 |
|---|---|---|---|
| [basecolor](./basecolor/) | 纹理集 → UDIM → 导出首瓦片底色 | 当前纹理集元数据和获准读取的首瓦片底色 | PNG |
| [project-list](./project-list/) | 窗口 → 导出工作台工程清单 | 工程 ID、名称和修订号 | JSON |
| [project-summary](./project-summary/) | 工程交付清单 | API 2 多命令表单、筛选、排序、类型约束 | JSON 或 TXT |

在仓库根目录运行以下 PowerShell 命令。每个 ZIP 根目录直接放置两个文件，不能多包一层文件夹。

```powershell
arachne plugin pack examples/plugins/basecolor --output basecolor.zip
arachne plugin pack examples/plugins/project-list --output project-list.zip
arachne plugin pack examples/plugins/project-summary --output project-summary.zip
arachne plugin validate project-summary.zip
```

## API 1

`plugin.json` 声明 `id`、`name`、`version`、`api`、`point` 和 `permissions`。ID 最长 64 个字符，使用小写字母、数字、点和连字符，以字母开头。版本按三段数字声明。安装包与脚本各不超过 1 MiB，清单不超过 8 KiB，采用 UTF-8 和 ZIP 的 Store 或 Deflate 编码。当前不支持嵌套文件、外部依赖、安装钩子和后端脚本。若使用构建工具，请先打包成单一自包含模块。

`main.mjs` 应定义顶层 `run(api)` 函数，可以是异步函数。每次点击都会启动新的独立模块 Worker。元数据是副本，未提供可写工程对象。`api.api` 与 `api.point` 表示当前接口版本与扩展点。

- `workspace.command` 默认不传项目数据。申请 `projects.list` 后，`api.projects` 包含 `id`、`name` 和 `revision`，不提供本机路径。
- `texture.export` 提供 `api.id`、`api.revision`、`api.slot` 与 `api.layout`。布局包含分辨率 `size` 和瓦片列表 `tiles`，每个瓦片记录 `number` 与已设置的 `channels`。取得 `texture.read` 后可以依次调用 `await api.png(1001, 'color')`，返回 Blob。只接受当前纹理集已有瓦片以及基础瓦片 1001，每次运行最多 100 张。
- `run` 可返回 `{message}`。声明 `download` 后还可返回 `{message, file: {name, blob}}`。每次最多下载一个文件，允许 PNG、JSON 和 TXT，大小上限 128 MiB，文件名使用 ASCII 字母、数字、点、连字符或下划线。
- 插件运行限时 60 秒；切换工程或纹理集、撤下插件会终止相关纹理任务。宿主会在交付前再次核对工程修订。不要依赖 DOM、Node、网络请求、动态导入或全局 JS 状态。
- 用户包无须 Python、Camo 或 Blender。安装只作用于当前数据目录。只运行可信代码。校验值不证明作者身份，浏览器 Worker 也没有独立的系统级内存配额。

## 测试

在已构建原生组件并准备好示例模型的 `workbench/console` 中运行下列命令。界面测试需 Playwright Chromium 或将 `ARACHNE_BROWSER` 指向兼容的 Chromium 程序。测试使用独立工作区。

```powershell
node --test tests/plugins.test.mjs tests/camo-bridge.test.mjs
node tests/plugin-ui-integration.mjs
```

[社区开发指南](../../docs/community-plugins.zh-CN.md)　[架构审核与服务契约](../../docs/plugin-architecture.zh-CN.md)　[命令行规则](../../docs/cli-plugin-review.zh-CN.md)
