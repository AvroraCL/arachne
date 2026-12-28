# 内置智能体

[返回首页](../README.md)　[English](agent.en.md)

工作台内置一个可以**在当前工程里查看、修改并实时操作界面**的智能体面板。它与外部 CLI/Agent 协作方式共用同一套工程修订、命令回执、撤销历史与 UI 语义控件，不需要另装 Python 或其他运行时。

## 打开与配置

0.3.0 桌面版随附智能体插件，新装和升级均默认关闭。停用后会关闭面板、终止运行中的任务并停用智能体接口。本机配置和任务记录会保留，已经写入工程的修改也会保留。外部 CLI 仍可独立使用。

1. 在「设置 → 插件与工具」找到「智能体」，点「已停用」切换为「已启用」，然后打开工程。
2. 在「窗口」菜单点「智能体」，或在任意编辑器区域顶部的编辑器类型中选择「协作 → 智能体」。
3. 点面板右上角「设置」配置模型提供者：

| 提供者 | 说明 |
| --- | --- |
| 离线演示（`demo`，默认） | 不需要网络或密钥。只调用只读工具 `project_status` 并总结工程状态，不会修改工程。用于首次体验和离线演示。 |
| OpenAI 兼容接口（`openai-compatible`） | 填写 `baseUrl`（例如 `http://127.0.0.1:8080/v1`）和模型名；需要时填写 API key。支持标准 `tools` / `tool_calls` 协议；流式响应会逐段显示。 |

设置对话框支持「测试连接」和「保存」。API key 只保存在本机数据目录的 `agent-config.json` 中；接口响应、事件流和任务记录都只返回掩码（如 `sk-…cdef`），不会返回明文。也可以用环境变量覆盖配置：`ARACHNE_AGENT_PROVIDER`、`ARACHNE_LLM_BASE_URL`、`ARACHNE_LLM_MODEL`、`ARACHNE_LLM_API_KEY` 等。

其他设置：`temperature`、`maxTokens`（0 表示不发送）、最大步数、请求超时与重试次数、审批模式（变更工具需审批 / 所有工具需审批 / 无需审批）、任务开始时记录检查点、任务失败或取消时自动回滚。

## 工具

智能体只能使用下列内置工具；每个修改工具都会读取当前工程修订号，遇到修订冲突时把冲突回传给模型并停止本次写入，不会自动重试覆盖用户修改。

| 工具 | 权限 | 说明 |
| --- | --- | --- |
| `project_status` | 只读 | 工程名称、修订号、workflowType、材质槽/纹理集层数、图像文档摘要 |
| `material_inspect` | 只读 | 对应 `arachne material inspect`，查询材质槽与图层 |
| `project_history` | 只读 | 撤销/重做历史与当前修订号 |
| `jobs_status` | 只读 | 查询后台预览/渲染/导出作业 |
| `render_preview` | 只读 | 提交一次 `paint-preview` 预览作业 |
| `material_set` | 修改 | 修改指定材质槽/图层的颜色、金属度或粗糙度，返回改动与验收回执 |
| `paint_commands` | 修改 | 以既有制作命令数组（`operations`）原子修改图层、填充、笔触等 |
| `image_stroke` | 修改 | 在二维图像文档图层上批量绘制笔触 |
| `text_set` | 修改 | 创建或更新可编辑文字图层 |
| `part_edit` | 修改 | 编辑已登记 GLB 工程的部件（列出、平移、旋转、材质） |
| `cli_run` | 只读/修改 | 运行白名单内的 `arachne` Rust CLI 子命令；自动附加 `--data-dir`、`--project`、`--json`，禁止覆盖这些参数和文件输入参数 |
| `ui_query` | 只读 | 列出当前工作台可用的语义控件（`data-flow` 目录） |
| `ui_run` | 修改 | 在当前工作台页面上实时执行 v1 UI 脚本（`click`、`set`、`view`、`assert`、`wait`、`stroke`、`drag` 等） |

所有修改都走工作台既有写入路径，因此仍受修订检查、撤销/重做与回执约束；通过 `x-arachne-client: arachne-cli` 触发的既有「跟随智能体」通知也会继续生效，可以在图层面板中定位并高亮智能体的修改。

