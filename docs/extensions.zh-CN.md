# Arachne 插件协议 AEP 1

[English](extensions.en.md) · 适用于 0.3.0 及以上版本。

## 先试批量调色

在源码的 `workbench/console` 目录编译原生工具并启动工作台。以下命令使用同一数据目录下的 `arachne`。先打开 [M-01](../examples/m01/M-01.arcd) 的副本。

```sh
npm run plugin:pack -- ../../examples/plugins/tint tint.arcplugin
arachne plugin install tint.arcplugin
```

在「设置 → 插件与工具」核对来源和权限，确认安装。选「窗口 → 批量调色」，选两层，预览颜色变化，再应用。一次撤销可恢复两层。命令行也能完成相同修改。

```sh
arachne plugin list --json
arachne plugin inspect tint --json
arachne plugin run tint.layers --project ID --json
arachne plugin run tint.apply --project ID --from args.json --preview --json
arachne plugin run tint.apply --project ID --from args.json --if-revision N --json
```

把 `ID` 换成工程 ID，`N` 换成预览返回的 `revision`。`args.json` 示例为 `{"slot":"Porcelain","layers":["实际图层ID"],"color":"#3274b6"}`。请用查询结果中的同一纹理集和可编辑的底色填充层。检查 `changes` 的前后值。修订冲突时重新读取和预览。`committed` 为真表示已提交到工作台，交付文件仍需保存。

## 建模、绘制、动画与渲染

[工作台工具示例](../examples/plugins/studio/manifest.json) 包含 21 条命令，不需要信任外部程序。用新版原生工具，在 `workbench/console` 目录运行以下命令。

```sh
npm run plugin:pack -- ../../examples/plugins/studio studio.arcplugin
arachne plugin install studio.arcplugin
```

在插件中心确认后，打开「窗口 → 工作台工具示例」。先选「查询物体」，再选「线性阵列」。命令行也能操作。把 `{"node":0,"axis":"X","mm":25,"count":2}` 存为 `args.json`，将 0 换成查到的物体编号。请用工程副本做第一次测试。

```sh
arachne plugin run studio.objects --project ID --json
arachne plugin run studio.array --project ID --from args.json --preview --json
arachne plugin run studio.array --project ID --from args.json --if-revision N --json
```

将 ID 换成工程 ID，N 换成预览返回的 `revision`。新增写操作和渲染提交都要求提供当前修订号。预览只返回操作摘要，工程改变后请重新查询与预览。一次编辑可一次撤销，渲染在后台队列中单独管理。

每组都需要读取权限，修改或启动渲染还需要同组的第二项权限。可按需复制示例中的单条命令及参数声明。

| 权限 | 命令类型与范围 |
| --- | --- |
| `model.read`、`model.write` | `model.list` 查询物体编号和名称。原生 GLB 网格支持 `model.array`、`model.mirror`、`model.inset`、`model.extrude`。局部轴用 X、Y、Z，距离单位为毫米。选面需要提供网格序号和三角面编号，当前查询不返回完整网格。 |
| `paint.read`、`paint.write` | `paint.list` 查询绘制目标。`paint.layer` 在已有纹理集新建绘制层，返回 `data.created`。`paint.stroke` 只画底色，`paint.mask` 写蒙版灰度，`paint.image` 写已有二维像素层。一笔传 1 到 1024 个 `[u,v,压力]` 印点，压力可省略，分量在 0 到 1 之间，半径为 1/4096 到 1/8。 |
| `animation.read`、`animation.write` | `animation.list` 查主时间轴。`animation.insert` 在同一轨道插入 1 到 128 个完整关键帧。拒绝越界、重帧和锁定轨道。支持 linear、smooth、step、in、out。 |
| `render.read`、`render.run` | `render.info` 查限制。`render.submit` 接收宽、高、采样数和 auto、cpu 或 gpu 设备，优先使用已保存相机。预览不排队。实际提交返回 `data.id`，把它作为 `job` 传给 `render.status`，完成后返回本地 PNG 相对地址和 SHA-256。排队不改工程，`committed` 为假。 |

动画轨道可选 `opacity`（主纹理集图层 ID，值为单个不透明度）、`object`（唯一物体名或 `*`，依次为位移、旋转角度、缩放各三项）和 `camera`（目标 `view`，依次为位置、目标、上方向各三项，另加视场角、正交高度、正交开关 0 或 1）。

受信任程序按权限获得 `params.model`、`params.paint`、`params.animation`、`params.render` 摘要。可以在 JSON-RPC 的 `result` 中返回一个 `aepAction`，不能同时提交 `edits`。以下示例需要替换图层 ID。

