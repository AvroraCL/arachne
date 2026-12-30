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

## 可选 CAD 导出（0.4.0）

[CAD Bridge 安装与圆环示例](../examples/plugins/cad-bridge/README.md)需要更新工作台和 CLI。新权限 `design.read` 向受信任的本机程序提供米制部件参数、装配变换、建模操作和未通过检查的部件。`file.output` 允许程序在本次任务目录中写入 `result.step` 或 `result.iges`，并返回对应的 `outputFormat`。预览不交付文件。工作台通过一次性下载地址交付，十分钟后失效。CLI 使用 `plugin run … --output 路径`，拒绝覆盖已有文件。

## 0.3.4 新增能力

仍使用 0.3.2 安装包时，请下载[匹配的工作台工具示例](https://github.com/AvroraCL/arachne/tree/v0.3.2/examples/plugins/studio)。

以下功能需要 0.3.4 或更高版本。请用 `plugin capabilities --json` 检查 `host.capabilities`，单看版本号无法区分同版本的开发构建。

### 打包、检查和执行

从仓库根目录运行以下命令。打包按清单识别格式，检查时不执行插件代码。原来的签名打包脚本和单独的安装授权流程仍然可用。

```sh
arachne plugin pack examples/plugins/studio --output studio.arcplugin
arachne plugin validate studio.arcplugin
arachne plugin pack examples/plugins/project-summary --output summary.zip
arachne plugin validate summary.zip
arachne plugin capabilities --json
```

- 两种格式都可用 `plugin run 命令 --input request.json --key 唯一执行键 --wait` 合并预检和执行。输入沿用 `plugin plan` 的完整格式。重复同一任务时复用执行键。AEP 在这条路径上只生成预览。
- 直接调用 AEP 仍用 `--from args.json`，只传参数。可使用 `studio.array` 或 `aep.studio.array`。写入和提交渲染都需要 `--if-revision N`，包括批量调色和本机程序返回的图层修改。
- 推荐先传 `--preview`，再将其换为 `--if-revision N --if-preview TOKEN`。N 和 TOKEN 分别取自回执的 `revision` 与 `previewToken`。工程、插件包、参数或待写入内容改变时请重新预览。预览不限制已受信任程序在系统中的行为。
- 旧脚本仍可只传修订号直接提交。当前工作台会为旧 CLI 在同一工程、命令和修订下检查最近一次直接预览，最多缓存 512 条。跨会话、并发或使用计划文件时，请显式传入预览令牌。

### 可选兼容声明与参数

把以下 `requires` 加在 `manifest.json` 或 `plugin.json` 顶层。版本、平台、能力均可省略。平台可以指定系统或系统加架构。打包可以跨平台，安装和验证以实际宿主为准。能力声明不会增加权限。

```json
{
  "requires": {
    "minVersion": "0.3.2",
    "platforms": ["darwin", "win32-x64", "linux"],
    "capabilities": ["animation.clips", "parameters.selectors"]
  }
}
```

AEP 命令的 `parameters` 可以同时使用原类型简写和以下详细声明。范围包含两端，枚举值必须匹配类型。带默认值的标量可省略，CLI 和界面使用相同的 Rust 校验。

```json
{
  "node": {"type":"number","selector":"object"},
  "axis": {"type":"string","enum":["X","Y","Z"],"default":"X"},
  "count": {"type":"number","minimum":2,"maximum":128,"default":2},
  "mm": "number"
}
```

`selector` 控制宿主表单。物体选择器 `object` 需 `model.read`，数字返回节点编号，字符串返回名称。以下选择器均返回字符串。骨骼 `bone` 需 `animation.read`，纹理集 `slot` 和图像文档 `document` 需 `paint.read`，笔刷 `brush` 和笔尖图片 `image` 需 `brush.read`。

### 动画和大网格

- `studio.timeline` 返回 `clips` 和骨骼摘要 `bones`。用 `studio.clips`（`animation.clips`）传 `{"clips":[{"name":"Idle","start":1,"end":24}]}` 替换整个命名区间列表，传空数组清除分段，保留关键帧。
- `studio.keys` 新增 `track:"bone"`，目标为实际骨骼 ID。示例为 `{"track":"bone","target":"root","keys":[{"frame":4,"values":[0,0,0,0,0,15],"interpolation":"linear"}]}`。前 3 项为位移，后 3 项为旋转角度。写入需要动画读取和写入权限。
- [分层角色表情示例](../examples/face-keys/README.md)用 Rust 把转头、眨眼和张嘴转换为可预览的 `studio.keys` 请求，附可编辑工程和检查图。
- `studio.page`（`mesh.page`）需 `mesh.read`。从 `{"node":0,"primitive":0,"offset":0,"limit":4096}` 开始。每次用返回的 `next` 作为下一页 offset，直到为 null。分页期间使用同一修订号。顶点和三角面分别从同一行号起读，数量可能不同，三角面索引保持全局编号。实际页长受内存预算限制。受信任程序传入相同四个参数可在 `params.mesh` 中读取对应页。
- `studio.patch`（`mesh.patch`）另需 `mesh.write`。传 `{"node":0,"primitive":0,"offset":100,"positions":[[1,2,3],[4,5,6]]}` 修改第 100、101 号顶点的局部绝对坐标。每块单独预览、提交和撤销。每次写入后重新读取修订和目标顶点。稀疏修改仍可用 `mesh.move`，整网格换拓扑仍用 `mesh.replace`。原生策略请求上限为 8 MiB。

## 建模、绘制、动画与渲染

[工作台工具示例](../examples/plugins/studio/manifest.json) 包含 24 条命令，不需要信任外部程序。用新版原生工具，在 `workbench/console` 目录运行以下命令。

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

- `mesh.read` 允许 `mesh.get` 按从 0 开始的 `node`、`primitive` 读取一个静态 GLB 三角网格。返回局部位置、UV、法线、三角面索引、世界矩阵和顶点组。受信任的 RPC 同时传这两个参数可读取 `params.mesh`。可用 mesh.page 分块读取大网格。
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

参考 [批量调色面板](../examples/plugins/tint) 和 [Python 色板统计](../examples/plugins/swatches)。`manifest.json` 的 `api` 为 1，`version` 为三段数字，`id` 用小写字母开头，可含数字和连字符。命令使用局部 ID，公开名为 `插件ID.命令ID`。`parameters` 中未设默认值的参数必填，类型支持 `string`、`number`、`boolean`、`color` 和 `array`。完整校验规则见 [Rust 实现](../workbench/console/native-paint/aep.rs)。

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

0.4.0 的 AEP 目录包含编号 OCR、MMD 导入、神经重建与材质细节、视频剪辑、智能体、战雷涂装导出、原始贴图保护、AI 候选盲选和摄影棚与海报。设置 `ARACHNE_LEAN=1` 构建精简包，只保留目录清单。独立补装官方组件需要与当前构建摘要一致的签名包。剪辑移出的是编辑界面和合成模块，三维动画、编码与工程数据读写仍在核心。缺少剪辑时可以保留合成、另存工程。

在[社区插件目录](community-plugins.zh-CN.md)中，AEP 命令以 `aep.` 开头，统一计划只预览。原生提交、授权与回滚仍在 AEP 中完成。Camo 由独立的发行配置注册，详见[适配器说明](../examples/camo-translator/README.md)。

运行 `node --test tests/extensions.test.mjs`、`npm run verify:extensions`。设置好 Camo Python 后运行 `npm run verify:extensions-camo` 验证交接。完整 DDS 和 BLK 导出需配置实际转换器并运行 `node tests/camo-live-integration.mjs`。

## 同机位漆面校对预设

在「着色设置 → 预览后端 → 漆面校对」转动光线，或从「着色设置」打开已启用的[低角度验漆示例](../examples/plugins/grazing/)。切换回实时材质即可对照原效果。工程、相机、贴图和出图灯光保持原样。

在 AEP 1 清单中声明 `material.read`、`panel` 权限，提供面板和 `id` 为 `viewport-preset`、`kind` 为 `inspect` 的命令。由视口打开时，隔离面板收到 `viewport`，里面有修订号 `revision`、材质槽总数 `total`、按名称分组的前 128 个槽 `slots` 和可用后端 `adapters`。各槽列出首份材质的通道来源、尺寸、色彩空间和贴图版本。缺失通道只返回 `source: 'missing'`。面板拿不到文件路径、像素或 GPU 句柄。

通过私有 MessagePort 选择工作台登记的后端和参数。以收到的 `fields` 为准，省略的参数采用默认值。

~~~js
port.postMessage({type: 'viewport.preset', adapter: 'arachne.paint-proof',
  settings: {azimuth: 270, elevation: 12, intensity: 4, invertY: false}})
~~~

无效参数会返回 `error`，成功后面板自动关闭。切换工程、修订过期或停用插件会使旧请求失效。该入口只接受预设，不能提交工程命令、脚本或着色器。

## 视口底色 Mip 预览

带有 `panel` 和 `material.read` 权限的面板可声明 `{"id":"viewport-mips","kind":"inspect","label":"查询材质槽"}`。此保留命令 ID 用于注册着色工具栏入口，正常的窗口入口和 inspect 行为不变。多个插件同时启用时在着色设置中选择。

从视口启动时，面板收到的初始化消息带有 `mips: {slots, maxSize, maxBytes}`。slots 是当前视口的材质名数组。面板自行读取文件、解码，通过收到的私有 MessagePort 提交一次临时底色。此入口不执行工程命令。

~~~js
// rgba 是紧密排列的 sRGB RGBA8 ArrayBuffer，首行为 UV 原点所在行。
const levels = [{width, height, rgba}]
port.postMessage({type: 'viewport.mips', chains: [{slot, levels}]}, [rgba])
~~~

最多 128 个不同的槽。每层宽高各自减半向下取整，最小为 1，可提前结束。单边最多 8192 且不超过设备限制。每个视口最多 128 MiB 像素数据，另需显存。共用贴图时复用同一 levels 数组，每个缓冲区只转移一次。失败时端口返回 `{error}`，成功时面板关闭。仅实时视口使用该覆盖，拉远后保持最后一级。离开模式、切换模型或停用插件会释放资源。

## 文件参数和批量动画

本机 RPC 命令需 `process` 和 `file.input` 权限。声明 `"parameters":{"pose":"file"}`，用户选择后收到 `{"pose":{"name":"pose.vpd","data":"YWJj"}}`。文件名不带路径，内容为标准 Base64，单文件最多 4 MiB。该接口限制宿主提供的文件，不能限制已信任的本机程序自行读取磁盘。内置 MMD 单独使用流式上传。

使用 `animation.read` 和 `animation.write`。从 `animation.list` 取得目标 ID。`animation.insert` 也接受 `shape`（权重 0 到 1）。`animation.batch` 将多条轨道合并为一次预览、提交和撤销，最多 16,384 个完整关键帧。轨道类型和目标组合必须唯一。目标不存在、锁定、重帧或越界会整批拒绝。

```json
{"aepAction":{"kind":"animation.batch","args":{"tracks":[{"track":"shape","target":"FACE_ID","keys":[{"frame":15,"values":[0.7],"interpolation":"linear"}]}]}}}
```

## 共享属性场计算（开发版）

需要对大量采样点求值时，已单独信任的本机 `rpc` 插件可以申请 `process` 和 `gpu.compute`。工作台只接受内置几何节点指令。读取工程网格仍需另行申请 `mesh.read`。

第一次调用只返回计算请求。下面是 JSON-RPC 的 `result` 部分，对位置 X 乘以 2。

```json
{"gpuCompute":{"rows":[[3,0,0,0,0,1,0,0,0]],"field":[{"type":"attribute","column":0},{"type":"value","value":2},{"type":"math","operation":"multiply","a":0,"b":1}]}}
```

工作台会在新的临时目录再次启动同一命令，传入原参数和 `params.gpuResult`。本例返回 `{"backend":"cpu","values":[6]}`。请在第二次调用直接返回结果或提出工程操作，首次调用不要产生副作用。每条命令只允许一轮计算，不能与导出、写入请求合并。

- 每行按顺序给出位置 XYZ、法线 XYZ、UV 和索引，共 9 个有限数值，列和指令均从 0 编号。结果按行返回最后一个节点的首分量。
- 插件限 1 至 131,072 行，字段描述不超过 64 KiB 和 128 条指令，整个插件回执仍限 4 MiB。
- 至少 65,536 行且不超过 32 条受支持指令时可使用 GPU 单精度计算。支持常量、列、标量四则运算、最值、重映射、向量、分量和噪波。小批量、条件、命名属性及 GPU 不可用时使用 Rust 双精度计算。精度敏感的判断请使用 CPU。不能提交自定义着色器。
