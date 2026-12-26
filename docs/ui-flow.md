# 工作台操作编排 v1

## AI 执行入口

智能体先运行 `arachne ui guide --json`，直接读取[教学模式手册](../manual/zh/teaching.md)和可运行的 example 对象。普通工作台没有录制面板，也不会连接控制通道。需要视频时用下方隔离运行器和 [M-01 示例](../examples/ui/m01.json)。

试试 [M-01 笔触与拖拽示例](../examples/ui/m01-gestures.json)。它从仓库里的初始 M-01 开始，拖动时间轴与关键帧，在机身绘制蓝色材质笔触和洋红色 UDIM 笔触，分别检查并撤销修改。实际写入会增加工程修订号，演示结束后会保留视角和工具设置。

## 轨迹采集

经操作者同意，在专用协作页通过 CLI 的 record 和 stop 采集已登记控件、笔触、视角与拖拽。检查返回的 warnings，回放前恢复初始状态。

| 操作 | 回放依据 |
| --- | --- |
| 二维图像、三维材质自由笔触 | 图像文档或材质槽、图层、绘制目标、笔刷参数，以及经过原画笔处理的 UV 或空间落笔点。保留已采集的压感、法线和断笔。 |
| 三维视口 UDIM 笔触 | 材质槽、通道、颜色、直径、归一化路径和录制时的投影。调整窗口后仍按原投影生成笔刷覆盖区域。 |
| 物体模式复制 | 仅成功提交后记录源模型 SHA-256、变换草稿 SHA-256、源和副本 ID、Z-up 位移和结果模型 SHA-256。取消、拒绝不录为复制。 |
| 移动、旋转和缩放 | 记录图像图层的变换参数，或物体模式下的模型标识、物体 ID 与变换矩阵。 |
| 拖动数值、时间轴与关键帧 | 记录参数值或帧号。移动关键帧时也保存选中轨道和原帧号。 |
| 单个材质或图像图层排序 | 源图层、目标图层与放置位置，支持上方、下方和文件夹内。 |

在相同初始工程上回放。目标图层和物体要存在、可用，UDIM 要处于相同的材质槽、通道和分辨率。在脚本里新建材质层时，录制器用 bind 把原 ID 对应到本次新层的 ID。已有图像文档、图层和关键帧依赖原 ID 或轨道。外部文件拖入、批量图层排序、编辑模式顶点拖动、UV 编辑器笔触、拾取、组合键选择和未登记的控件不保证录制，请分开处理。

## 从 CLI 驱动专用工作台

先执行 `arachne ui connect --project ID --json`，在本机新标签页打开返回的 url。链接仅可使用一次，120 秒失效。每个工程只允许一个协作页。用 query 返回的工程修订号替换 N，用实际工程 ID 替换 ID。开发环境可追加 --data-dir 指定运行中服务的数据目录。

```sh
arachne ui query --project ID --prefix workspace. --json
arachne ui record --project ID --json
arachne ui stop --project ID --output my-flow.json --json
arachne ui run --project ID --from my-flow.json --if-revision N --teach --speed 1.25 --json
arachne ui disconnect --project ID --json
```

不加 --teach 时默认快速执行。速度范围 0.1 到 8，只影响教学动作与字幕。刷新、切换工程或关闭页面会断开连接。信任边界是本机用户，连接期间本机程序可向此工程提交操作。脚本不接受任意 JavaScript、选择器、文件路径或屏幕坐标。执行前请检查来源与内容。

## 脚本

```json
{
  "version": 1,
  "steps": [
    {"op":"reveal","target":"texture.diameter","caption":"定位画笔直径"},
    {"op":"set","target":"texture.diameter","value":48},
    {"op":"assert","target":"texture.diameter","path":"value","equals":48},
    {"op":"checkpoint","name":"brush"}
  ]
}
```

