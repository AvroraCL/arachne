# AI 协作与命令行

让智能体先读工程，再明确允许修改的图层和通道。下面的例子只修改 R17 面漆的颜色，粗糙度、磨损和丝印都要保留。

只想交代一次改色任务，可以直接用[分两步发送的提示词](agent-start.html)。

## 安装 CLI

- Mac 将应用移入「应用程序」，在解压后的发布包目录运行 `sh install-cli.sh`。
- Windows 在安装目录打开 PowerShell，运行 `.\Install-CLI.ps1`，再重新打开终端。

执行 `arachne --help` 确认终端能找到工具。打开 [R17 副本](r17.html)，保存当前工程。在「文件 → 工程详情」找到工程 ID。以下命令中的 `PROJECT_ID` 与 `REVISION` 都需要替换为实际值。

用 `arachne draw --help` 快查试绘和提交步骤。需要全部参数和示例时，运行 `arachne help draw`。同样的用法也适用于 `project open` 和 `view`。

## 查询后写入

先查询目标图层。核对回执中的 `project`、`revision` 和 `slots`。只有 `editability.color.editable` 为真、没有写入阻碍时，才继续操作。

{{inspect}}

把下一条命令中的 `REVISION` 换成刚读到的修订号。`--if-revision` 可以拦截已经过期的修改。

{{set}}

## 验证与撤销

检查 `before`、`after` 和 `changes`，再次运行查询。确认只有 `values.color` 改变，颜色回读为 `#824c32`。如果已经是目标颜色，无需再次写入。

收到 `conflict` 时停止，重新读取并核对其他人的修改。`driven_channel` 表示参数受其他输入驱动。要恢复上一步，先检查历史，确认最后一步属于本次任务，再用当前修订号撤销。

{{history}}

{{undo}}

撤销与重做会更新工作副本。回到工作台检查后，按 `Ctrl / ⌘ + S` 保存。

## 给智能体的资料

