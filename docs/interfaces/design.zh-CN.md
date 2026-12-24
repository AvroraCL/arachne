# Arachne 接口设计说明（IDD）

**ARA-IDD-001　修订 1.0　2026-12-24　公开评审稿**

初版记录 [上游 f5f94a6f](https://github.com/AvroraCL/arachne/commit/f5f94a6f4ed64bb1efff66158b6766100438b8c5) 中的接口实现。修改记录见 Git 历史。新增承诺须同步修订 [IRS](requirements.zh-CN.md) 和[检验用例](verification.zh-CN.md)。

[1 范围](#1-范围) · [2 引用文档](#2-引用文档) · [3 接口设计](#3-接口设计) · [4 需求的可追踪性](#4-需求的可追踪性) · [5 注释](#5-注释)

## 1 范围

### 1.1 标识

Arachne 工作台 `0.4.0`，接口 IF-01 至 IF-15。工作台使用 Node.js 本机服务，原生 CLI 和计算、存储工具使用 Rust。原生工作台 API `2`、社区 ZIP API `1/2`、AEP `1`、插件任务 `arachne.plugins/2`、智能体事件 `v=1` 和合成格式 `version=1` 各自演进。不能用一个数字替代其他接口的兼容检查。

### 1.2 系统概述

桌面或独立服务持有数据目录。交互编辑、自动化调用和后台任务共享工程，却有不同的状态与回执。原有 CLI 和 AEP 直接调用继续使用各自的检查路径，统一插件任务增加预检、执行键与产物回读。用户、维护方、部署与风险见 [IRS 第 1 章](requirements.zh-CN.md#1-范围)。

### 1.3 文档概述

每个 `D-xx` 描述同号 `IF-xx`。对外部用户、模型供应商、操作系统和第三方工具只列输入假设。示例中的工程号和修订仅演示形状，实际值须从当前实例读取。公开记录应删去路径、授权头、密钥、邀请票据和未授权工程内容。

## 2 引用文档

| 编号 | 引用及作用 | 责任方与版本 |
|---|---|---|
| STD-438 / STD-5000 | GJB 438C—2021 第 5.9 条、附录 I，GJB 5000B—2021 第 7.3.4.6、7.4.4.4 条 | 中央军委装备发展部，2021-12-30 发布 |
| ARA-IRS-001 / ARA-VV-001 | [需求](requirements.zh-CN.md)、[检验与证据](verification.zh-CN.md) | 同组文档，1.0，2026-12-24 |
| ARA-SRC | [服务总入口](../../workbench/console/server.mjs)、[原生 CLI](../../workbench/console/native-paint/cli/main.rs)、[工作台版本](../../workbench/console/public/app-version.mjs)及下列模块 | Arachne 贡献者，f5f94a6f，2026-12-24 |

## 3 接口设计

### 3.1 接口标识和接口图

```text
Desktop / Browser ---- HTTP + SSE ----> server.mjs
MCP ---- stdio ----> CLI --- online --> server.mjs
                       └--- offline -> profile lock + local operations

server.mjs
  ├── store / jobs ------> native tools + storage worker
  ├── extensions --------> AEP + trusted processes
  ├── plugins -----------> ZIP Worker + optional adapters
  ├── agent-service -----> providers + workbench tools
  └── delivery / composition / updates
```

受控组件和独立对端见 [IRS 3.1](requirements.zh-CN.md#31-接口标识和接口图)。本文用 `P` 表示 `/api/projects/{id}`。路径中的花括号表示替换一个实际参数。HTTP 请求按需发生，除明确列出的计时器外，不承诺周期、吞吐或最大响应时间。服务端没有为这些接口统一分配传输优先级。项目评审优先级见 IRS 3.17。

| 共同字段或约定 | 生产方 → 使用方 | 类型、单位与解释 |
|---|---|---|
| `id` / `project` | 工程目录 → CLI、面板和插件 | 工程 ID 使用 1 至 100 位 ASCII 字母、数字、下划线或短横线。不要把它当文件路径。插件 ID 另见 D-07 |
| `revision` | 工作台 → 调用方 → 工作台 | 工程级整数版本，无单位。按相等比较，禁止浮点近似。JSON 使用数字，查询串用十进制文本。插件请求中的前置版本写作 `if_revision` |
| `hash` / `sha256` | 包或产物登记方 → 调用方 | 摘要通常为 64 位小写十六进制。包摘要、文件摘要与预览令牌用途不同，不可互换 |
| JSON / 二进制 | 各端双向 | JSON 用 UTF-8。KiB 为 1024 字节，MiB 为 1,048,576 字节。字符串长度按对应实现计算。文件流遵守各自媒体类型 |
| 报错 | 服务 → 客户端 | 普通路由常用 `{error}`，部分 409 带 `currentRevision`。材质 CLI 使用 `{code,message}`。插件调度失败使用嵌套错误。先检查 HTTP 状态和回执形状，再决定是否可重试 |

### 3.2 IF-01 本机服务与 CLI 身份

**D-01**　[server.mjs](../../workbench/console/server.mjs) 与 [service-owner.mjs](../../workbench/console/service-owner.mjs) 负责实例定位和数据目录占用。默认绑定 `127.0.0.1:8766`，`--port` 可改端口。Host 为本机 IP 或 `localhost` 加实际端口。请求若带 Origin，必须是这两种本机 HTTP 来源之一。后续路由还可收紧条件。来源头只表明请求上下文，不能证明用户身份。

| 请求 | 输入与输出 | 失败处理 |
|---|---|---|
| `GET /api/health` | 200 返回 `ok, product, version, packageVersion, nativeRuntime, localOnly`，构建提供时含 `buildId` | 主机或显式来源不匹配返回 403。启动失败先核对 D-06 |
| `POST /api/cli/material` | JSON ≤16 KiB。`data` 为数据目录真实路径，`version, buildId, project, request` 随请求发送。`request.action` 决定操作。项目列表允许空工程号 | 构建或目录不匹配 409，工程号错误 400，原生未找到 404、冲突或未保存草稿 409、其他业务错误 422 |

服务按序执行材质命令。`changed` 为真时可有 `follow`。通用 JSON 读取器默认上限 50 MiB，超限 413，具体路由可另设上限。客户端应使用明确的路由媒体类型。

### 3.3 IF-02 工程目录、创建与导入

**D-02**　[服务路由](../../workbench/console/server.mjs)、[工程存储](../../workbench/console/store.mjs)、[上传暂存](../../workbench/console/file-upload.mjs)和[容量策略](../../workbench/console/public/uv-selection-geometry.mjs)共同实现。

| 入口 | 传入 | 返回与约束 |
|---|---|---|
| `GET /api/projects` | 可选 `manage=1` | 200 数组。管理视图附加体积信息和 `open`，后者按订阅数推断 |
| `POST /api/projects` | `{"workflowType":"pbr_paint","name":"示例","modelTemplate":"plane"}` | 201 工程文档。`id` 与 `revision` 用于后续请求 |
| `GET P`、`GET P/paint` | 前者可用 `fields=revision` 或 `fields=previewSlots`，后者可带 `knownRevision`、`jobProgress=1` 与 `If-None-Match` | 前者取全量或选定字段。后者按快照协商返回工程或任务增量，304 时保留缓存 |
| `POST /api/projects/model-import`、`gltf-import`、`obj-import` | 依次为 GLB 原始流、glTF 和 OBJ 多部件输入。可选 `projectTemplate=texture` 或 `product` | 201。按本机模型预算和附件计划校验，不能套用 JSON 默认上限 |
| `POST /api/archive-inspect`、`POST /api/projects/paint-import` | `application/zip` 的涂装交付包 | 检查 200，导入 201，格式错误 415，并发占用 429。最大体积取归档配置与两处磁盘可用预算的最小值，超限 413 |

检查和导入共享临时接收路径。失败后先重查目录，再决定是否重试。编辑中的合成文件走 D-13。

**CLI 工作副本与工程包。** [工程命令](../../workbench/console/native-paint/cli/main.rs)将 `project open` 交给[打开与导入](../../workbench/console/native-paint/cli/model_open.rs)，将 `project save` 交给[工程包保存](../../workbench/console/native-paint/cli/scene.rs)。打开既有工程包或模型得到独立工作副本，后续操作复用返回的 `project`。`project checkpoint --project ID --if-revision N` 保存指定修订至正式工程，`project save --project ID --output result.arcd` 则产生可重新打开的文件。脚本按需附 `--json`，重开时使用新回执中的 ID。I4 以重开前后 PNG 字节一致检查这条路径。

### 3.4 IF-03 编辑与历史

**D-03**　[paint.mjs](../../workbench/console/paint.mjs) 的 `runPaintCommands`、`editPaint` 与 [store.mjs](../../workbench/console/store.mjs) 负责校验和提交。一次普通填充层新增可按以下顺序复现。

1. `GET P?fields=revision` 取得当前值，假定为 8。
2. `POST P/paint/commands?receipt=1` 发送下列对象。普通操作组按数组顺序处理，通常为 1 至 128 项。专用操作的条件见 `applyOperations`。
3. 成功响应含 `revision` 和 `createdLayers`。未请求精简回执时可返回工程文档。`receipt=animation` 或 `environment` 有专门分支，不按此形状解析。

```json
{
  "revision": 8,
  "operations": [
    {"op": "add", "kind": "fill", "patch": {"name": "Sea", "values": {"color": "#386d87", "metallic": 0.2, "roughness": 0.6}}}
  ]
}
```

重复发送该旧修订请求得到 409。先重读工程，核对目标层和 `GET P/paint/history`。`POST P/paint/undo` 或 `redo` 传 `revision` 和 `steps`，例如 1 步。撤销后的修订继续增长。`strokeRequestId` 只适用于满足笔触校验的请求，命中已有回执可直接返回，同编号不同内容冲突。一般编辑没有全局执行键，丢失响应时禁止盲目重发。

### 3.5 IF-04 跟随事件与交互窗口

**D-04**　[CLI 活动](../../workbench/console/cli-activity.mjs)、[服务事件](../../workbench/console/server.mjs)与[协作通道](../../workbench/console/ui-channel.mjs)有两套状态。

- **跟随。** `GET P/paint/material-events` 建立 `text/event-stream`。编辑以工程修订为 SSE 的 `id`，数据含工程、修订和毫秒时间 `committedAt` 等。服务按工程缓存最近一次编辑，最多保留 128 个工程。重连先取 `Last-Event-ID`，再取 `since`。只补发比游标新的最近一次缓存，缺口应重读快照。`plugin` 和 `plugin-catalog` 事件不写入编辑游标。`published` 仅说明服务已发布。
- **协作。** CLI 以无 Origin、`x-arachne-client: arachne-cli` 发出 `POST P/ui/invite`，票据有效 120 秒。窗口以 `GET P/ui/connect?ticket=…` 消费票据，通过 SSE 取得会话令牌。`POST P/ui/run` 一次只接受一个请求。窗口用 `POST P/ui/result` 携带 `token,key,result` 完成同一请求。错误票据 403，占用或过期回执 409。
- **恢复。** 查询超时 15 秒，其他脚本 600 秒。取消后 5 秒未确认则断开。连接丢失时通过 `status` 与工程历史复核，不能假定最后一次写入已经撤销。请求与结果体上限分别为 1,200,000 和 4,000,000 字节。

### 3.6 IF-05 工程任务和文件交付

**D-05**　[jobs.mjs](../../workbench/console/jobs.mjs) 管理工程任务。[paint.mjs](../../workbench/console/paint.mjs) 的 `paintPreviewFolder` 和 `checkPaintPreview` 核对预览。`POST P/paint/preview`、`draft`、`render` 等使用工程修订、可选 `requestId` 和各自选项，返回 202。按 `GET P/jobs` 或 `GET P/jobs/{jid}` 查询，`GET P/jobs/{jid}/log` 取日志。`POST P/jobs/{jid}/cancel` 请求取消，完成情况以再查询为准。

面板对 `P/paint/export`、`export-textures` 或 `export-glb` 发送 POST，携带本机 Origin、`revision`、`confirmed:true` 和 `previewId`。工作台先检查预览类型 `paint-preview`、状态 `completed`、修订、纹理集及烘焙报告，再受理。文件由 `GET P/jobs/{jid}/files/{相对路径}` 流式取回。日志与结果分开。此处任务标识是 `id`，成功预览的状态是 `completed`。不能用 D-09 的 `job_id` 或 `succeeded` 判断。

### 3.7 IF-06 原生工具和工程存储

**D-06**　[版本探测](../../workbench/console/paint-tools.mjs) 在启动时调用 `arachne-paint-tools workbench-version <library>`，10 秒超时。工具输出 JSON 的 `version` 必须与应用相同，`api` 必须为 2。缺件或版本错误应整体重建。

[存储线程](../../workbench/console/project-storage-worker-thread.mjs) 写入子进程管道，[帧读取器](../../workbench/console/project-storage-frame.mjs) 组装应答。每次只等待一个请求。下表中每个长度头为无符号 32 位大端整数，单位为字节。

| 方向 | 线序 | 异常与恢复 |
|---|---|---|
| Node → 原生存储 | 目录长度、UTF-8 目录、负载长度、操作负载 | 写失败时停止该子进程并使在途请求失败 |
| 原生存储 → Node | 回执长度、对应字节串 | 允许分块。长度为零或同一输入块超出声明长度时报错。完整后仅转交专用缓冲区 |
| 存储 → 工程目录 | 工程、历史及事务恢复记录 | 进程中断后由[事务实现](../../workbench/console/project-transaction.mjs)恢复，恢复测试同时比较工程与历史 |

此帧约定只适用于上述存储通道。CLI 的 JSON、纹理二进制和每个内核操作的内部负载各有自己的编码。

### 3.8 IF-07 社区 ZIP 宿主

**D-07**　[包解析](../../workbench/console/plugins/package.mjs)、[注册表](../../workbench/console/plugins/registry.mjs)、[HTTP 宿主](../../workbench/console/plugins/host.mjs)与[命令生成](../../workbench/console/plugins/agent/catalog.mjs)负责 ZIP。普通用户包在浏览器 Worker 内执行，不能从包中选择宿主本机程序。Worker 不提供系统级独立内存配额。

| 数据元素 | 表示与约束 | 消费方 |
|---|---|---|
| 包内容 | ZIP ≤1 MiB。根目录含非空 UTF-8 `plugin.json` ≤8 KiB 和 `main.mjs` ≤1 MiB | 宿主静态解析，不运行安装脚本 |
| `id,name,version,api` | ID ≤64 字符，点分段，每段以小写字母开头，后接小写字母、数字或连字符。拒绝保留名称及 `aep`、`blender` 命名空间。名称 1 至 64 字符。版本为三段十进制数。api 为整数 1 或 2 | 目录按 ID 和内容摘要区分已安装版本 |
| `point,permissions` | `workspace.command` 可申请 `projects.list, download`。`texture.export` 可申请 `texture.read, download`。每项最多一次 | 按实际授权构造上下文 |
| `commands[]` | API 2 声明 1 至 16 个命令。局部 ID 匹配 `^[a-z][a-z0-9_-]{0,47}$`，说明最多 256 字符。根 `inputSchema` 为对象，声明 `properties` 及 `additionalProperties:false` | 生成 `插件ID.命令ID`。机器目录中的参数嵌在 `input_schema.properties.params`。API 1 仅界面入口没有自动生成的命令 |
| `requires` | 可选的 `minVersion, platforms, capabilities`。核对[兼容性规则](../../workbench/console/plugins/compatibility.mjs) | 能力声明用于匹配运行条件，不授予权限 |

API 2 的 `texture.export` 命令输入须包含 `project,if_revision,slot` 并核对项目中的材质槽。`workspace.command` 获准读取列表时仅收到 `id,name,revision`。若指定工程，则项目标识和修订必须配套。业务参数置于 `params`，按命令的封闭对象定义校验，范围和默认值见[参数校验器](../../workbench/console/plugins/agent/protocol.mjs)。

`GET /api/plugins` 获取管理列表。管理 POST 要求 Origin 与当前 Host 精确匹配。`/api/plugins/install` 使用 `application/zip`，成功 201，初始停用。`/api/plugins/{id}/enable`、`disable`、`uninstall` 以 `application/json` 发送 `{"hash":"当前摘要"}`，请求体 ≤1 KiB。旧摘要冲突时重新读取目录。`GET /api/plugins/{id}/entry.mjs?v={hash}` 仅对启用且匹配的入口生效，用户包仅向 Worker 返回。无界面执行同样由[浏览器 Worker](../../workbench/console/plugins/agent/worker-runner.mjs)完成，单件输出最多 128 MiB。

### 3.9 IF-08 AEP 1 授权、预览与提交

**D-08**　[包格式](../../workbench/console/extension-package.mjs)、[生命周期](../../workbench/console/extension-manager.mjs)、[路由](../../workbench/console/extension-service.mjs)、[执行器](../../workbench/console/extension-runtime.mjs)及[预览适配器](../../workbench/console/plugins/agent/aep.mjs)共同约束以下路径。

1. `.arcplugin` 是 JSON 封装，最大 32 MiB。`payload` 是包含 `manifest, files` 的 JSON 字符串，核对 `digest`。若有签名须同时提供公钥和签名。文件内容为 Base64，最多 128 项。外来包先进入 `pending`。界面审批核对候选令牌，申请 `process` 时另核对信任摘要。批准后旧活动项可供回滚。
2. `POST /api/extensions` 接收 JSON，最多 40 MiB。面板使用同源和 `x-arachne-panel: extensions`，直接 CLI 使用无 Origin 与 `x-arachne-client: arachne-cli`。插件切换和执行互斥。启用、停用和审批属于管理动作。
3. **任务预览**使用 `aep.tint.apply` 一类目录名和 `{project,if_revision,params}`。适配器将参数转成 `args`，强制 `preview:true`。应答必须未提交且修订不变。`result.json` 内的预览与通用任务产物校验分开。
4. **直接提交**按 `direct_command` 选命令。`--from` 对应参数对象，`--if-revision` 映射为数字 `revision`，`--if-preview` 映射为字符串 `ifPreview`。回执包含 `execution, command, inputRevision, revision, committed, preview, changes, data, elapsedMs` 等。可写操作的预览令牌绑定工程、命令、修订、参数、包身份与拟执行内容。旧调用仍可只传修订，新脚本宜显式传 `previewToken`，过期后重读与重新预览。

本机 RPC 以 `jsonrpc:"2.0"`、`method,id,params` 交给 `aep-run`，应答须匹配 ID，标准输出限 4 MiB。预览约束工作台提交，已获准的本机进程仍以用户身份运行。CAD 的 `result.step` 或 `result.iges` 走[独立下载](../../workbench/console/extension-output.mjs)，`GET /api/extension-output/{id}` 取流，首次领取即消费，未领取时十分钟后失效。渲染排队也不表示工程修订已增长。

### 3.10 IF-09 插件发现、预检与任务

**D-09**　[原生 CLI](../../workbench/console/native-paint/cli/plugin_cli.rs) 在线调用 `POST /api/plugins/agent`。要求同源，Content-Type 精确为 `application/json`，上限 3 MiB。另带字符集参数会返回 415。离线时持目录锁，通过[离线入口](../../workbench/console/cli-plugin-offline.mjs)读取本地记录，`online:false` 时不能据此断言当前可执行。

[分派表](../../workbench/console/plugins/agent/index.mjs)接收字符串 `action` 和可选 `client`，客户端名为 1 至 96 位 ASCII 字母、数字、下划线、点或短横线。下表列出 18 个动作允许的其他字段。允许的字段仍须满足各动作的必填、互斥和类型检查。未知字段为 `invalid_input`。

| 动作 | 动作字段 | 接收方如何处理 |
|---|---|---|
| `schema` | 无 | 读取 `actions` 和 `receipt`。动作字段名列表不表达必填关系 |
| `capabilities` | 无 | 读 `host, catalog_id, plugins[], errors`。命令在 `plugins[].commands[]`，读取其中的 `input_schema` |
| `list`、`describe` | 前者 `available,query`。后者 `id,operators,operator` | 区分候选、启用、可执行和 `ui_only`。不要把能力索引当作授权 |
| `context`、`source`、`news` | 分别为 `project`，`id,hash,offset,limit`，`ack` | 源码分页按 UTF-8 字节，服务层 limit 为 4 至 65536，默认 16384，使用 `next_offset` 续读。更新确认按客户端区分 |
| `install`、`enable`、`disable`、`uninstall` | 安装可传 `id,hash,zip,manual,approve_download`。其余传 `id,hash` | 依类别核对包或登记项。AEP 的批准、回滚走 D-08 |
| `plan` | `command,input,expected` | `input` 为对象，`expected` 可选，按相对文件名映射预期摘要。返回 `plan_id,expires_at,signature` 和预检摘要 |
| `run` | `plan_id,key` | 首次受理创建任务。原签名重用原键返回 `replayed:true`。异签名返回 409 和 `key_conflict` |
| `status`、`verify`、`cancel` | `job_id` 与 `key` 必须且只能给一个 | 读取、重新核验或请求取消，已发布结果不能靠取消撤回 |
| `jobs` | `project,limit` | 按创建时间倒序，默认 50，范围 1 至 500。摘要行的字段少于完整任务 |
| `apply` | `job_id,project,if_revision,confirm,key` | 另建写回记录，原任务必须满足 D-15 |

**计划与并发。** [任务引擎](../../workbench/console/plugins/agent/jobs.mjs)为计划分配 64 位十六进制 ID。签名覆盖命令、插件身份和摘要、输入、资源绑定、预期文件。过期窗口 15 分钟，首次受理核对有效期，已受理任务不会因计划随后到期而自动失效。执行键为 1 至 128 位 ASCII 字母、数字、点、下划线或短横线。运行与预留合计达到 16 时新任务可返回 `busy`。预检与受理复核采用 120 秒中止信号，运行阶段定时器 30 分钟。CLI 等待按 250 毫秒轮询，`wait_timed_out` 仅表示停止等待。

**回执与恢复。** [协议定义](../../workbench/console/plugins/agent/protocol.mjs)中的 `protocol` 为 `arachne.plugins/2`。常规响应有 `action,online,passed`。分派异常返回 `passed:false` 与 `error.code,message,retryable`，可附 `field,expected,actual,job_id`。进入分派前的来源或媒体类型错误可能只有字符串 `error`。CLI 的参数、未找到、冲突、权限类错误常映射到退出码 2、3、4、5，校验失败可为 6，取消为 7。以上映射不适用于所有原生命令。

```text
首次运行   checking → queued → running → publishing → succeeded / verification_failed
无文件     running → succeeded（没有期望文件时 verified 为 null）
模型写回   committing → succeeded / verification_failed / failed
其他分支   cancelling → cancelled，异常可为 failed，恢复中断为 interrupted
```

完整任务含 `job_id,status,terminal,artifacts_published,project_changed,verified`。后两项可为 `null`。`artifacts[]` 使用 `path,size,sha256`，大小以字节计。文件交付先确认成功终态，再用 `verify` 回读，并核对预期文件和 `verified:true`。内容仍须业务验收。进程中断后，发布中的结果可回读恢复，其他未完成记录可能变为 `interrupted`。离线记录若有 `recovery_required:true`，先启动同目录服务，按原键查询。不能以 `passed:true`、文件存在或 CLI 已退出推断提交结果。

### 3.11 IF-10 外部 MCP 网关

**D-10**　[网关](../../examples/agent/plugin_mcp.py)通过 stdio 接收 MCP 请求并启动同一数据目录的 CLI。[紧凑调用实现](../../examples/agent/compact.py)负责查找、执行、回读和可选交付。启动时 `--cli` 和 `--data-dir` 为绝对路径，`--agent-id` 与 D-09 的客户端字符集一致。先完成握手与工具发现，再使用实际公布的 schema。

| 默认工具 | 输入 | 调用结果 |
|---|---|---|
| `plugin_find` | 可选查询词和分页参数 | 候选命令和可填写的 `input` |
| `plugin_info` | `action` 取 `list, projects, context, news, ack, usage, source`，另按动作传 ID 等 | 列表、上下文、消息或源码，不把返回文本当作授权 |
| `plugin_execute` | `command,input,key`，可选 `expected` | 预检、执行和回读。超时保留任务引用 |
| `plugin_job` | `action` 为 `status, verify, cancel`，`job_id` 或 `key` 二选一 | 查询、复验或取消同一任务 |

**跨入口取值。** MCP 的 `KEY` 约束比 D-09 的执行键检查更严，首字符须为 ASCII 字母、数字或下划线。共用脚本建议用 `export_42.1` 这种格式，避免以点或短横线开头。MCP 的 `PROJECT` 同样不接受开头的短横线。以 `plugin_info` 查询源码时，分页上限为 8192 字节，底层还会核对 UTF-8 字符边界和最小长度。后续请求应沿用 `next_offset`。

`--profile full` 展开工具粒度，`--manage` 和 `--allow-apply` 分别开放管理和模型写回。只有提供已存在的绝对目录 `--output-dir` 时才声明 `save_as`，文件名最长 128 字符。按扩展名选择唯一产物，校验后复制，不覆盖不同内容。MCP 的协议协商和工作台任务版本相互独立。

### 3.12 IF-11 内置智能体与模型服务

**D-11**　[智能体服务](../../workbench/console/agent-service.mjs)、[配置](../../workbench/console/agent-config.mjs)、[事件总线](../../workbench/console/agent-events.mjs)和[模型适配](../../workbench/console/agent-providers.mjs)属于工作台，生命周期独立于外部 MCP。`agent` 组件未启用时入口返回 403。

| 方向与入口 | 数据及状态 | 失效处理 |
|---|---|---|
| 面板 → `/api/agent/config` | GET 读取公开配置，PUT 或 POST 保存。`POST /api/agent/config/test` 检查连接。配置输入上限 32 KiB，公开视图用 `apiKeySet` 表示密钥状态 | 不在 PR 中粘贴密钥、完整配置或真实对话 |
| 面板 → `P/agent/chat` | POST 体 ≤256 KiB。`message` 去首尾空白后为 1 至 16000 个 JS 字符串长度单位，可带 `refs` | 空消息拒绝。用 GET 查询 `state, tasks, approvals` 各自子路径 |
| 服务 → 模型提供方 | OpenAI 兼容适配器向 `/chat/completions` 发送上下文和工具定义，支持 JSON 或 SSE。外部服务是否可用取决于配置 | 流片段拼接后解析工具参数。模型输出须通过本地工具校验和审批策略 |
| 服务 → 面板 | `GET P/agent/events` 返回 SSE。`id` 行为事件序号 `seq`，JSON 含 `v,id,seq,ts,type,taskId,project,payload`，`ts` 为毫秒时间 | 重连用 `Last-Event-ID` 或 `since`。默认保留近 512 个事件，缺口通过状态接口补查 |
| 面板 → 工具 | `POST P/agent/approve` 或 `reject` 传 `approvalId`，拒绝可附原因。控制动作为 `pause,resume,cancel,rollback` | 审批失效时停止原写入。界面执行由[面板桥](../../workbench/console/agent-bridge.mjs)关联工程及 `requestId`，断线不自动重放 |

审批模式默认 `mutations`，变更操作等待同意。`all` 覆盖读操作，`none` 关闭逐次审批。审批等待期间重新核对工程修订。回滚要复查当前历史，用户插入的手工编辑不能归入本次任务。审批记录、工具结果与最终工程修订应分开留证。

### 3.13 IF-12 载具涂装预检与交付

**D-12**　[服务路由](../../workbench/console/server.mjs)接收本机 Origin、`x-arachne-panel: wt-skin` 且已启用 `wt-skin` 的面板调用。[交付服务](../../workbench/console/delivery-service.mjs)使用工程修订调用 CLI，`wt-protect` 的启用状态影响保护检查。

| POST 入口 | 请求 | 结果 |
|---|---|---|
| `P/delivery/plan` | JSON ≤1 MiB，`revision,skin` | 预检前后分别核对修订，200 返回计划 |
| `P/delivery/dds?revision=N` | `application/octet-stream`，携带材质槽和尺寸。宽高各为 1 至 4096 的二次幂，`size` 为较大者 | 核对数据长度和修订，返回检查结果 |
| `P/delivery` | JSON ≤1 MiB，`revision,preset,scan` | 扫描包含 `inspection.png,report.json,seams.json`。实际交付含检查图、报告、`skin.zip` 及 `views.png`，可选 GLB |
| `P/delivery/fleet?revision=N` | `application/zip`，声明长度 22 字节至 512 MiB | 要求多车型报告版本 2，直接输出 `skin.zip`。`X-Arachne-Review` 给出变更图数，`X-Arachne-Ready` 传达是否具备安装条件 |

缺少面板标识返回 403。交付前核对 `report.project, revision, passed, inspection`，非扫描还要核对 `skin.archiveVerified`。本路由部分修订异常按普通错误返回 400，客户端须重新预检，不能只处理 409。扫描完成、压缩包验证与实际可安装是三个判断。

### 3.14 IF-13 动画合成与素材交换

**D-13**　[合成存储](../../workbench/console/composition-storage.mjs)与[文件格式](../../workbench/console/public/composition-project.mjs)负责读写。合成 ZIP 使用 `composition.json`，标识 `format="arachne-composition"`、`version=1`、`profile=layers` 或 `interlace`。`layers` 画幅宽高为 256 至 3840 的偶数像素，帧率为 24、25、30、50 或 60 帧每秒。`interlace` 固定为 1920 × 1080、60 帧每秒。输出时长按帧计。合成资料与同扩展名的其他工程须先按内容辨认。

`POST P/composition?revision=N` 支持完整 ZIP（≤512 MiB）或 JSON（≤2 MiB）。`POST P/composition/shots` 和 `patch` 同样传查询修订，分别替换镜头和局部更新。局部更新仅适用于 `layers`，合并后再次校验清单大小、时间和媒体引用。前置修订冲突返回 409。关闭视频编辑后拒绝写入，已存素材仍可按 `GET P/composition/{sha}` 读取。素材键与磁盘摘要通过 `hashes` 关联。

### 3.15 IF-14 桌面更新

**D-14**　[更新管理器](../../workbench/console/update-center.mjs)、[启动确认](../../workbench/console/update-boot.mjs)及[发布规则](../desktop-updates.md)共同维护安装状态。`GET /api/updates` 返回状态。源码环境可见 `enabled:false`。`POST /api/updates` 要求本机 Origin，JSON 请求上限 16 KiB，离线包使用 `application/octet-stream`。其他介质返回 415。

`check` 查询候选，`download` 或 `full` 启动准备，`pause` 请求中断，`cancel` 取消待切换状态，`rollback` 或 `switch` 选择保留版本。状态回执应区分 `current, pending, previous`。更新端核对发行身份、目标平台、渠道和内容，切换后由健康确认决定是否保留。下载接口成功不等于已切换版本。集成验证使用测试发行目录，不改用户安装。

### 3.16 IF-15 可选适配器与模型写回

**D-15**　[本机 Camo 面板](../../examples/camo-translator/plugin/service.mjs)与[任务适配器](../../examples/camo-translator/plugin/agent.mjs)须按发行配置或源码注册状态发现。普通 ZIP 不能通过声明点名调用 Python。未登记时不提供该服务。已登记但没有解释器时，`list` 可返回 `enabled:false`。

- `POST /api/plugins/camo/{action}` 支持 `list,report,import,check,export`。`check` 上传非空 ZIP，≤512 MiB，参数走查询串。其他动作使用 JSON，≤8 KiB。`check` 和 `export` 核对 `source,revision`，不符时 409，并发忙时 429。
- `camo.export` 使用 Python、Camo Translator CLI 0.6.x。输入含 `project,if_revision,camo_project,materials`。材质列表 1 至 120 项，不重复。通道选择仅颜色或颜色、金属度、粗糙度、法线四项。按来源报告、槽、UDIM 和资产摘要复核，输出放在任务目录。
- [Blender 写回](../../workbench/console/plugins/agent/jobs.mjs)按 `apply` 执行。要求源任务属于同一工程、类型为 Blender、已核验且不是另一笔写回。`confirm` 等于 `result.glb` 的完整 SHA-256。校验源修订、插件和[模型替换条件](../../workbench/console/plugins/agent/model-guard.mjs)，再回读产物，并在提交前再次检查。写回使用独立执行键，保留 `source_job_id`。处于 `committing` 时 `project_changed` 可能为 `null`，须核对历史后再决定下一步。

## 4 需求的可追踪性

每行同时给出接口实体、上层目标、正反向定位和验证入口。检验步骤与实测范围见[验证记录](verification.zh-CN.md)，需求原文见 [IRS](requirements.zh-CN.md)。

| 接口与相连实体 | 上层目标 | 接口需求 | 设计 | 检验 |
|---|---|---|---|---|
| IF-01 本机服务 ↔ CLI | SYS-01 | R-01a、R-01b | D-01 | TC-01 |
| IF-02 工程目录 ↔ 导入端 | SYS-02 | R-02a、R-02b | D-02 | TC-02 |
| IF-03 编辑器 ↔ 历史存储 | SYS-02 | R-03a、R-03b | D-03 | TC-03 |
| IF-04 CLI ↔ 协作窗口 | SYS-03 | R-04a、R-04b | D-04 | TC-04 |
| IF-05 工作台 ↔ 工程任务 | SYS-02 | R-05a、R-05b | D-05 | TC-05 |
| IF-06 Node ↔ 原生进程 | SYS-01 | R-06a、R-06b | D-06 | TC-06 |
| IF-07 ZIP ↔ Worker | SYS-04 | R-07a、R-07b | D-07 | TC-07 |
| IF-08 扩展中心 ↔ AEP | SYS-04 | R-08a、R-08b | D-08 | TC-08 |
| IF-09 自动化调用方 ↔ 调度器 | SYS-04 | R-09a、R-09b | D-09 | TC-09 |
| IF-10 MCP 客户端 ↔ 网关 | SYS-05 | R-10a、R-10b | D-10 | TC-10 |
| IF-11 面板 ↔ 智能体服务 | SYS-03 | R-11a、R-11b | D-11 | TC-11 |
| IF-12 涂装面板 ↔ 交付 CLI | SYS-06 | R-12a、R-12b | D-12 | TC-12 |
| IF-13 合成编辑器 ↔ 媒体存储 | SYS-06 | R-13a、R-13b | D-13 | TC-13 |
| IF-14 更新客户端 ↔ 发行包 | SYS-07 | R-14a、R-14b | D-14 | TC-14 |
| IF-15 受信任适配器 ↔ 工程 | SYS-05 | R-15a、R-15b | D-15 | TC-15 |

## 5 注释

本说明按 GJB 438C 附录 I 组织。章节号只定位正文，追踪用稳定 ID。URL 前缀、数量和超时描述该提交的实现，不能据此推定跨版本服务等级。物理接口特性不适用于本范围。其他专用操作可从总路由、各命令定义及对应示例继续定位。若计划扩大对外支持范围，应先登记消费者与兼容条件，再补需求、设计和用例。