```json
{"aepAction":{"kind":"animation.insert","args":{"track":"opacity","target":"LAYER_ID","keys":[{"frame":1,"values":[0.5],"interpolation":"linear"}]}}}
```

## 直接编辑网格与创建笔刷

以下六条命令已包含在 studio 示例中。请在副本上操作，旧工作台可能无法重放新的网格修改记录。

- `mesh.read` 允许 `mesh.get` 按从 0 开始的 `node`、`primitive` 读取一个静态 GLB 三角网格。返回局部位置、UV、法线、三角面索引、世界矩阵和顶点组。受信任的 RPC 同时传这两个参数可读取 `params.mesh`。单次上限为 32768 个顶点和 65536 个三角面。
- 再加 `mesh.write` 可调用 `mesh.move`，例如 `{"node":0,"primitive":0,"moves":[[2,[0.1,0.2,0.3]]]}`。坐标是局部绝对位置，接缝两侧共用的顶点一起移动，保留 UV。换拓扑用 `mesh.replace`，同样指定网格并传 `positions`、逐顶点 `uv` 和 `triangles`。这会重建法线、清除该网格原有的接缝及锐边标记，原贴图不会重新投影。
- `brush.read` 可用 `brush.list` 查看工程笔刷和笔尖图片 ID，也可通过 RPC 读取 `params.brushes`。再加 `brush.write` 可用 `brush.create` 创建预设，如 `{"id":"chalk","name":"粉笔","settings":[["roundness",35],["grain",25],["pressureSize",true]]}`。支持已有图片的 `tipAsset` 和 `textureAsset`。
- `brush.stroke` 需要 `brush.read`、`paint.read` 和 `paint.write`。传 `brush`、`document`、`layer`、`color`、`points` 和 32 位无符号整数 `seed`。目标为已有二维像素层，坐标和压力同 `paint.image`。笔触保存实际参数与随机种子，停用插件后仍可重放。

## 接入本机渲染器

[白模示例](../examples/plugins/clay) 使用 Python 3 标准库。它读取静态模型、按相机投影并绘制三角面，使用自己的光照。可执行程序拥有本机用户权限，只信任你核对过的程序。需要 `process`、`mesh.read`、`texture.read`、`render.read`、`render.run` 和 `render.external`。Windows 运行示例时，将 `ARACHNE_PLUGIN_PYTHON` 设置为 Python 绝对路径后再启动工作台。

```sh
npm run plugin:pack -- ../../examples/plugins/clay clay.arcplugin
arachne plugin install clay.arcplugin
```

在插件中心确认并单独信任后，打开「窗口 → 白模渲染示例」。也可将 `{"width":480,"height":360}` 存为 `size.json`，用以下命令预览和提交。

```sh
arachne plugin run clay.render --project ID --from size.json --preview --json
arachne plugin run clay.render --project ID --from size.json --if-revision N --json
```

直接声明 `render.external` 命令。预览不启动程序。排队后，宿主将冻结修订的带贴图 GLB 放入临时目录，通过 JSON-RPC 发送 `project,revision,width,height,camera,lighting,visibility,scene,output`。相机可为空。场景可能包含隐藏物体，渲染器自行处理可见性。程序读取 `scene.glb`，向 `frame.png` 写入指定尺寸的单帧 sRGB 8 位 RGB 或 RGBA PNG，返回 `result: {"rendered":true}`。每边 128 到 4096 像素，文件上限 80 MiB。用 `clay.status` 查询 `{"job":"任务 ID"}`。中断后从插件重新提交。工作台不从历史任务自动运行程序。

## 安装和管理

- 可从本地文件、HTTPS 或 `github:作者/仓库/资源名` 安装。GitHub 简写取最新正式发布的同名文件。添加自建源后展开该源选择版本。源是 HTTPS 上的 JSON 数组，元素为 `{"id":"tint","name":"批量调色","version":"1.0.0","url":"https://example.org/tint.arcplugin","digest":"打包工具输出的64位十六进制摘要"}`。
- `plugin enable ID`、`disable`、`update`、`rollback` 和 `remove` 管理已装版本。更新重新读取原链接，本地文件请重新选择。安装、更新及卸载请求需在界面确认。保留一个回滚版本，回滚后锁定。卸载后清理不再引用的包。断线续传需要服务器支持范围请求和强 ETag。
- 权限与版本记录留在本机数据目录的 `.extensions`，不随工程分享。第三方签名显示公钥指纹，请通过作者独立渠道核对。签名只说明持有该密钥的人签过这份内容。安装本机程序需逐版本额外信任。**受信任程序能以你的系统账户访问文件和网络，预览只阻止宿主提交工程修改，无法限制外部程序自身的行为。**