脚本文件上限 1 MB、1–1000 步。每步可带 caption 和 timeout（毫秒，工作区切换默认 45000，教学笔触与拖拽默认 75000，其他操作通常默认 15000，最大 120000）。本机通道的单次请求上限 10 分钟。检查点必须使用不重复的名称，允许字母、数字、下划线和连字符。

| 操作 | 行为 |
| --- | --- |
| reveal | 定位、滚动到目标。按需切工作区、打开编辑器，展开 UDIM 或图层搜索。多个可见目标同名会中止，可先最大化目标区域。 |
| click / set | 点击按钮或设置输入值。下拉项使用选项值，数值输入用 JSON 数字。可用 writes 为 0 或 1 来核对操作后的修订增量。它是事后检查，不能防止写入。 |
| stroke | 目标为 image.brush、viewport.brush 或 texture.brush。用实际录制生成 value，整笔 writes 为 1。 |
| drag | value.kind 为 value、keys、layout、objects 或 layer。带时间的路径按毫秒递增，第一列从 0 开始。图层排序用 to、placement 和 duration 描述。 |
| duplicate | 受限的物体模式复制事务，value 只能来自实际录制。核对源与结果指纹、节点身份和写入（writes 为 1）；不会执行任意网格命令。旧 v1 文件不受影响，旧执行器拒绝未知操作。等效快捷键提示不代表原始按键记录。 |
| view | value 可选 fit、selection、front、back、left、right、top、bottom、oblique 或录制的完整相机姿态。需要唯一可用视口，锁定相机时请先解锁。 |
| assert / wait | 按 path 与 equals 严格比较，分别为立即检查和等待条件成立。带 target 时检查控件的 visible、enabled、value、expanded、pressed 等属性。无 target 时可读 workspace、project、revision、viewportReady、camera.projection、layers、layer、slot、selection.0 和 paint 下的字段。对 paint 的 assert 还会回读服务端核对修订与值。 |
| checkpoint | 记录步骤、工程修订、工作区与视角。等待可见材质预览与重绘。隔离测试驱动另存截图。路径追踪收敛不在等待范围。 |
| pause | 按 ms 停留，最长 60000 毫秒。依赖状态时请用 wait。 |

仅调整镜头时可等待 `viewportReady`。切换材质工作区后，使用 `{"op":"wait","path":"viewport.previewReady","equals":true,"timeout":40000}` 等待当前视口停止移动、可见材质及材质槽预览完成。此条件不等待路径追踪采样收敛。

分屏时，单视口命令仍要求先确定唯一视口。检查点会等所有可见视口的材质和本帧绘制完成。例如在软件渲染的机器上可用 `{"op":"checkpoint","name":"分屏","timeout":60000}`。

query 只列当前可见的已登记控件。常用前缀有 workspace.、texture.、material.、image.、scene.、viewport.、timeline.、motion. 和 history.。例如 workspace.material、texture.size、material.opacity.图层ID、scene.object.物体ID、viewport.overlays、timeline.frame。动态面板需要先打开再查询。history.undo 和 history.redo 会自动打开菜单。

脚本按顺序执行，每次重新定位目标并等待工作台的写入队列。返回 trace、checkpoints 和首个失败步骤，断言失败附带 observed。执行失败时 CLI 返回非零。若 canResume 为真，排除原因后可执行 `arachne ui resume --project ID --json`。仅同一会话、同一工程修订及工作区可从失败步骤继续。已发出但结果不确定的操作、中止和断线不会自动重试。用 Esc 或 `arachne ui cancel --project ID --json` 中止。检查点是观察记录，不能恢复工程文件。需要可重复的初始状态时，每次从同一个归档恢复副本。

## 测试、录制和故障现场

在 workbench/console 下使用 Node 24、npm ci、已构建的原生工作台工具及 Playwright Chromium。可通过 ARACHNE_BROWSER 指定浏览器路径。默认使用仓库内 M-01 归档和示例，不连接正在编辑的工程。