[结构化操作说明](operations.json) 提供参数、前置条件、命令、验证字段和失败处理。[纯文本目录](llms.txt) 指向当前版本的 Markdown 原文。更多示例见[建模 CLI 参考](https://github.com/AvroraCL/arachne/blob/main/docs/cli-modeling.md)。

## 离线绘制与检查

以下命令适用于 0.4.0。打开一份 M-01 副本，将下文的 `PROJECT_ID` 换成副本 ID。用 `--brief` 获取精简回执，用 `--json` 查看完整信息。

{{summary}}

将下列内容存成 `shapes.json`。坐标以贴图左上角为原点，向右、向下递增。框的顺序为左、上、右、下，范围为 0 到 1。`region` 会把图形坐标映射到局部框内，条带宽度按框的短边计算。

```json
[
  {"name":"Base","rect":[0.64,0.25,0.75,0.38],"color":"#19202b","roughness":0.8},
  {"name":"Band","region":[0.64,0.25,0.75,0.38],"stripe":[[0.1,0.5],[0.9,0.5]],"width":0.05,"color":"#60D9C5"}
]
```

{{uvDraw}}

若交付尺寸为 2048 像素，可给每项指定 `region`，再加 `--region-grid 2048` 将区域向内对齐完整像素，减少缩图串色。

每项生成一个独立填充层和 UV 蒙版。整批可一次撤销。用 `material slots` 查看每个材质槽的剩余层数。未指定的通道保持原样。多边形和折线示例见 `arachne help draw`。

用 `--fit` 把可编辑文字等比放入指定框。默认写入主材质槽。

{{fitText}}

在已登记的 GLB 模型上，新建 UV 文字或用 `text set --layer-id 图层ID --fit 左,上,右,下` 重新适配时，工具按文字中心处的模型表面比例补偿 UV 拉伸。打开旧工程或只改内容会保留原有比例。左右编号要同样宽，请统一字体、字重、字距和实际框尺寸。明显倾斜或重叠且比例冲突的 UV 区域请手动检查。

下面两条命令分别截取 4K 贴图的一部分、输出左侧和右侧及斜前视图。请使用新的文件名。模型预览采用固定光照和 512 像素颜色贴图，未绘制的材质槽显示为中性灰。最终光照与反射请在工作台检查。

{{crop}}

{{proof}}

## 查找文字与验收交付图

同名文字可以按 UV 区域区分。用 `--kind text` 限定文字层，`--contains` 匹配图层名，`--region` 匹配包围框相交的图层，`--fields` 只保留指定字段。`material inspect` 也支持这些选项。`bounds` 是图层范围，包含透明留白。无法确定范围的图层不参与区域筛选。

{{findText}}

用 `text set --layer-id 图层ID --text V53` 修改编号。保持字体和字重时，未旋转的单行 UV 文字默认保持左边缘和基线，过长时自动缩小。加上 `--fit 左,上,右,下` 可重新居中适配，也可以单独调整范围。达到图层上限后仍可修改已有文字。

再打开一份未绘制的 M-01，将其工程 ID 填入 `BASE_ID`。把下面的内容保存为 `regions.json`，按上面的单条带和 A12 示例检查。

```json
{"material":"Porcelain","regions":{"panel":[0.63,0.24,0.76,0.39]}}
```

{{checkPaint}}

`check` 从 4K 贴图生成 2K 验收图，可用 `--size 4096` 检查原尺寸。默认允许文件中所有区域变化，`--only panel` 可缩小范围。区域外颜色和材质通道、全图自发光允许相差 1 级。色块按八邻域连通统计，颜色误差最多 2 级，忽略不足 4 像素的小点。

`--text` 核对单个正向可编辑文字层和画面中接近字色的像素，适合纯色、高对比度编号。若基准也有文字，继续比较可见左边缘、下边缘和高度，2K 容差 2 像素，4K 容差 4 像素。验收失败时仍输出报告，退出码为 6。

## 方向图与批量绘制

用 `arachne -h` 查看常用命令，`arachne guide` 查看完整涂装流程。路径追踪 `render` 需要运行工作台。离线 `view` 支持每个视角 128–1024 像素，`--regions` 可直接在模型上标注贴图方向，不修改工程。

打开两份未绘制的 M-01，以一份为 `PROJECT_ID`，另一份为 `BASE_ID`。沿用上面的 `regions.json`。

{{regionGuide}}

红箭头沿贴图向右，绿箭头沿贴图向下。回执的 `axes` 按视角列出各区域的两个屏幕角度，向右为 0°，向下为 90°。标记过小或被遮挡时可能没有角度。

把下列内容保存为 `layers.json`。使用区域名时，坐标相对于该区域，默认向内对齐 2048 像素。可用 `--region-grid` 指定其他尺寸。文字按 `fit` 等比居中，省略时使用整个区域。

```json
[
  {"region":"panel","name":"Base","rect":[0,0,1,1],"color":"#142333","roughness":0.8},
  {"region":"panel","name":"Band","rect":[0.1,0.7,0.9,0.9],"color":"#60d9c5"},
  {"region":"panel","text":"A12","fit":[0.1,0.1,0.9,0.6],"font":"plexMono","weight":700,"tracking":4,"color":"#ffffff"}
]
```

{{mixedDraw}}

下例在主材质槽绘制。每项可独立编辑，整批一次撤销。参数无效时不提交。验收在提交后执行，未通过时保留草稿并返回退出码 6，请先检查再决定是否撤销。`--size both` 从同一图像检查 2K 和 4K。`--brief` 只展开失败项，带验收的绘制返回新增层数，所有图层 ID 见 `--json`。

用 `material layers --fields id,content,color,editable` 查询文字和填充颜色能否修改。用 `text set --layer-id 图层ID --regions regions.json --region panel --fit 0.1,0.1,0.9,0.6 --tracking -4` 调整局部位置和字距。字距范围为 -64 到 256。

## 先试绘，再确认

在同一个工作工程里试排图形和文字。下面的步骤沿用上节的 `regions.json` 和 `layers.json`，从尚未绘制的副本开始。已有工程 ID 时直接使用它。

{{agentGuide}}

先用方向图核对正反面。把整套图层按从底到顶的顺序写入同一个文件。下例在已登记 GLB 工程的主材质槽试绘。

{{trialDraw}}

查看 `draft.png`。回执的 `committed` 为 `false`，工程修订、图层和撤销历史保持原样。可用 `--views left,right,hero` 和 `--tile 768` 调整视角和单格像素尺寸。模型预览使用 512 像素颜色贴图，适合看构图和方向。

修改图层文件后可以换一个新文件名，也可以明确允许替换上一张试绘图。试绘失败时保留原图。

{{replaceTrial}}

满意后把 `TOKEN` 换成最后一次回执里的 `confirm`，沿用同一组绘制参数，只提交一次。

{{confirmTrial}}

- `--check` 用提交前的状态核对本次改动。若要对照整单最初的底稿，改用 `--baseline BASE_ID`。
- 退出码 4 表示发生冲突或路径被占用。确认码不匹配时先核对工程、修订和绘制内容，再重新试绘。
- 退出码 6 表示已经提交，验收未通过。查看失败项，需要回退时核对历史，整批只需撤销一步。
- 确认后用 `project save` 另存工程。试绘阶段不必另存，也不需要撤销。

## 按实际尺寸绘制双侧标识

从一份原始 M-01 副本开始。执行下面的只读命令，将 JSON 输出保存为新的 UTF-8 文件 `islands.json`。这个文件同时包含区域坐标和尺寸。

{{panelLayout}}

在 `panels` 中找到 `Flank_L-009`，确认 `mm` 为 `[220, 79]`。岛编号会随拓扑或布局变化。若尺寸为空，改用像素或重新选择平面。将下面的内容保存为 `frame.json`。

```json
[
  {"name":"Frame","region":"Flank_L-009","pair":"x","color":"#00777F",
   "mark":{"kind":"frame","unit":"mm","size":[206,67],"cut":6,"line":2}}
]
```

{{panelPair}}

`pair` 在当前模型中按轴寻找唯一的对侧平面。命令一次创建两个可分别编辑的图层，撤销一次可同时撤回。读回图层时，`layers` 数组是筛选结果，`layerCount` 是纹理集的图层总数。

{{panelRead}}

修改一侧时，在绘制数组中提供该侧的 `layerId` 和 `mark` 里要修改的字段，例如 `{"layerId":"替换为图层 ID","mark":{"line":3}}`。已有图层不再指定 `pair`。将普通单一 UV 蒙版转换为参数化图形时，显式设置 `convert:true` 并提供完整图形。

## 跟随智能体

1. 在工作台打开工程，点右上角「跟随智能体」。按钮变蓝并显示「跟随中」。请让智能体使用同一版本的 CLI、同一个数据目录和当前工程 ID。
2. 修改材质或绘制图形后，工作台切到对应纹理集并高亮图层。编辑二维文字会打开相应画布。移动零件或复制网格时，视口会选中并聚焦可见的目标物体。底栏显示本次操作。
3. 点击画布、滚动、按 `Esc` 或手动切换工作区即可接管。点「继续跟随」回到最近一次仍有效的修改。点蓝色的「跟随中」可关闭。刷新页面或换工程后默认关闭。

![M-01 副本中，CLI 复制陶瓷白上盖，视口自动选中并聚焦新上盖。](assets/manual-agent-follow.jpg)

跟随只控制当前页面的显示。暂停跟随后，CLI 仍能写入工程，修改也会同步。需要同时改同一处时，请先让智能体停下。切换跟随状态不会增加撤销记录。

界面显示已经提交的修改。批量绘制按一次提交显示，定位最后一层。连续命令以最新修订为准。查询、试绘、失败的命令和其他工程的操作不会带走当前视角。

## AI 教学模式

阅读 [AI 教学模式](teaching.html)，或让智能体离线读取同一份说明和可执行示例。

{{uiGuide}}

{{uiConnect}}

在本机新标签页打开返回的一次性链接，保持前台。

{{uiQuery}}

核对工程与修订后，将 example 保存为 demo.json，在 M-01 副本运行。

{{uiTeach}}

核对回执，结束协作。

{{uiDisconnect}}

## 无人值守绘制和交付

使用配套的 CLI 和本机工作台服务。无需打开协作页，也无需保持窗口在前台。先新建画布，或对已有工程查询文档和图层。

{{imageCreate}}

{{imageLayers}}

可以使用已有像素层，也可以新建一层。多个文档时加 `--document 文档ID`。把回执里的 `layer` 和最新 `revision` 代入下一步。

{{imageAdd}}

把下面的数组保存为 `strokes.json`。左上角是 [0,0]，右下角是 [1,1]，每点可加第三个压力值 0–1。每笔 1–2048 个点，半径按画布水平像素计，默认画布支持 1–512 像素。可选 `opacity` 和 `hardness` 为 0–1，`flow` 为 0.01–1，`spacing` 为 0.05–2，`erase:true` 表示擦除。

```json
[{"points":[[0.1,0.2],[0.8,0.5]],"radius":12,"color":"#227799"}]
```

{{imageStroke}}

每批最多 64 笔，每批占一次撤销。中断后用原始文件、原图层和**最初的修订号**重试，`skipped` 是确认已写入的笔数。工程只保留最近 64 个笔触回执，长任务建议每个文件不超过 4096 笔。遇到其他修改或回执过期时停止核对。

{{imagePng}}

PNG 是合成结果。`arachne project save --project PROJECT_ID --output canvas.arcd` 另存可编辑工程。笔触可压缩保存在工程内，不能按归档中的 PNG 数量判断是否丢失。

## 导出带材质的 GLB

改用三维涂装工程的 ID 和修订号。命令会生成并确认当前修订的预览，完成后校验文件。只交付到本地，不上传。

{{glb}}

贴图上限支持 512、1024、2048、4096，默认 4096。纯色、统一粗糙度和金属度尽量直接写成材质参数。局部色带仍需贴图。尺寸选项作用于新烘焙的贴图，原始素材和工程不变。`reusedTextureSets` 列出复用的材质槽。覆盖已有文件需加 `--replace`。

## 检查协作连接

{{uiStatus}}

`waiting` 表示链接尚未打开，`connected` 表示已连接，`busy` 表示执行中，`cancelling` 表示等待取消，`disconnected` 表示已断开。

**工程容量**

在「设置 → 系统与性能 → 工程容量上限」查看 11 项推荐值。以 24 GiB 内存为例，默认允许导入 768 MiB、600 万个三角面的模型，每个材质槽最多 768 层。可以单独调整一项，留空恢复自动。保存后对本机这个工作台的后续操作生效，不随工程或导出的设置预设传递。

先运行 `arachne limits` 查看各项的推荐值、当前值和程序支持的最大值。例子中的 `triangles` 指导入场景的三角面总数，`faces` 指单个网格的编辑面数，`modelMiB` 指导入文件大小。超过推荐值可能导致卡顿、崩溃或丢失未保存的工作。建议先保存副本，确认愿意承担风险后再使用 `--accept-risk`。

```sh
arachne limits --set triangles=12000000 --set faces=2000000 --accept-risk
arachne limits --set faces=0
arachne limits --reset
```

三条命令依次调整两项、只让编辑面数恢复自动、全部恢复自动。提高上限不会增加可用内存。文件格式、磁盘余量和运行时可用空间仍会限制操作。

用 `arachne studio schema plan --json` 查看本机每槽上限，`material slots --brief` 查看余量。单次 `draw` 仍可提交 128 个图形。换到较小内存的电脑时，已有超额图层可以保留、修改或减少。工程包上限为 3 GiB，打开前还会检查磁盘余量。交给旧版本用户前请保留原工程副本。

导出 GLB 时可指定 `--size 8192`。默认仍为 4096。8K 使用已登记 GLB 的原始表面重新烘焙，旧投影绑定需先处理。临时磁盘至少要留出 1 GiB。长任务可用 `--timeout` 增加命令行等待秒数。路径追踪任务连续 30 分钟没有进展才会触发停滞保护。

## 产品建模与棚拍

保持工作台运行。先让智能体读这份内置速查，它包含可以保存为 `plan.json` 的完整示例。只读速查时可以离线。

{{studioGuide}}

用下面的命令生成双材质示例，将输出保存为 `plan.json`。离线查询 `arachne studio schema` 可看流程，末尾加 `parts`、`draw`、`camera`、`lighting`、`render` 或 `mesh` 可单独查参数、单位和范围。

{{studioSchema}}

用 `cyclorama` 创建无缝摄影棚。底面中心为原点，背景墙在负 Z 方向，`radius` 控制弧面半径。`ring` 用同一字段设置内孔半径，`knob` 自带滚花。模型与相机 Y 轴朝上，灯组 Z 轴朝上。背景会影响灯光位置，调整背景后请检查布光。

**从零建模**　把 `parts` 数组放进清单，用 `studio run` 的 `--new 产品名称` 代替 `--project` 和 `--if-revision`。立方体与正圆柱支持 `"bevel":0.002`，表示 2 毫米的实体圆角。光照选 `"lighting":"metal"` 可生成四盏可编辑面光。新建工程与应用图层是两个步骤。若第二步失败，用回执中的工程 ID 继续，避免重复新建。

**已有工程**　先查物体编号、材质槽、相机与修订。此时清单里的 `parts` 会被忽略。

{{studioInspect}}

用 `bounds.subject.size` 取主体长宽高（XYZ，米），用 `bounds.scene` 取含背景的范围。主体统计按原名排除 Cyclorama、Sweep、无缝背景和弧形背景，`excluded` 列出实际排除项。自定义灯先按灯组旋转角旋转，再用 `lightOrigin + [x,z,-y] × lightRadius` 换算世界位置。完整回执还列出各物体范围。

**局部返工**　只提交要改的层。下面的清单把 Shell 槽中的 Band 改为 21 条刻度，保留图层 ID、顺序和分组。先预检，再用返回的修订号提交。未指定 `replace` 的层仍会追加。

```json
{"slot":"Shell","layers":[{"replace":{"name":"Band"},"name":"Band","color":"#EAE6DC","width":0.005,"ticks":{"from":[0.1,0.3],"to":[0.9,0.3],"count":21,"length":0.08}}]}
```

同名层请改用 `"replace":{"id":"图层ID"}`。需要给出该层的完整定义。仅支持同类型的独立填充、简单 UV 图形和 UV 文字。锁定层、实例及复杂蒙版受保护。用 `studio schema draw` 查阵列、直线和环形刻度、网格及正弦波。每组图形生成一个蒙版层，保留清单便于以后调参。单行文字显式指定 `align` 时贴合适配框，省略时保持居中。

**旋钮方向**　用 `layout --islands --slot Dial --project ID --brief` 找圆盘。看 `world.normal` 区分正面与背面，`world` 沿用相机的 Y 向上坐标。圆盘的 `mm` 是两轴直径，四角没有可绘制表面。把端面的 `region` 和 `clock` 分别传给图层和 `ticks.clock`，设 `count` 为 1，`start`、`end` 都为 90 即指向三点钟。用 `view --project ID --focus Dial --views front --output dial.png` 单独查看物体。

草稿状态下可继续使用 `studio run`。只改一个填充层时，可用 `arachne material set --project ID --slot Shell --layer-id LAYER_ID --color "#92552f" --draft --if-revision N`。将 N 换成当前修订号。修改可撤销，正式工程保持原样。省略 `--draft` 会直接写入正式工程，此时需要先保存已有草稿。实例层请在材质面板同步修改，或先解除实例关联。

多个材质一起改时，用 `slots` 数组，每项填写唯一槽名 `slot`、图层 `layers` 和可选区域表 `regions`。区域名只在本槽有效。`fill.edgeWidth` 控制边缘磨损。单槽旧清单仍可用。每槽上限由本机内存决定，整批最多新增 512 层，另可提交 128 项场景设置。预检不写入也不出图。用 `--brief` 看各槽操作数量和替换总数，用 `--json` 查新增和替换图层的 ID。

{{studioPreview}}

检查 `warnings`。若提示文字可能重影，先核对指定的两层。下标从 0 开始。可以用 `--set /camera/fov=30` 临时修正已有字段。正式提交需带上同样的参数。用上一步的修订号提交，整批修改可以一次撤销。

{{studioCommit}}

**中途出错**　遇到修订冲突时先重新读取工程。已有任务编号时，用 `render status` 查询进度或下载成图。确认场景已经提交且确需重新出图后，只执行渲染，避免重复插入图层。

{{studioResume}}

## 从命令行调用插件

启动本机工作台，打开工程。用 `arachne plugin list --json` 查看插件，`arachne plugin inspect tint --json` 查看批量调色的参数和权限。

1. 用 `arachne plugin install tint.arcplugin` 暂存本地包，在「设置 → 插件与工具」确认。需要本机程序的插件可访问当前账户下的文件和网络，只信任核实过的版本。
2. 用 `arachne plugin run tint.layers --project ID --json` 查询图层。把实际槽名和图层 ID 写进 `args.json`，例如 `{"slot":"Porcelain","layers":["图层ID"],"color":"#3274b6"}`。
3. 用 `arachne plugin run tint.apply --project ID --from args.json --preview --json` 核对变化。将 `--preview` 换成 `--if-revision N`，其中 N 是预览返回的修订号。整批修改可一次撤销。

**0.4.0** 可用 `plugin pack` 和 `plugin validate` 打包及检查 ZIP 和 AEP 插件。通过 `plugin capabilities --json` 的 `host.capabilities` 查看支持的能力。预览返回 `previewToken` 时，建议提交时在修订号后追加 `--if-preview TOKEN`，核对插件版本、参数和修改内容。

[下载示例源码及查看打包步骤](https://github.com/AvroraCL/arachne/blob/main/docs/extensions.zh-CN.md)

## 多材质槽绘制与返工

0.4.0 支持在已登记的 GLB 副材质槽上试绘、添加贴花和修改文字。下例中的 `Latch` 换成实际槽名，每条命令前加 `arachne --project PROJECT_ID`。

- 用 `draw --slot Latch --from layers.json --preview draft.png` 查看效果。满意后把 `--preview draft.png` 换成 `--confirm TOKEN`，图形和文字可一起撤销。
- 用 `asset import --slot Latch --file logo.png --placement-json place.json` 添加贴花。位置文件可写成 `{"x":0.5,"y":0.3}`。
- 整张 UV 贴图可用 `asset import --slot Shell --slot Shell_2 --file color.png --placement-json '{"x":0.5,"y":0.5,"scale":1}'`。逐个列出需要同步导入的槽，一次撤销。省略 `scale` 时仍用 0.25。
- 用 `material layers --slot Latch --brief` 查图层 ID。用 `text set --slot Latch --layer-id ID --text B14` 修改文字。
- 用 `material layer --slot Latch --layer-id ID --x 0.4 --scale 0.25 --rotation 15` 原位调整 UV 贴花。把变换参数换成 `--hide`、`--show` 或 `--delete` 可隐藏、显示或删除图层。删除组会同时删除子层。
- 旧工程若缺图，先备份，再对副槽的源材质贴图层执行 `material layer --slot Latch --layer-id ID --restore-maps`。命令从原始 GLB 补回缺失的法线、环境遮蔽和自发光贴图，跳过已配置的通道，可撤销。
- 指定 `material preview --slot 槽名` 可直接查看尚未绘制的 GLB 材质，包括底色、透明度与嵌入贴图。预览只临时读取原始材质，不创建图层和撤销记录。`--size original` 会按内嵌贴图的首个可绘制通道和导入规则取尺寸，找不到尺寸时才回退到 512×512。
- 用 `material preview --all-slots --channel all --size original --output maps` 导出已建纹理集。每槽按首个带贴图的填充层取尺寸，优先用底色，最长边 4096。找不到尺寸时按 512×512 导出，回执标记 `sizeFallback`。也可指定 `1024`、`2048` 或 `2048x1024`。

0.4.0 每个材质槽按内存支持 128 至 1,024 层。用 `material slots` 查看剩余层数 `remainingLayers`。还需用 0.2.5 打开工程时，请在超过 64 层前保留一份副本。

## 组装与造型检查

源稿用米和角度，Y 轴向上。`rotation: [90,0,90]` 表示依次绕固定世界轴 X、Y、Z 右手旋转。等效的局部轴顺序为 Z、Y、X。此例中，部件原来的局部 +X、+Y、+Z 分别朝向世界 +Y、+Z、+X。圆柱原本沿 +Y，旋转后沿 +Z。

单独保存桌面和支架的部件数组，再逐批加入同一份源稿。做剖面时可以用相同步骤新建另一份源稿，只加入要保留的部件。部件名须唯一，同名材质的颜色、金属度和粗糙度须相同。

下面两个示例依次保存为 `top.json` 和 `legs.json`。

```json
[{"name":"Top","shape":"cube","position":[0,0.76,0],"size":[1.2,0.04,0.68]}]
```

```json
[{"name":"Rail","shape":"cylinder","rotation":[90,0,90],"position":[0,0.71,0],"size":[0.04,0.6,0.04]}]
```

```sh
arachne project create --file desk.json --name Desk
arachne part add --file desk.json --from top.json
arachne part add --file desk.json --from legs.json
arachne project save --file desk.json --output desk.arcd
arachne project open desk.arcd --json
```

将 `ID` 换成打开工程时返回的工程 ID。下面的命令为每排视角输出两行，灰模在上，材质在下。两行共用正交机位、暖光和可见范围。可加 `--focus 部件名` 单看一个部件。

```sh
arachne view --project ID --views front,hero --compare-materials --output pair.png
```

快速预览使用底色、金属度和粗糙度。未绘制的槽使用 GLB 材质参数。玻璃透射、法线细节和场景灯光请在路径追踪出图中检查。

若自行组装了 GLB，可在导入前运行 `arachne part check-materials --glb room.glb --json`。错误时命令返回非零状态，`details.issues` 列出节点、网格、图元和槽号，编号从 0 开始。`unusedSlots` 指没有任何网格图元引用的材质，`defaultMaterialPrimitives` 统计使用默认材质的图元。两者都不算错误。检查只读，不会删槽或重排索引。

## 动画局部返工与出片

工作台和 CLI 需要同步更新。已确定目标帧和新值时，Agent 优先使用一次 `animation edit`。命令会读取原始关键帧和当前修订，带修订提交一次，再从工作台读回核对。已知预期修订时可加 `--if-revision N`。把 ID 换成工程编号。

```bash
arachne animation edit --project ID --camera view --frame 80 --fov 50
```

单项回执给出原值、结果和修订号。若 `verified` 与 `othersUnchanged` 均为真，无需另查。检查覆盖同一帧全部数值、插值、其余轨道和工程文档字段，不含更新时间、修订号及外部文件内容。修订冲突时先检查最新状态。若已提交但复核失败，请先核对工程，勿直接重试。

批量修改已有帧用 `arachne animation edit --project ID --from edits.json`。下面两项共用一次提交和一次撤销。文件也可通过 `--from -` 从标准输入读取。字段名及下标见 `animation edit -h`。同一通道不能重复指定。

```json
[{"kind":"camera","target":"view","frame":80,"field":"fov","value":50},
 {"kind":"camera","target":"view","frame":80,"field":"eyeX","value":2}]
```

跨多次操作对比时，先运行 `arachne project snapshot --project ID --output before.json`，之后运行 `arachne project diff --project ID --from before.json`。只返回新增、删除或变化的分区和轨道路径。快照是文档指纹，不能用于恢复工程。请选择新文件名。

只查询时用 `animation key`。省略通道返回一个原始关键帧。以下为分步操作，N 表示查到的修订号。

```bash
arachne animation key --project ID --kind camera --target view --frame 301 --channel 9 --brief
arachne animation key --project ID --kind camera --target view --frame 301 --channel 9 --set 42 --if-revision N --brief
arachne animation inspect --project ID --brief
arachne animation schema
```

通道下标从 0 开始。多帧用 `animation patch --from keys.json --if-revision N`，局部布光用 `environment patch --from world.json --if-revision N`，都要加 `--project ID`。对象按字段合并，数组整体替换，清除可选字段用 null。每次提交可一步撤销，轨道锁定或修订过期时拒绝修改。`environment inspect` 省略全景大图。把 world.json 换成 HDR 或 EXR 文件即可导入全景。

**快速调海**　一次修改并复核指定参数，保留其他设置。多人协作时加 `--if-revision N`。只调海面时省略 `--hdr` 和 `--hdr-width`，无需重传全景。航迹泡沫需要先在工作台配置船舶航迹。

```bash
arachne environment inspect --project ID --ocean --brief
arachne environment edit --project ID --hdr sky.hdr --hdr-width 4096 --height 1.36 --swell 1.33 --water-color '#123947' --detail 1.06 --wetness 0.89 --foam 0.46 --wake-foam 0.75 --fog 0.048 --brief
```

加 `--brief` 精简回执。路径追踪动画可用 `--denoise oidn-detail` 保留材质细节，只支持不透明画面。

路径追踪导出会固定每个像素的采样序列。连续导出 MP4 或 WebM 并使用 OIDN 时，默认开启跨帧降噪。若快速运动有拖影，可用 `--temporal off` 关闭。选择 `--resume` 或画面超过 8,388,608 像素时，只做逐帧降噪。`--temporal on` 要求连续导出且在上述像素范围内。

动画导出的「时序重建」默认选「原生」。连续、不透明的路径追踪视频会利用物体运动和深度匹配上一帧，切镜时清空历史，海面反光减少历史混合。开启多次运动模糊时使用原有跨帧滤波。

要缩短试片时间，在上述视频命令中加入 `--upscale quality`（按输出宽高的 75% 渲染）或 `--upscale balanced`（按 2/3 渲染，例如从 720p 重建到 1080p）。支持 MetalFX 的统一内存 Mac 可选 `--upscale metalfx`（macOS 13 及以上，同为 2/3）。这三档会开启跨帧处理，要求边长至少 16 像素、总计不超过 8,388,608 像素，不能搭配续渲、多次运动模糊或 `--temporal off`。细线和文字可能变软，交付前建议用 `--upscale native` 对照。

在插件中心或用 `arachne aep enable neural-render` 启用「神经重建与材质细节」。在 `animation render` 后加 `--neural-material "Flight deck" --neural-water` 可处理指定材质和海面。材质名按工程实际名称填写，区分大小写，可重复指定最多 32 个不同材质。只处理海面时省略材质参数。用 `--neural-detail 35 --neural-stability 65` 调整强度（默认值，范围 0 到 100）。自动使用底色与法线辅助的 OIDN。要求原生不透明路径追踪，尺寸限制与时序重建一致，不能续渲。PNG 机位表的每一格独立处理。回执中 `neural.affectedPixels` 表示进入处理范围的累计像素数，`resets` 包括首帧。

要让船板和浪花更明显，可追加以下参数，替换为自己的材质名。起伏只作用于已选材质，允许多次传入 `--neural-relief`。两项强度范围都是 0 到 100。勾选起伏后默认强度为 70，海浪层次默认关闭。旧命令保留原效果。

```sh
--neural-material "Hull enamel" --neural-relief "Hull enamel" --neural-relief-strength 85 --neural-water --neural-waves 80
```

动画导出与单张出图共用硬件加速设置，在 Mac 上优先使用 Metal。比较耗时请看 `--json` 回执。单位均为毫秒，`drawMs` 是累计绘制时间，`elapsedMs` 计到文件写完，`totalMs` 还计入启动命令和关闭渲染组件的时间。三者有重叠，不能相加。使用 `--brief` 时，只有额外等待达到一秒才会显示 `totalMs`。

先试渲再出片。CLI 复用工作台图形运行时，默认路径追踪，实时材质加 `--realtime`。视频默认混入选段内已随工程保存的音轨。仅本机缓存的声音不会进入命令行渲染，回执 `audio.skippedLocal` 会标明跳过的轨数。交付前可用 `--audio on` 要求混入声音且音轨齐全，缺少原文件时先在动画属性里点「收集到工程」。`--audio off` 导出无声画面。

```bash
arachne animation render --project ID --frames 281,335,341,430 --resolution 640x360 --output views.png
arachne animation render --project ID --frames 281:430 --resolution 1920x1080 --samples 8 --denoise oidn --resume --output film.mp4
```

单帧 PNG 用 `--frame 301`，多机位用 `--shots shots.json`，数组每项包含 frame 和可选的 camera 数组。加 `--compare views.png` 把旧图放在左侧。MP4 和 WebM 的起止帧均包含在范围内。启用续渲后预留无损 PNG 的磁盘空间，中断后重跑原命令即可复用校验通过的帧。修改修订或渲染参数会使用新缓存，成功后清理本次缓存。

**准备模型贴图**　只有底色时可用 `arachne asset derive --file deck.png --output maps --wrap` 按亮度估算凹凸。`--wrap` 适用于可平铺的图像。已有独立灰度图时，按实际尺寸生成法线，避免把甲板标线误当凸起。

```bash
arachne asset derive --file deck.png --height-map height.png --roughness-map rough.png --metallic-map metal.png --ao-map ao.png --size-m 244x26 --relief-mm 34 --sobel --output maps --brief
arachne asset bind-pbr --file ship.glb --from bindings.json --output ship-pbr.glb --brief
```

第一条生成 normal.png 和 orm.png。ORM 红、绿、蓝依次存环境遮蔽、粗糙度、金属度。省略遮蔽图时红通道为白色。第二条按 bindings.json 批量绑定贴图并另存 GLB。路径相对清单，材质用唯一名称或从 0 起算的编号。

```json
[{"material":"Flight deck","color":"deck.png","normal":"maps/normal.png","orm":"maps/orm.png","normalScale":0.93,"occlusionStrength":0.82}]
```

`material-batch --project ID --from slots.json --if-revision N` 批改已导入的 GLB 源材质。主材质和已启用的纹理集仍用图层修改。

## 动画导入与批量采样

**多人修改**　读取动画前，用 `arachne project history --project ID --json` 记下 `revision`。如果是 2，写回时加 `--if-revision 2`。工程有新改动时，命令返回 `conflict` 和当前修订号，不写入，也不增加撤销记录。请重新读取并合并改动后再提交。省略参数仍会整体替换动画。

{{animationImport}}

**批量采样**　工作台只读取一次工程。用 `--frames 起始帧:结束帧[:步长]` 指定范围，步长默认为 1。下面的例子返回第 1、3、5 帧，直到第 239 帧。只有步长正好落在结束帧时才包含它。

{{animationFrames}}

返回工程修订号 `revision`、帧率 `fps` 和按顺序排列的 `frames`。每项包含请求帧号 `frame`、时间轴帧号 `sourceFrame` 和与单帧采样一致的 `pose`。加上 `--clip Walk` 时，从片段第 0 帧开始计数。比如片段从第 25 帧开始，`--clip Walk --frames 0:2` 对应时间轴第 25 至 27 帧。

一次最多采样 4096 帧、合计 131072 条轨道姿态。请求过大时请分段，合并前确认各段的修订号一致。

## 直接打开整车模型

在「文件 → 打开工程文件」选择 OBJ、GLB 或 glTF，也可以拖到工作台。只选 OBJ 会保留物体和材质槽。要读入材质参数和源贴图，一并选择 MTL 和图片。整个 OBJ 都没有 UV 时会自动展开并打包，不会把原图套到新坐标上。已有的 UV 不会重新排列。

{{openModel}}

将文件名换成你的模型。配套文件逐个加 `--attachment`，例如 `--attachment car.mtl --attachment hull.png`。外置 glTF 同样要指定 BIN 和图片。缺图时可用 `--no-textures`。默认 Y 向上，Z 向上的 OBJ 加 `--up z`。

从回执取 `project` 和 `import.material`，用 `import.generatedUV` 确认是否自动展开。重复操作请复用工程 ID，每次打开都会创建新副本。自动选择会跳过不能绘制的材质，模型部件仍保留。用 `--material Graphite` 按源文件中的完整材质名选择。GLB 和 glTF 重新导出后即使材质槽次序改变，也可沿用原名。重名时会停止导入并列出可绘制的槽号，可改用 `--material 2` 指定编号（从 0 起）。材质名本身是数字或 `default` 时，用 `--material-name 2` 或 `--material-name default`。

仅当无底色贴图的材质需要在 0–1 之外重复同一图案时，勾选「超界 UV 平铺」或加 `--repeat-uv`。这会保留原坐标并按周期绘制。已有底色贴图遵循原采样器。各瓦片内容不同的 UDIM 请保持关闭。

{{modelProof}}

先在固定光照下对照灰模和材质，再用 `draw --preview` 试排图案。预览加 `--brief` 时，超过四个未绘制材质只返回数量，需要完整清单时用 `--json`。

## 工程检查与交付预设

打开工作台，启用「战雷涂装导出」。在材质工作区的「表面工具 → 战雷涂装导出」核对游戏源名、材质和法线约定，点「保存交付预设」。下次点「按预设交付」并选择 JSON，即可下载包含 `skin.zip`、四视图和检查报告的交付包。游戏使用内层涂装包中的 DDS 和 BLK。四视图用于核对排版，使用固定光照和 512 像素预览，未绘制槽显示为灰色。

预设保存已解析的 BLK 映射与所选原图保护规则，不包含模型、贴图或补充 DDS。依赖补充 DDS 时继续使用「导出并校验」。保护依赖「原始贴图保护」插件和同一份原始模型。合集成员变化或面板中的保护规则与预设冲突时，请重新核对并保存。

没有浏览器保护规则时，也可以用下面的命令为主材质创建预设。把 `m01` 换成游戏贴图名。省略 `--skin m01` 可仅做通用交付，不需要战雷插件。加 `--glb-size 2048` 可附带 GLB。

{{deliveryInit}}

命令行预检和交付需要运行本机工作台。导出战雷涂装时，启用「战雷涂装导出」后，CLI 会分批读取贴图并在本机编码 DDS、打包和校验，无需启动浏览器。

命令行只读取预设中明确保存的保护规则。将预设命名为 `vehicle.delivery.json`。预检核对 UV、材质映射、保护范围和已配置的区域规则，不生成 DDS 或文件。

{{deliveryCheck}}

{{deliveryRun}}

每次交付指定新目录。执行时核对修订、回读 DDS、校验 BLK 引用和压缩包。通过后才写出完整目录，报告包括文件大小和 SHA-256。验收失败返回 `passed=false` 和退出码 6，查看 `failedStep` 与 `acceptance`。仍需进游戏核对实际显示效果。

### 自动检查全模型

在「战雷涂装导出」点「检查全模型」，无需预设。切换材质查看 UV 检查图，鼠标移到绿框上可查看对应零件和估算的表面框宽高比。点「保存检查结果」下载检查图、报告和全部接缝坐标。命令行无需启用战雷插件。

{{deliveryScan}}

不加 `--output` 只返回结果。用 `--json` 代替 `--brief` 查看每个材质的 `labels` 和色差样例。预检与交付也会自动扫描。常规交付增加 `inspection.png`，完整的 `seams.json` 只在单独扫描时导出。

- 青色为同一物体内 UV 断开的边，紫色为材质边界。只配对有两个有效相邻面的边。接缝数按网格边段计算，开放边和非流形边单列。
- 橙色表示连续至少三对采样的 RGB 通道差值超过 48。短边和窄面会尝试在两侧三角形内部配对像素中心，按接缝方向对齐。材质边界、超界 UV 和独立 UDIM 瓦片不比色。
- 用 `sampled / seamEdges` 查看比色覆盖率。`supplemental` 为补采段数，`sparse` 为两侧都换到新像素的采样不足三对的边段，两项均计入已比色，可能重叠。采样少时，即使没有橙色提示也值得放大核对。先用 2K，配对失败后按需读取受影响材质的原生 4K 预览。`fineSampled` 是其中靠 4K 补回的段数。已登记的 GLB 如仍有可配对的窄面，会按需烘焙原生 8K 像素所在的行，补回的段数记为 `sampled8k`。原工程分辨率不变。
- 补采记录用 `pixelPairs` 代替线段，索引从左上角按行计数，从 0 开始。每行像素数取该段的 `sampleResolution`，旧报告回退到 `inspection.resolution`。未比色原因见 `skipped`，例如面内没有合适像素（`noInteriorPair`）、两侧无法对齐（`unaligned`）、8K 面内无可用颜色（`noCoverage8k`）或 8K 烘焙不可用（`unavailable8k`）。
- 绿框表示可编辑文字或 2K 基础贴图上的成组字形。鼠标指向绿框可查看读数、零件和表面宽高比。零件与框比例依据中心点估算，文字层的框可能含透明边距。
- 贴图识别支持旋转的大写英文字母、数字和连字符。内置点阵、IBM Plex Mono、思源黑体、Liberation Sans、Sans Narrow、Serif、Mono、Noto Sans、Noto Serif、Caladea 和 Carlito 样本，涵盖常规、粗体和部分斜体。无需联网或安装字体。`rotation` 表示相对贴图水平向右的顺时针估算角度，外框始终与贴图坐标轴对齐。`recognized` 是读出的区域数，`readings` 最多列出 12 个不同读数。完整结果见 `slots[].labels[]`。`source: raster` 的 `content` 仅供复核，`similarity` 为最弱字形的模板相似度，不能当作正确率。
- 对轻微裁切、细笔画相连和紧排的印刷编号会尝试补读。缺一个字时，标签的 `partial` 用 □ 标出缺字，例如 □-05。报告的 `inspection.partial` 单独计数，缺字读数不计入 `recognized` 或 `readings`。小字、大面积裁切、手写连笔和形近字符仍可能漏读或误读。
- 黄色标记两类风险。`sparseContrast` 指色差超过 48 但独立采样不足三对的边。`filteredRisk` 指沿同一边双线性过滤后，CIEDE2000 色差平均至少 6 且峰值至少 10 的边。`filtered2k` 固定用 2K 线性光采样。两类风险与橙色计数可能重叠，请勿相加。
- 选择接缝后点「定位双面」，在模型与 UV 中对照橙、蓝两面。每个材质最多展示 256 段，优先列出橙色项。前 32 段强色差候选会尝试计算修复层。请先排除有意分色，再点「生成修复层」。修复层是一张可隐藏、可撤销的局部颜色贴花。对两侧底色一致的平涂区域，工具会沿同一条内侧采样路径核对 2K 与原生 4K，按 4K 像素修复，并检查 2K 预览。纹理区域仍可使用 2K 拟合。4K 最大色差指该段采样路径上 RGB 单通道差值的最大值，不代表过滤后的边缘色差。补采不足、编号附近、归属不清或受保护的区域可能只提供定位。修复后重新扫描，以实际合成结果为准。
- 实际导出时，`skin.mipChecks` 记录生成的 DDS 各级尺寸。GLB 颜色图的 `risk` 是该级风险段数，`new` 与上一级比较。未保护的 DXT5 颜色图还会与压缩前原图比较。缺少基准时首级为 `null`。法线图只核验文件和缩小层结构，未参与感知比色。
- 可选「编号 OCR」默认关闭。在插件中心同时启用它和「战雷涂装导出」，重新检查全模型。点「下载模型」获取 [Ocrs 识别模型](https://ocrs-models.s3-accelerate.amazonaws.com/text-recognition.onnx)，再点「导入 OCR 模型」。点击绿框自动校正方向，或设置顺时针角度后拖框选一行。仅本机处理，本页关闭后需重新导入。读数不符时插件会尝试用两种留白复读。如果编号开头被裁切，只在残笔和后续字符能匹配多组相近字形时给出首字推断，并保留原读数。请对照原图确认。OCR 不会改写工程或命令行扫描结果。

自动扫描用于复核，不会因有意分色或候选文字阻止交付。需要强制验收时，用 `labels[].bounds` 设定区域，或选取 `seams.json` 中同材质且有采样的 `samples` 作为两侧线段，复核后填写下面的规则。

### 可选的编号、接缝与区域保护

默认不做区域验收。可在预设顶层添加 `checks` 数组，下面是一个数组元素。将基准 ID 换成同一 UV 的独立工程，按自己的贴图调整坐标和阈值。

```json
{"baseline":"BASELINE_ID","area":{"material":"Porcelain","regions":{"code":[0.35,0.35,0.65,0.65]}},"rules":{"size":"2048","text":["code=23"],"aspect":{"code":[1.3,1.8]},"seams":{"edge":{"a":[0.55,0.71,0.59,0.71],"b":[0.55,0.715,0.59,0.715],"maxDelta":10}}}}
```

坐标从左上角起算，范围为 0–1。区域外的颜色与材质通道、全图自发光与基准对比。`size` 支持 `2048`、`4096` 和 `both`。`text` 要求区域内有单个可编辑的正向文字层。`aspect` 结合文字像素边界和中心点的 UV 拉伸，估算模型表面的宽高比，无法可靠测量时不通过。`seams` 沿指定的两条同向线段比较 RGB，各通道最大差值不能超过 `maxDelta`。请在接缝两侧的 UV 岛内部指定对应线段，只检查这些采样线。

## 管理工程

`arachne project list --json` 返回工程 ID、修订号和目录内文件的总字节数 `sizeBytes`。无法读取大小时省略该字段。选定工程后先关闭使用它的窗口。重命名和删除均需明确指定 ID，建议加上 `--if-revision` 防止误改。

- 重命名用 `arachne project rename --project PROJECT_ID --name 新名称 --if-revision REVISION --json`。
- 经用户确认后，用 `arachne project delete --project PROJECT_ID --if-revision REVISION --json` 移入系统回收站。系统回收站不可用时操作失败，保留原文件。

{{development}}

## 画板、矢量图和批量交付

先查询工程，核对画板、图层 ID 和修订号。以下示例可单独使用。替换所有大写占位符，每次写入后重新查询，使用最新的 `revision`。

{{imageLayers}}

导入本地 SVG 并新建画板，路径、单行纯色文字和内嵌静态 PNG 可分层编辑。加 `--document DOCUMENT_ID` 可导入已有画板。

{{imageBoardImport}}

把源画板的图层或组复制到目标画板。多个图层 ID 用逗号分隔。要关联整张源稿，可改用 `place` 并去掉 `--layer`。

{{imageBoardCopy}}

用已完成的渲染任务新建关联画板。去掉 `--link` 只保留这一帧。

{{imageBoardRender}}

用内置路径追踪输出多层 EXR 后，下面的命令会新建一张画板。成图和空白绘制层可见，世界法线、深度、主灯遮挡、物体 ID 和材质 ID 默认隐藏。

{{imageBoardRenderPasses}}

- 只要法线和深度时用 `--passes normal,depth`，新建的画板使用 16 位线性数据。其他可选值为 `beauty`、`shadow`、`object` 和 `material`。用 `--document DOCUMENT_ID` 置入已有画板。再加 `--layer LAYER_ID` 可替换单个图像层，一次限一个通道。
- `--link` 让底图跟随后续完整单帧出图。缺少的通道保留原图。核对回执中的 `document` 和 `passes`，其中 `depthRange` 是该帧深度范围。深度图近白远黑，ID 图用颜色区分。请保留 EXR 获取原始浮点值。

导出指定图层为 SVG。省略 `--layer` 可导出整张画板。导出的 SVG 含完整 PNG，裁剪和蒙版不会删除敏感像素。

{{imageBoardSvg}}

将全部画板和图层复合打包成 ZIP。用 `--document A,B` 限定画板，去掉 `--comps` 仅导出当前画面。核对回执里的 `files` 数量，已有文件默认不会覆盖。

{{imageBoardBatch}}

### 选中渲染物体并改色

查询本帧的物体与材质编号，再把指定区域作为透明背景的独立着色层放在成图上方。

{{imageBoardRenderIds}}

{{imageBoardTint}}

重复使用 `--object` 和 `--material`，可一次置入最多 64 个目标，只读一次 EXR。给一个 `--color` 可统一上色，或逐个给颜色，顺序是先物体、后材质。有目标缺失、重复或本帧完全不可见时，整批不写入。一次撤销可移除整批。

{{imageBoardTintBatch}}

也可用 `--object 3` 指定本帧物体编号，或用 `--object name:123` 指定名为 123 的物体。关联时按唯一名称重新查找，重名请改用编号并去掉 `--link`。检查 `passes` 中着色层的 `selection.pixels`，它记录实际选中的像素数。保留原成图，后续可单独修改叠加颜色。

### 与 Photoshop 和 Krita 交换图层

导入 8 或 16 位 RGB 的 PSD，或含 8 或 16 位静态 PNG 图层的 OpenRaster 文件，新建一张画板。输入上限为 512 MiB。查看 `warnings`，再用回执中的 `documentId` 和新 `revision` 继续操作。

{{imageBoardImportLayered}}

输出文件扩展名决定格式。将 `poster.ora` 改为 `poster.psd` 即可交付 PSD。默认保护同名文件，确认覆盖才加 `--replace`。

{{imageBoardExportLayered}}

置入图层默认按画板裁切。允许接收者看到画板外内容、需要重新构图时，再加 `--keep-placed`。核对 `keptPlaced` 中保留的原尺寸、像素对齐图层数。如果没有符合条件的图层，命令会停止，保留原有输出文件。

分层副本沿用画板位深，默认转为 sRGB。宽色域 RGB 画板可加 `--color-space document` 嵌入原配置。用回执中的 `colorSpace` 核对输出。副本保留组和常规混合模式，文字、形状和效果按层栅格化。保留原工程继续编辑。线性数据画板请导出 PNG 或 EXR。

保留剪贴关系和独立位图蒙版时请用 PSD。调整图层或混合条件阻止导出时，在画板副本中合并相关图层，或导出合成 PNG。