### 插件异常时

- 下载中断可重试，工作台会核对续传位置和长度。已安装的包损坏或丢失时，重新选择内容和签名相同的原包，可以修复文件并保持原有启用状态、锁定和授权。
- 如果本机插件记录无法读取，工作台会暂停插件，仍可打开工程。前往「设置 → 插件与工具」，确认「备份并重建插件记录」。旧目录会保存在本机数据目录下的 `.extensions.backup-<编号>`。第三方插件需要重新安装并授权。

## 写插件

参考 [批量调色面板](../examples/plugins/tint) 和 [Python 色板统计](../examples/plugins/swatches)。`manifest.json` 的 `api` 为 1，`version` 为三段数字，`id` 用小写字母开头，可含数字和连字符。命令使用局部 ID，公开名为 `插件ID.命令ID`。`parameters` 的所有参数必填，类型支持 `string`、`number`、`boolean`、`color` 和 `array`。完整校验规则见 [Rust 实现](../workbench/console/native-paint/aep.rs)。

| 权限 | 能做什么 |
| --- | --- |
| `material.read` | `inspect` 读取材质槽与图层摘要 |
| `material.write` | 提交已有图层的底色、粗糙度、金属度、不透明度或可见性。`tint` 还需读取权限 |
| `texture.read` | 获取瓦片清单，按请求向受信任进程提供临时 PNG |
| `panel` | 指定单文件 `panel`，在隔离的 iframe 中绘制界面 |
| `process` | 通过 `executable` 运行外部进程，命令类型为 `rpc` 或 `render.external` |

默认用「窗口」菜单和自动表单。`toolbar`、`texture` 可增加工具栏和纹理集入口。`shortcut` 可填 `Mod+Alt+Shift+T`。自绘面板用宿主传入的 `event.ports[0]` 发送 `{command,args,preview,revision}`，只可调用本包声明的命令。首版 `host` 仅供随工作台校验的官方组件。

### 外部进程

使用当前平台的独立程序。Windows 用 `.exe`。Python 示例可在启动工作台前将 `ARACHNE_PLUGIN_PYTHON` 设为解释器绝对路径。每次调用运行一个进程，从标准输入读取一条 JSON-RPC 2.0 请求，标准输出只写一份带相同 `id` 的 JSON 回执。运行上限 120 秒，回执上限 4 MiB。

```jsonl
{"jsonrpc":"2.0","id":"123","method":"swatches.count","params":{"project":"ID","revision":7,"args":{},"preview":true,"slots":[]}}
{"jsonrpc":"2.0","id":"123","result":{"colors":{"#3274b6":2}}}
```

写入时返回 `result.edits` 数组，每项例如 `{"slot":"Porcelain","id":"图层ID","roughness":0.42,"visible":true}`。同一纹理集内每个图层只能出现一次，多个字段请写在同一项中。最多 128 项，通过 Rust 校验后一起预演或提交。纹理请求声明 `tiles` 数组参数，传入 `[{"slot":"Porcelain","tile":1001,"channel":"color"}]`。宿主用 Chromium 合成贴图，`params.tiles[].file` 指向临时工作目录中的 PNG，最多 32 张、共 512 MiB，调用结束清理。

### 打包和验证

打包命令最后可追加 Ed25519 私钥文件路径。输出为 UTF-8 JSON，`payload` 为包含 `manifest` 和 `files` 的 JSON 字符串，文件名为单层，内容为 Base64。`digest` 是该字符串原始 UTF-8 字节的 SHA-256。签名包另有 PEM 公钥 `key` 和对同一字节序列的 Base64 `signature`。单包上限 32 MiB。私钥放在包目录外。

0.3.2 的 AEP 目录包含视频剪辑、智能体、战雷涂装导出、原始贴图保护、AI 候选盲选和摄影棚与海报。设置 `ARACHNE_LEAN=1` 构建精简包，只保留目录清单。独立补装官方组件需要与当前构建摘要一致的签名包。剪辑移出的是编辑界面和合成模块，三维动画、编码与工程数据读写仍在核心。缺少剪辑时可以保留合成、另存工程。

在[社区插件目录](community-plugins.zh-CN.md)中，AEP 命令以 `aep.` 开头，统一计划只预览。原生提交、授权与回滚仍在 AEP 中完成。Camo 由独立的发行配置注册，详见[适配器说明](../examples/camo-translator/README.md)。

运行 `node --test tests/extensions.test.mjs`、`npm run verify:extensions`。设置好 Camo Python 后运行 `npm run verify:extensions-camo` 验证交接。完整 DDS 和 BLK 导出需配置实际转换器并运行 `node tests/camo-live-integration.mjs`。
