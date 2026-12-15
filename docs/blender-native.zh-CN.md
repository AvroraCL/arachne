# 在工作台运行 Blender 插件

工作台在独立进程里调用真实的 Blender Python API，注册所选插件，通过插件的操作符处理一份模型副本。Windows x64 用户无需预装 Blender。可以先用内置几何体试跑，再处理指定修订的工作台模型。执行后生成独立作品文件，确认写回时才更新工程历史。

## 配置与授权

Windows x64 桌面包只带离线模块目录。启动、查询、普通工作台插件和 Camo Translator 的 FBX 导入均无需 Blender。调用 `plugin list --available` 会返回候选项和 `requires_download`。查询不到后台操作符的模块不应触发下载。

首次安装需要下载的模块时，Agent 先向用户说明体积、来源和用途。获准后在安装命令中加 `--approve-download`。宿主核对[GitHub 固定清单](https://github.com/MinatoJT/arachne/blob/69804c423d28eac9ed72b4e6052ac04177f13e7d/workbench/console/plugins/blender/runtime-win32-x64.json)与本地锁，再从[Blender 官方站](https://download.blender.org/release/Blender5.2/)下载 5.2.6 LTS Windows x64 ZIP。归档为 405,737,032 字节，校验 SHA-256 后解压到工作台数据目录，展开约 955 MB。后续插件共用这一份运行组件。独立发布的模块还会列出 extension_download，按需从 [Blender Extensions](https://extensions.blender.org/) 获取固定版本，逐个校验归档与模块摘要。升级时，已变化的模块需要重新核对、登记和启用。

```powershell
$p = (arachne plugin list --available --query LoopTools | ConvertFrom-Json).available[0]
arachne plugin install --blender $p.id --if-hash $p.hash --approve-download
arachne plugin enable $p.id --if-hash $p.hash
arachne plugin describe $p.id --operators
arachne plugin describe $p.id --operator mesh.looptools_circle
```

桌面进程不会从系统 PATH 查找 Blender。源码开发时可显式选择已安装的可信程序进行测试，示例如下。自动下载目前仅覆盖 Windows x64，其他平台可使用开发配置。

```powershell
$env:ARACHNE_BLENDER = (Get-Command blender.exe -CommandType Application).Source
npm start
```

自带模块由工作台在组件的 `scripts/addons` 或 `scripts/addons_core` 中查找。要试第三方模块，将可信入口放在工作台数据目录的 `blender-addons` 下，例如 `blender-addons/my_tool.py` 或 `blender-addons/my_tool/__init__.py`。执行 `arachne plugin list --available --query my_tool`，核对 `blender.user.my_tool` 的摘要，再按上面的命令安装、启用。首次下载前同样支持静态发现。不要用「安装 ZIP」直接导入未经转换的 Blender ZIP。

也可在启动前设置 `ARACHNE_BLENDER_ADDON_ROOTS`，指定直接包含插件的可信绝对目录，多个目录在 Windows 下用分号分隔，在 macOS 和 Linux 下用冒号分隔。操作符查询与执行会运行插件的 Python 代码，请先独立核对来源。

1. 扫描本机插件。工作台只静态读取 `bl_info` 或 `blender_manifest.toml` 的部分字段和文件内容，扫描不会启动 Blender。传统入口可以是 `sample.py` 或 `sample/__init__.py`。缺少版本时显示 `0.0.0`。扩展清单可被识别不代表当前 Blender 版本能注册该扩展。单个模块最多扫描 6144 个目录及文件，内容合计不超过 256 MiB。
2. 核对插件 ID、来源和 SHA-256，再把需要的插件加入工作台。可在启用前只读查看入口源码。用户扩展以 `blender.user.` 开头。源码接口只返回已核验摘要的入口文本，按 UTF-8 字节分页，不能指定其他文件。入口之外的依赖和资源也需要在本机审阅。
3. 明确启用可信插件，再查看操作符。此时 Blender 会真正导入并注册插件，查询操作符也会运行该插件的 Python 代码。文件内容变更后需要重新核对摘要。
4. 在插件面板选择操作和输入。初次试用时选择「示例场景」。用于工程时选「当前工程的副本」。通过命令调用时选择 `supported` 为真的项，根据 `params.properties` 填写参数。运行时 Blender 会再次检查操作符归属、参数和当前场景，并调用操作符自身的 `poll()`。
5. 预览或下载产物，通过命令还可检查 `before`、`after`、`changed` 和 `report`。只有在需要替换当前网格和 UV 时，才选择「应用到工程」并再次确认。

**信任边界**　原生插件拥有 Blender 进程的本机权限。隔离工作目录、工厂偏好和禁用工程自动脚本有助于减少副作用，无法限制恶意 Python 代码的文件、网络或进程访问。只启用来源、内容和依赖均可信的插件。适配器不下载、解压或安装第三方插件 ZIP，也不会自动把用户插件目录加入 Python 导入路径。

插件管理器可接受工作台的原生插件引用 ZIP。其根目录只有 `blender.json`，包含格式标记、本机附带插件的 ID 和 SHA-256。引用包用于登记已有模块，不携带 Python 代码，也不能指定可执行文件或其他路径。

## 参数示例

LoopTools 的 `blender.mesh_looptools.run` 可以在内置不规则多边形上校圆。半径按 Blender 场景单位计算。

```json
{
  "operator": "mesh.looptools_circle",
  "params": {"custom_radius": true, "radius": 2},
  "context": {"scene": "ring", "mode": "EDIT_MESH"}
}
```

Magic UV 的 `blender.magic_uv.run` 可以在工程 GLB 副本上做盒式 UV 映射。使用时把示例工程 ID 和修订号替换为当前值。

```json
{
  "operator": "uv.muv_uvw_box_map",
  "project": "example",
  "if_revision": 7,
  "params": {"size": 1.5, "assign_uvmap": true}
}
```

下表列出可选的 `context` 字段。省略时使用操作符返回的建议值。

| 字段 | 取值与作用 |
| --- | --- |
| `scene` | `empty` 空场景、`cube` 立方体、`ring` 八顶点不规则面片、`pair` 两个相交的立方体、`armature` 单骨骼、`curves` 两条贝塞尔曲线、`camera` 相机和立方体。指定工程时省略该字段或填写 `input`。Rigify 的 `pose.rigify_generate` 专用 `metarig` 基础人体元骨架。 |
| `mode` | `OBJECT` 物体模式、`EDIT_MESH` 网格编辑、`EDIT_CURVE` 曲线编辑或 `POSE` 姿态模式。 |
| `activeIndex` | 活动物体编号，从 0 开始。网格排在其他类型之前，同组按 Blender 中的物体名排序。姿态模式和 BVH 导出在省略编号时优先选骨架。 |
| `selection` | `active` 仅选活动物体，`all` 选择全部物体。布尔差集默认选择两个立方体。 |
| `vertices` | 网格编辑模式中活动网格的顶点编号列表，最多 8192 项。默认全选。编号以导入 Blender 后的网格为准，GLB 的法线或 UV 接缝可能影响顶点拆分。 |

参数只支持布尔值、有限数值、定长数值或布尔向量，以及插件静态声明的枚举。部分数量参数另设上限，例如 AnimAll 的逐顶点关键帧最多处理 4096 个网格顶点。自由字符串、文件路径、脚本、表达式、指针、集合和外部命令不作为调用参数开放。需要交互事件、文件对话框、外部程序或未安装依赖的工具，可能只能查询。

## 如何判断结果

| 状态 | 含义 |
| --- | --- |
| `ready` | 插件注册成功，有可尝试的后台操作。具体操作仍可能因输入网格、模式或选区不合适而失败。 |
| `ui-only` | 没有可直接执行的入口，或操作依赖鼠标、界面或不稳定的交互上下文。 |
| `restricted` | 允许查询操作符，当前执行范围未开放这些操作。 |
| `missing-dependency` | 导入失败。查看消息中的模块名，在本机确认依赖和版本。 |
| `registration-failed` | 当前 Blender 无法注册插件。查看版本、入口和错误消息。 |

每次注册或运行使用独立后台进程，参数包括 `--factory-startup` 和 `--disable-autoexec`。工作台只将选中且摘要一致的用户插件复制到本次临时导入目录，忽略 Python 字节码缓存，拒绝插件内的链接和重名候选。默认超时 120 秒。取消或超时会终止该次 Blender 进程并清理临时目录。

输入限自包含的二进制 glTF 2.0 网格，单文件上限 256 MiB，只接受内嵌二进制块，拒绝 URI。宿主分配模型和输出路径。成功时提供 `result.blend`，有网格面时再导出 `result.glb`，单个产物上限 256 MiB。骨架、曲线、材质节点布局和插件自定义数据应通过 BLEND 检查。GLB 适合网格交换，不能保证保留 Blender 的编辑信息。Rigify 生成的工程可能包含该插件生成的控制界面脚本。打开任何 BLEND 前仍需确认来源可信。

`changed` 比较操作前后的物体、网格、UV、骨架、节点等统计和摘要。它能识别顶点数量相同的形状变化，也会受对象名称、顺序和变换影响，不能覆盖所有 Blender 数据。只读检查的 `changed` 可以为假，例如 3D Print Toolbox 的体积结果在 `report` 中。

## 官方导出插件

下列操作只接受空的 `params` 和物体模式。调用方不能改动路径、文件名、批量选项或材质引用策略。除了常规 BLEND 和可用时的 GLB，工作台还会核对原生格式的文件头和单文件输出。导出成功时场景可以不变。

| 插件 ID | 操作符 | 文件 | 导出内容 |
| --- | --- | --- | --- |
| `blender.io_mesh_stl` | `export_mesh.stl` | `result.stl` | 二进制三角面 |
| `blender.io_mesh_ply` | `export_mesh.ply` | `result.ply` | 二进制多边形网格 |
| `blender.io_scene_obj` | `export_scene.obj` | `result.obj` | 几何和可用的 UV，不写 MTL |
| `blender.io_scene_fbx` | `export_scene.fbx` | `result.fbx` | 静态网格，不打包纹理或烘焙动画 |
| `blender.io_export_dxf` | `export.dxf` | `result.dxf` | 3DFACE 图元 |
| `blender.io_scene_gltf2` | `export_scene.gltf` | `result.glb` | 自包含 GLB，不重复导出 |
| `blender.io_anim_bvh` | `export_anim.bvh` | `result.bvh` | 活动骨架的运动数据 |
| `blender.io_anim_nuke_chan` | `export.export_chan` | `result.chan` | 活动物体的变换 |
| `blender.io_shape_mdd` | `export_shape.mdd` | `result.mdd` | 活动网格的逐帧点缓存 |
| `blender.io_export_pc2` | `export_shape.pc2` | `result.pc2` | 活动网格的逐帧点缓存 |

前五项处理所选网格经修改器求值后的独立副本。副本采用固定名称并移除材质链接，避免通过外部资源或对象名称生成其他文件。后三种动画数据与 BVH 均固定为第 1 至 24 帧，点缓存最多支持 20 万个顶点。CHAN、MDD、PC2 的测试使用带平移动画的三角形，检查首尾帧坐标确实变化。

## Windows x64 上的 Blender 5.2.6 LTS

固定目录包含 57 个模块，其中 41 个由官方扩展站单独发布。用独立运行组件复核后，50 个模块共有 331 个候选操作，4 个只能查询，1 个缺少依赖，2 个未执行注册。这个数量只表示发现和注册结果。能否执行还取决于所选操作与场景上下文。

独立集成检查通过 21 项，覆盖真实操作符及十种导出目标。另用 CLI 验证了六个模块和模型写回。包括 Extra Mesh Objects 建模、LoopTools 校圆、Magic UV 处理、Node Wrangler 排布节点和 Bool Tool 布尔运算。5.x 内置的 OBJ、STL、PLY 导出沿用桥接的命令名，实际由当前版本的导出接口处理。

Node Pie 1.2.57 要求 Blender 至少为 4.2。该扩展在后台模式将注册入口设为空操作，菜单还依赖节点编辑器和快捷键。工作台的安装窗口会识别这类 ZIP 并解释限制，升级后台组件无法提供 Blender 编辑器界面。

## 历史记录（Windows 本机 Blender 3.2.1 能力概览）

静态发现 101 个附带模块。核对名单后，93 个完成后台启用或注册流程，89 个可列出自有操作符。另有 8 个因初始化可能涉及账号、外部程序、文件或设备而跳过。共枚举 848 个操作符，其中 334 项通过后台准入筛选，分布在 58 个模块中。其余已检查模块中，24 个只开放查询，11 个只提供交互功能、没有后台操作符或在后台不稳定。

**58 个不同的附带插件各实际完成了至少一项操作。** 其中 47 个产生场景变化，1 个返回体积报告，10 个按固定格式导出文件。统计来自以下两组样本和官方导出测试，重复出现的 FBX 只计一次。这个结果不能外推到 334 个候选操作符或任意第三方插件。

以下为旧版测试记录，覆盖 26 项自动化检查及两组样本。旧版 Windows x64 组件与本机初始 3.2.1 中的 101 个模块摘要一致。Cycles 只验证了材质节点操作，未验证 GPU 渲染。

下表前四个数字列按模块计数，最后一列按操作符计数。分类取自本机插件元数据。表中前七类建模、UV、节点及骨架模块合计 38 个，其中 29 个具备后台候选操作。结果仅适用于这套安装与测试条件。

| Blender 分类 | 发现 | 启用流程完成 | 有自有操作符 | 有后台候选 | 候选操作符 / 全部 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Add Mesh | 6 | 6 | 6 | 6 | 57 / 66 |
| Mesh | 10 | 10 | 10 | 7 | 65 / 121 |
| Add Curve | 7 | 7 | 7 | 7 | 65 / 88 |
| Object | 10 | 10 | 9 | 5 | 20 / 44 |
| UV | 1 | 1 | 1 | 1 | 44 / 50 |
| Node | 3 | 3 | 3 | 2 | 12 / 38 |
| Rigging | 1 | 1 | 1 | 1 | 9 / 36 |
| Animation | 6 | 6 | 6 | 5 | 9 / 32 |
| Camera | 1 | 1 | 1 | 1 | 4 / 4 |
| Lighting | 3 | 3 | 3 | 2 | 2 / 4 |
| Material | 2 | 1 | 1 | 1 | 14 / 14 |
| Import-Export | 21 | 20 | 20 | 10 | 10 / 46 |
| 3D View | 6 | 5 | 5 | 3 | 7 / 94 |
| Interface | 7 | 7 | 7 | 6 | 15 / 183 |
| Development | 4 | 4 | 3 | 0 | 0 / 7 |
| Paint | 1 | 1 | 1 | 0 | 0 / 8 |
| Render | 5 | 4 | 3 | 1 | 1 / 9 |
| Sequencer | 1 | 0 | 0 | 0 | 未检查 |
| System | 5 | 2 | 1 | 0 | 0 / 2 |
| Video Tools | 1 | 1 | 1 | 0 | 0 / 2 |
| 合计 | 101 | 93 | 89 | 58 | 334 / 848 |

### 交互与权限限制

- F2、Snap Utilities Line、Carver 和 Scatter Objects 需要交互事件。Grease Pencil Tools 在后台跳过注册。Auto Mirror 和 Skinify Rig 的交互式视图操作曾使本机后台进程异常退出，适配器已关闭它们的后台执行。
- 节点预设、链接库、SVG、DXF、图像、画笔和调色板等外部导入需要在 Blender 中由用户明确选择来源。导出 Python 脚本、访问系统剪贴板、执行表达式和自由选择文件路径均未开放。
- 普查跳过 Blender ID 账户认证、3D-Coat 外部应用联动、Material Library 的文件初始化、Power Sequencer 的 FFmpeg 探测、POV-Ray 外部渲染器、Demo Mode 自动切换工程、UI 翻译配置和 VR 运行时。跳过表示没有实测，不能据此断定这些插件无法运行。

### 24 个代表样本

以下 24 个插件都完成了注册和操作符查询。其中 22 个完成实际执行，含 20 个场景变化、1 个只读测量与 1 个 FBX 导出。F2 和 Auto Mirror 保留查询能力。

| 插件 | 本次操作 | 结果 |
| --- | --- | --- |
| LoopTools | `mesh.looptools_circle` | 八顶点仍为八顶点，从导出 GLB 验证半径为 2 |
| Extra Objects | `mesh.primitive_star_add` | 七角星，30 顶点、42 面 |
| Magic UV | `uv.muv_uvw_box_map` | 立方体 UV 改变。另在工作台生成的 GLB 上验证输入文件摘要不变 |
| Bool Tool | `object.booltool_auto_difference` | 两个相交立方体变为一个 14 顶点、9 面的物体 |
| Rigify | `object.armature_human_metarig_add` | 生成人体元骨架，159 根骨骼。另测 `pose.rigify_generate`，基础人体从 29 根骨骼变为两套骨架合计 251 根 |
| Node Wrangler | `node.nw_align_nodes` | 两个材质节点的布局改变 |
| Node Arrange | `node.na_align_nodes` | 材质节点布局改变 |
| TinyCAD | `tinycad.circlecenter` | 选择 0、2、4 号顶点，生成圆线，顶点数由 8 增至 21 |
| Edit Mesh Tools | `mesh.vertex_chamfer` | 立方体倒角，24 顶点、14 面 |
| Inset Straight Skeleton | `mesh.insetstraightskeleton` | 内插八顶点面片，得到 16 顶点、12 面 |
| 3D Print Toolbox | `mesh.print3d_info_volume` | 立方体体积为 8.0 m³，网格未变 |
| BoltFactory | `mesh.bolt_add` | 生成 2503 顶点、2520 面的螺栓 |
| Geodesic Domes | `mesh.generate_geodesic_dome` | 生成 4 顶点、4 面物体 |
| A.N.T. Landscape | `mesh.landscape_add` | 32 × 32 采样生成 1024 顶点、961 面 |
| Archimesh | `mesh.archimesh_stairs` | 楼梯模型，47 顶点、36 面 |
| Extra Curve Objects | `curve.spirals` | 生成一条曲线 |
| Sapling Tree Gen | `curve.tree_add` | 生成树形曲线 |
| Add Camera Rigs | `object.build_camera_rig` | 6 个物体、5 根骨骼 |
| Tissue | `object.dual_mesh` | 网格摘要变化 |
| Cell Fracture | `object.add_fracture_cell_objects` | 场景从 1 个物体变为 9 个物体 |
| Discombobulator | `discombobulate.ops` | 场景从 1 个物体变为 2 个物体，局部细节随机 |
| F2 | `mesh.f2` | 需要交互事件，只提供查询 |
| Auto Mirror | `object.automirror` | 依赖三维游标，实测后台进程不稳定，已禁用执行 |
| FBX | `export_scene.fbx` | 生成固定名称的二进制 FBX 网格，导入仍不开放 |

### 另外 28 个模块

其中 27 个完成了实际执行并产生场景变化。Skinify Rig 在背景进程中不稳定，已停止提供后台执行。

| 插件 | 本次操作 | 结果 |
| --- | --- | --- |
| IvyGen | `curve.ivy_gen` | 新增藤蔓曲线和叶片网格 |
| Corrective Shape Keys | `object.add_corrective_pose_shape_fast` | 两个同拓扑网格生成 2 个形态键，含基础形态 |
| Simplify Curves | `curve.simplify` | 保留原曲线并生成简化副本 |
| Curve Tools | `curvetools.operatorloftcurves` | 两条曲线放样生成 24 顶点、11 面网格 |
| Dynamic Sky | `sky.dyn` | 世界节点总数从 2 增至 46 |
| Tri-lighting | `object.trilighting` | 新建 3 盏灯 |
| Material Utilities | `view3d.materialutilities_assign_material_object` | 新增 1 个材质槽和 2 个节点 |
| Bsurfaces | `mesh.surfsk_add_modifiers` | 为活动网格增加 4 个修改器 |
| Skinify Rig | `object.skinify_rig` | 交互视图上下文不稳定，关闭后台执行 |
| Real Snow | `snow.create` | 增加雪层网格、材质和修改器，细节随机 |
| Align Tools | `object.align_location_all` | 两个物体的位置对齐 |
| Modifier Tools | `object.apply_all_modifiers` | 将预设倒角应用于立方体，顶点数从 8 增至 24 |
| Amaranth | `mesh.make_symmetric` | 八顶点面片的坐标改变 |
| AnimAll | `anim.insert_keyframe_animall` | 为立方体的顶点坐标写入 24 个关键帧点 |
| Bone Selection Sets | `pose.selection_set_add_and_assign` | 新增 1 个骨骼选择集 |
| BTracer | `object.btconvertcurve` | 网格转换为曲线 |
| Turnaround Camera | `object.rotate_around` | 增加相机旋转目标及 6 个关键帧点 |
| Assign Shape Keys | `object.assign_shape_keys` | 两条曲线变为带 2 个形态键的一条曲线 |
| Cycles | `cycles.use_shading_nodes` | 新建材质的着色节点从 0 增至 2，未启动渲染 |
| MeasureIt | `measureit.addsegment` | 选中 0、1 号顶点后添加 1 条尺寸标注 |
| Collection Manager | `view3d.add_collection` | 集合数从 1 增至 2 |
| Object Color Rules | `object.color_rules_add` | 新增 1 条颜色规则，表达式执行未开放 |
| Pose Library | `poselib.create_pose_asset` | 在当前 BLEND 内生成 1 个姿态资产 |
| Precision Drawing Tools | `pdt.wave_generator` | 增加波形线段，顶点数从 8 增至 27 |
| Copy Attributes | `object.copy_obj_vis_loc` | 将活动物体的位置复制给另一个选中物体 |
| 3D Viewport Pie Menus | `object.pivotobottom` | 将原点移至模型底部 |
| Dynamic Context Menu | `view3d.display_wire_all` | 立方体启用线框显示 |
| Stored Views | `cameraselector.add_camera_marker` | 新增 1 个绑定相机的时间标记 |

部分操作在桌面版由界面初始化。适配器为节点插件建立临时材质编辑器，为测量与三点布光提供三维视图上下文，为 A.N.T. Landscape、IvyGen 和 Discombobulator 提供原插件在交互时设置的初值。动态天空生成后会在副本中选用该世界，新增材质使用固定名称 `Arachne`。积雪覆盖率固定为 35%。相机环绕和三点布光在输入缺少相机时补建临时场景相机。修改器工具的立方体样例自带倒角，测试姿态资产和 BVH 时预置骨骼关键帧。

## 复测

先在仓库根目录运行静态测试，无需安装 Blender。

```powershell
node --test workbench/console/tests/blender-native.test.mjs
```

确认配置的 Blender 安装及上述附带插件可信后，可显式运行以下集成测试和样本调查。测试使用临时目录，用户扩展用例只加载测试创建的最小插件。保留测试数据时，终端输出的临时目录中含导出文件、普查明细 `inventory.json` 或样本记录 `survey.json`。普查只对明确列名的附带模块调用注册与操作符查询。两组样本使用 `--check` 检查 Blender 3.2.1 的预期结果，换版本进行探索时可省略该选项。

```powershell
$env:ARACHNE_BLENDER_TEST_BIN = (Get-Command blender.exe -CommandType Application).Source
$env:ARACHNE_KEEP_TEST_DATA = '1'
node --test --test-concurrency=1 workbench/console/tests/blender-native.integration.mjs workbench/console/tests/blender-native-export.integration.mjs
node workbench/console/tests/blender-native-inventory.mjs
node workbench/console/tests/blender-native-survey.mjs --check
node workbench/console/tests/blender-native-survey.mjs --extended --check
```