更换模型服务地址时，请清除旧密钥或填写新密钥。使用环境变量配置密钥时，建议同时指定服务地址。

## 用 CLI 查找材质引用

先运行 `arachne image layers --project PROJECT --json` 获取图像 ID。以下命令中的大写参数要换成实际值。

```sh
arachne image users --project PROJECT --document IMAGE --json
arachne image fork --project PROJECT --document IMAGE --slot SLOT --layer LAYER --channel CHANNEL --if-revision REVISION --json
```

`users` 只返回修订号和相关通道等摘要。对每条引用，`via` 表示中间源稿，`copies` 是独立时需复制的文档数。有 `blocked` 时先解决提示的问题。用同一条引用的纹理集、图层和通道及查询时的修订号执行 `fork`，再编辑回执中的新 `document`。修订号变化时重新查询，避免改错图层。

## 渲染分层与 PSD、ORA 交换（开发版）

工作台服务运行时可直接用 CLI，无需打开网页。先用 `arachne image layers --project PROJECT --json` 获取画板和修订号。每行都是独立示例，写入后使用最新修订号。

```sh
arachne image render --project PROJECT --job JOB --passes all --link --if-revision REVISION --json
arachne image render-ids --project PROJECT --job JOB --json
arachne image render --project PROJECT --job JOB --material Porcelain --color '#ff7a26' --link --if-revision REVISION --json
arachne image render --project PROJECT --job JOB --object Dorsal --material Porcelain --color '#ff7a26' --color '#22aa55' --link --if-revision REVISION --json
arachne image import-layered --project PROJECT --from poster.psd --if-revision REVISION --json
arachne image export-layered --project PROJECT --document IMAGE --output poster.ora --if-revision REVISION --json
```

重复使用 `--object` 和 `--material`，可一次置入最多 64 个目标，只读一次 EXR。给一个 `--color` 可统一上色，或逐个给颜色，顺序是先物体、后材质。有目标缺失、重复或本帧完全不可见时，整批不写入。一次撤销可移除整批。

内置多层 EXR 支持 `--passes all`，或用 `--passes normal,depth` 只取法线和深度。去掉 `--link` 可保留快照。导入新建画板，请检查 `warnings`。分层导出保留位深、组和常规混合模式，默认转为 sRGB。需要保留画板 RGB 配置时给 `export-layered` 加 `--color-space document`，核对回执中的 `colorSpace`。请保留原工程和 EXR，未经确认不要使用 `--replace`。

只有用户允许交付画板外像素时才加 `--keep-placed`，并核对 `keptPlaced` 中实际保留的原尺寸图层数。

## 外部 CLI 的修改会显示在哪个窗口？

点击顶栏「跟随智能体」旁的下拉箭头，可以查看当前工程名称、ID、工作台地址、当前修订和本次会话最近收到的 CLI 提交时间。开启后显示「等待提交」表示已连接但尚未收到修改。手动操作会暂停自动定位，仍能接收提交。断线时显示重连状态。只有同一服务的同一工程才会收到通知。

先运行 `arachne project list --json`，把 `workbench.service` 的地址和工程 ID 与窗口对照。若 `workbench` 为 `null`，请检查 `dataDir`、`--data-dir` 或 `ARACHNE_DATA_DIR`。使用源码网页版时，请调用同一份源码构建的 `workbench/console/arachne`。若使用桌面版 CLI 连接源码工作台，在仓库根目录加 `--data-dir workbench/console/data`。

下面用一个独立测试副本对比两种写入。先在空目录创建源稿并登记副本：

```sh
arachne project create --file desk.json --name DeskTest
arachne part add --file desk.json --name Desk --shape cube
arachne project save --file desk.json --output desk.arcd
arachne project open desk.arcd --json
```

在同一工作台的「切换工程」里粘贴回执中的工程 ID，打开副本，开启跟随。将下面的 `ID` 换成该 ID：

```sh
arachne studio inspect --project ID --brief
arachne part transform --project ID --name Desk --translate 0.01,0,0 --json
arachne part add --file desk.json --name Shelf --shape cube --json
```

