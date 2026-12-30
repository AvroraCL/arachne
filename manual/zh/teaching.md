# AI 教学模式

供智能体执行工作台演示、制作视频和复现操作。请配套使用 0.5.0 工作台和 CLI。0.1.0 不支持这组命令。[Markdown](https://avroracl.github.io/arachne/teaching.md) · [给 AI 的 JSON](https://avroracl.github.io/arachne/teaching.json)

## 先选执行方式

- **协作演示**。需要让人看见每一步时，在专用工作台执行 `ui run --teach`。指针、点击反馈、数值渐变和字幕跟随实际操作。它会真实修改工程。
- **成片与测试**。在隔离运行器里恢复归档副本。用 `--video` 导出工作台画面，去掉它即可快速验收同一脚本。不要为拍视频重放正在编辑的正式工程。
- **只交付作品**。直接调用材质、绘制或建模命令。需要显示已提交结果时使用「跟随智能体」。普通工作台默认不接收 UI 脚本。

离线执行 `arachne ui guide --json` 可取得本章正文 `guide` 和可执行的 `example` 对象。使用 [命令索引](operations.json) 检查前置条件与验收字段。

## 建立一次协作

1. 启动本机工作台。用 `arachne project list --json` 核对目标，替换下文的 `PROJECT_ID`。本地开发时给涉及工程的命令加 `--data-dir`，指向同一服务的数据目录。演示优先使用副本。
2. 运行 `arachne ui connect --project PROJECT_ID --json`。在本机新标签页打开返回的 `url`，保持前台，等底栏显示「AI 已连接」。链接仅可用一次，120 秒内有效，重新申请会作废旧链接。不要把链接写入报告或脚本。
3. 运行 `arachne ui query --project PROJECT_ID --json`。核对 `project`、`workspace`、`revision` 和 `controls`。只处理授权范围内的工程。已有连接时先确认会话归属。每个工程同时只接入一个协作页。
4. 用查询到的 `revision` 替换 `REVISION`，执行下方脚本。结束后运行 `arachne ui disconnect --project PROJECT_ID --json`。刷新、关闭或切换工程也会断开，普通页面不会自动接管。

## 第一条可执行脚本

下载 [demo.json](demo.json)，或将 CLI 返回的 `example` 对象以 UTF-8 保存为同名文件。它在 M-01 默认布局里从右侧观察机身，定位 UDIM 画笔并展示直径变化。脚本改变工作区、视角与工具设置，不写入工程。

```json
{
  "version": 1,
  "steps": [
    {"op":"click","target":"workspace.material","caption":"切换到材质工作区"},
    {"op":"wait","path":"viewportReady","equals":true,"timeout":30000},
    {"op":"view","value":"right","caption":"从右侧观察机身"},
    {"op":"reveal","target":"texture.diameter"},
    {"op":"set","target":"texture.diameter","value":48,"writes":0,"caption":"把画笔直径调到 48 像素"},
    {"op":"assert","target":"texture.diameter","path":"value","equals":48},
    {"op":"checkpoint","name":"brush"}
  ]
}
```

```sh
arachne ui run --project PROJECT_ID --from demo.json --if-revision REVISION --teach --speed 1.25 --json
```

验收时检查 `passed` 为真、`trace` 有 7 步、`checkpoints[0].name` 为 brush、`final.revision` 与起始值相同。现场检查点只记录状态，截图由隔离运行器保存。

## 编写镜头与操作

上面的示例兼容 0.4.0。仅移动相机时，等待 `viewportReady` 即可。操作画笔或截图时，建议将第二步改为 `{"op":"wait","path":"viewport.previewReady","equals":true,"timeout":40000}`。它会等当前视口停止移动、可见材质和各材质槽的预览任务结束。路径追踪可能仍在采样。

分屏时可直接用 `{"op":"checkpoint","name":"分屏","timeout":60000}`。截图前会等每个可见视口完成当前帧。相机操作和 `viewport.previewReady` 仍要求只有一个就绪的视口。

每个镜头先说明一个可观察的结果，再列出实现它的最少操作。字幕写在对应步骤的 `caption`，不要逐个解释按钮。教学速度 `--speed` 为 0.1 到 8，默认 1。省略 `--teach` 时跳过指针和字幕，沿用相同操作及断言。

|目的|脚本约定|
|---|---|
|找控件|用 `ui query --prefix texture.` 缩小结果。只返回当前可见的控件。需要时先执行 `reveal` 展开面板，再查询。使用返回的 `id`，不猜坐标、图层 ID 或下拉值。|
|切换与调参|`click` 用于按钮，`set` 传入有类型的 `value`。选择项使用 `options` 中的值。用 `view` 设置 right、front、fit 等视角。|
|同步与检查|`wait` 等待 `path` 等于 `equals`，`timeout` 单位为毫秒。`assert` 立即检查。指定 target 时读控件属性，省略时读工程或工作区。写入后检查对应的 `paint` 字段。|
|停留与取证|`checkpoint` 使用唯一的 name。`pause` 用 ms 控制镜头停留，不用它等待加载。`writes` 为 0 或 1，事后核对工程修订增量。|
|笔触与拖拽|`stroke` 和 `drag` 复用真实轨迹。保持相同模型、图层、纹理集、通道与初始状态，保留新建材质层的 `bind`。不要杜撰压感、矩阵或投影数据。|

## 批量控制三维视口

在已连接的工作台切到建模工作区的物体模式。先运行 `arachne viewport status --project ID` 查看视口、模型指纹和修订号。多个视口同时可见时，用 `--area` 指定目标。以下命令沿用同一个工程 ID。

- `viewport list` 返回节点 ID、显示名、源名、合集、材质和可见状态。按 `--name` 精确查找，或用 `--match`、`--material`、`--collection`、`--visible`、`--selected` 组合筛选。按回执的 `nextOffset` 用 `--offset` 翻页。
- `viewport select --ids 0,4,8` 替换选择。也可用 `add`、`remove`、`toggle`、`all`、`invert`、`clear`。编号来自当前模型。先用 `--dry-run` 核对目标，再用 `--if-revision` 和 `--if-model` 防止误选。重名、无效编号或选中不可选物体时整批拒绝。
- `viewport isolate` 独显并聚焦所选，`exit-local` 恢复原视角并保留之前的隐藏状态。可用 `frame` 单独聚焦。`hide`、`hide-unselected`、`show --ids 4` 和 `show-all` 控制临时显隐。显示指定物体会退出局部视图，显示全部会重置临时显隐。
- `viewport select --from selection.json` 接受 ID 或名称数组，也可复用同一工程、同一模型的成功选择回执。读取的是回执中的 `selection`。请勿把网格编号当作物体节点 ID。

脚本可用 `{"op":"objects","value":{"action":"isolate","ids":[0,4]}}`。单视口可断言 `viewport.local`、`viewport.counts.visible` 和 `viewport.selection.length`。所有操作只作用于当前工作台视图，不写入工程历史。

## 采集轨迹和制作视频

需要复用人工操作时，先获得操作者同意。在专用协作页运行 `arachne ui record --project PROJECT_ID --json`，底栏会提示正在记录。完成操作并等保存结束后执行 `arachne ui stop --project PROJECT_ID --output take.json --json`。检查 `warnings`，再从相同初始状态回放。按 Esc 可放弃采集。操作记录不含屏幕视频。

支持二维、三维材质与 UDIM 笔触、物体变换、图像图层移动、单层排序、数值和时间轴拖动。外部文件拖入、多层排序、顶点拖动等不能完整录制。可参考 [M-01 实录脚本](https://github.com/AvroraCL/arachne/blob/main/examples/ui/m01-gestures.json)。

在源码的 `workbench/console` 目录使用 Node 24、已构建的原生工具和 Playwright Chromium，以下命令每次都恢复 M-01 副本。

```sh
npm run ui:run -- --from demo.json --out test-data/check
npm run ui:run -- --from demo.json --video --speed 1.25 --out test-data/lesson
```

可用 `--archive` 指定自己的归档。先看 `report.json` 和检查点 PNG，再核对 `lesson.webm` 的字幕、落笔与末帧。不要把运行成功当作画面合格。

## 失败时停止

`passed:false`、非零退出码、修订冲突或用户接管时停止。保留失败步骤 `step`、`error` 和可用的 `observed`，先查询实际工程状态。仅在 `canResume:true`、同一会话、修订和工作区未变且原因已排除时执行 `arachne ui resume --project PROJECT_ID --json`。

Esc 或 `arachne ui cancel --project PROJECT_ID --json` 可中止回放。已提交的修改仍在，检查点不会自动回滚。断线或写入结果不明时严禁盲目重放。交付时说明实际修改、验收结果和未通过项。

## 批量笔触与协作恢复

先用 `arachne image --help` 检查功能。无人值守绘制用 `image layers`、`image stroke` 和 `image export`，见[绘制与交付](https://avroracl.github.io/arachne/cli.md)。仅当需要展示真实界面时才使用 UI 回放。

用 `texture.tool` 选择 `paint`、`clone`、`smear` 或 `path`。后三种可用 `texture.sync.roughness` 等复选框同步其他通道，值为 `true` 或 `false`。路径笔刷通过 `texture.pattern.shape` 选择图案，还可设置同一前缀下的 `spacing`、`angle`、`smooth`、`seed` 和 `tint`。粒子图案另有 `spread` 与 `gravity`。先选择工具再查可用选项。

三维瓦片笔触用 `op:stroke`、`target:texture.brush`、`writes:1`。保留录制的镜头、画布尺寸和 `scale`。仿制的 `offset` 记录取样点相对起笔位置的像素偏移，涂抹跟随笔迹方向，路径材质的 `pattern` 保留图案、随机种子和节点。`channels` 第一项为当前通道，其余是同步通道。一笔可跨瓦片和多个通道，一次撤销。重放前核对模型、底图、UV 和通道，在副本上试跑。

三维笔刷用 `texture.pressure` 选择 `none`、`size`、`opacity` 或 `both`。只有实际使用笔压时，录制的 `value` 才包含 `pressure`（`size`、`opacity` 或 `both`）。此时 `path` 每一行为 `[毫秒, u, v, 已校准压力]`，压力范围为 0 到 1。回放直接使用记录值，不再套用本机曲线。鼠标和不启用笔压的脚本继续使用三列。`texture.opacity` 范围为 1 到 100，`texture.hardness` 为 0 到 100。路径印章不接受笔压和硬度。

编辑笔触蒙版时，保留 `texture.brush` 录制的 `maskTarget`。`number` 是瓦片编号，`index` 是同通道自底向上的笔触序号（从 0 开始），`asset` 是原笔触的资源标识。`reveal` 为 `false` 时擦除，`true` 时恢复。目标已被替换或隐藏时回放会停止。没有改变蒙版的动作不会产生版本，也不会写进脚本。

回放二维笔触用 `op:stroke`、`target:image.brush`、`writes:1`。保留录制的 `value.document`、`layer`、`plane`（material 或 mask）、`duration`（毫秒）和 `brush`。画笔包含 `uv:true`、`radius`、`opacity`、`hardness`、`stamps` 和原有的断笔位置。录制坐标属于内部 4096 网格，不能直接套用画布相对坐标或像素半径。

可用 `arachne ui status --project PROJECT_ID --json` 查看连接状态。取消后 5 秒未获确认会断开连接。主动断开也会请求中止，重新连接前先检查工程修订。