```sh
node scripts/build-paint-kernel.mjs
# Linux x64 使用 npm run install:chromium:linux 替换下一行
npx --no-install playwright-core install --only-shell chromium
npm run verify:ui
npm run verify:gestures
npm run ui:run -- --from ../../examples/ui/m01-gestures.json --video --out test-data/gestures
npm run ui:run -- --out test-data/baseline
npm run ui:run -- --baseline test-data/baseline --out test-data/check --limit 0.002
npm run ui:run -- --from ../../examples/ui/m01.json --archive ../../examples/m01/M-01.arcd --video --speed 1.15 --out test-data/lesson
npm run ui:run -- --native --verify --out test-data/native
```

- 默认驱动在 Chromium 中点击、填写、选择真实控件，颜色输入由工作台派发输入事件。--native 用工作台内置派发方式，保留状态检查点，不做截图对比。--verify 另测 M-01 的录制、回放、修订保护、失败恢复与取消。
- --gestures 在隔离的 M-01 副本上使用鼠标和压感笔输入，录制、撤销、回放并从服务端核对笔触、瓦片、图层和关键帧等数据。另存分项 JSON 与画面，验证中断未提交的笔触和窗口尺寸变化。
- --video 采集隔离页面，复用工作台视频编码和 WebM 封装，导出 lesson.webm 并解码抽帧。实际帧率受主机性能影响。
- 对比使用同环境下审核过的 1600 × 960 基准图。任一 RGBA 通道相差超过 12 的像素计入差异，默认超过 0.2% 失败。隐藏保存时间、动态资源统计和悬浮提示，保留保存状态、控件、模型和时间轴。超限时另存粉色差异图。不同系统、字体、渲染器请分别建基准。
- 默认输出 test-data/ui-report。report.json 记录轨迹、状态和对比结果。失败时尽可能保存 failure.png、failure.txt（无障碍树）、failure-project.json 和 script.json。分享前请检查工程内容和路径。Windows CI 在原生构建后的 npm test 中执行 --verify，诊断随 windows-workbench-screenshots 保留 7 天。像素基准需另行指定。

## 维护与扩展

Rust 的 ui 子命令复用现有工程锁和本地服务客户端。ui-channel.mjs 用每个工程独立的 SSE 会话、随机令牌和请求 ID 匹配回执。它不写工程，也不在重连后重发指令。普通工作台不加载录制器和演示层，录制监听只存活于录制期间。

ui-flow.mjs 负责脚本校验、顺序执行、等待和错误回执。ui-controls.mjs 按语义定位控件，沿用原有编辑器、命令、撤销与渲染链。ui-presentation.mjs 只读控件边界来绘制提示，数值补间只在演示层显示，最终值提交一次。ui-video.mjs 复用动画导出的 WebM 封装。浏览器测试驱动只在隔离运行器中注入，以一次性标记绑定当前控件实例。

手势由编辑器登记与提交。Rust 的 ui_gesture 在首步执行前校验脚本里的全部轨迹，并限制教学预览频率。普通画笔按落笔距离分配教学时间，预览时长限制在 0.16 到 5 秒，再按教学速度缩放。快速模式跳过预览，两种模式共用完整的笔触数据和最终提交。

扩展 SET 时先在对应编辑器登记稳定的 data-flow 名称和作用域，用持久 ID 区分对象。增加状态读取或独立类型的操作时，同步更新校验、录制、执行和验收用例。新语义不兼容时升级脚本版本，旧执行器会拒绝未知版本或步骤。

建模物体模式的原生操作目标：`viewport.add.mesh.cube` 等已登记的基本体入口；
`viewport.item.<node-id>.<position|rotation|dimensions>.<x|y|z>` 为单选对象的项目侧栏数值目标。
字段使用工作台 Z-up 坐标，要求实际选中对应对象，旋转字段只接受 XYZ 顺序。
回放会打开对应侧栏并建立原生焦点绑定，不自动猜测对象或编辑模式；创建或字段写入必须确认一次修订增长。
本次实测空工程创建立方体、三个尺寸和 Z 位置的录制及原生回放，其他已登记基本体与旋转字段尚需实际场景复验。