- `studio inspect` 的 `follow` 包含 CLI、服务和安装包版本、目标目录、地址及订阅数。订阅数包含暂停自动定位的窗口，不能证明画面已经刷新。
- 在线平移会推进副本的修订号。回执中 `follow.mode` 为 `online`，`published` 为 `true` 表示服务已发出通知。对照面板的最近提交与当前修订即可检查进度。
- 添加 Shelf 只修改源稿，`follow.mode` 为 `file`，不会改变窗口中的副本。若要查看源稿的新版本，另存为新的 `.arcd`，在面板选择「打开 .arcd」。其他数据目录的工程不会自动导入或覆盖当前工程。

## 审批、暂停与回滚

审批卡片显示修改所依据的工程修订号。等待审批期间如果工程有变动，旧操作会失效。界面操作只发给发起任务的面板。断线后操作会停止，重新连接时只补发历史记录。

- **审批**：默认 `mutations` 模式下，修改类工具会先暂停在审批卡片，显示工具名、风险、参数，点「批准」才执行，点「拒绝」会把拒绝原因作为工具错误回传给模型继续对话。`all` 模式下只读工具也需审批；`none` 模式跳过审批。
- **暂停 / 继续 / 停止**：任务可以在步骤边界暂停与继续；停止会中止正在进行的模型请求、待审批请求和等待中的界面操作。
- **补充指令**：任务运行中继续在输入框发送消息，会在下一步开始前作为补充指令注入，不必等任务结束。
- **检查点与回滚**　开启检查点后，选择任务并点「回滚任务」。只撤销有连续写入回执的修改。重启后仍可使用保留的记录。若有手动修改、历史被截断，或 UI 脚本、CLI 操作缺少可核实的单步回执，工作台会拒绝回滚。
- **实时事件**：面板通过 SSE（`/api/projects/:id/agent/events`）接收事件，支持断线重连与 `Last-Event-ID` 补发；事件包含 `task.created/stage`、`chat.message`、`assistant.delta`、`tool.started/finished`、`approval.requested/resolved`、`task.checkpoint/rolled_back/finished/failed/cancelled` 等。

## UI 实时操作

`ui_run` 与 `ui_query` 由当前打开的智能体面板作为浏览器执行器完成：服务端通过工程事件流下发执行请求，面板在真实界面上调用既有的 UI 脚本校验与回放（`validateFlow` / `playFlow`），再把结果回传。执行期间面板显示「智能体正在操作界面 · Esc 中止」，按 `Esc` 或停止任务可中止回放；内置智能体与外部 CLI 的 UI 会话共享互斥锁，不会同时驱动界面。

设置中的「智能体工作台连接」（`agentAccess`）同样约束内置面板：设为「禁止连接」时拒绝界面工具；设为「只允许查询」时只允许 `ui_query`。

## 数据与隐私

- 配置：`<数据目录>/agent-config.json`
- 任务历史/事件：`<数据目录>/agent/projects/<工程 ID>.jsonl`（有容量上限并自动裁剪）
- 事件与任务记录只保存工具摘要、修订号与对话文本，不保存 API key 或完整本机路径。
- Provider 请求只发往用户在设置或环境变量中配置的 `baseUrl`。默认 `demo` 提供者不发起任何网络请求。
- 界面工具只接受当前工程的同源页面回执；服务本身仍只监听 `127.0.0.1` 并校验 Host/Origin。

## 已知限制

- 默认 `demo` 提供者是离线只读演示，不是通用大模型；要执行修改与界面操作需自行配置 OpenAI 兼容接口。
- 内置智能体没有代码执行（Python/Shell）能力，也不能读取任意本地文件；需要更复杂的脚本请在外部通过 Rust CLI 与 `arachne ui` 完成。
- `cli_run` 只允许白名单子命令，且不允许 `--from` / `--request` / `--output` 等文件参数；需要文件输入的复杂命令请使用外部 CLI 或结构化工具。
- 每个工程同一时间只运行一个智能体任务；跨工程不会共享任务。
- 模型提供者能力存在差异：并非所有 OpenAI 兼容接口都支持 `tools` 或流式输出；遇到不支持时请求会明确报错。
- 任务历史依赖事件流环形历史（最近 512 条）重建；更早的任务不会出现在时间线中。
