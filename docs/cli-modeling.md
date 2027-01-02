# 用 CLI 制作部件模型

0.4.0 起可用 `part resize --archive original.arcd --name Washer --radius 0.006 --output adjusted.arcd` 修改带参数圆环的内孔半径并另存。导出 STEP 实体或 IGES 曲面需要[可选 CAD Bridge 插件](../examples/plugins/cad-bridge/README.md)。

先确定要操作哪一份工程。用 `part list --file design.json` 看建模源稿，用 `part list --project ID` 看已登记的工作副本，用 `part list --archive panel.zip` 看交付包。直接返工 ZIP 时，用 `--output` 指定新包。

`arachne project list` 会显示实际查询的数据目录，即使目录为空。源码工作台旁的 CLI 默认读取同目录的 `data`，与当前终端目录无关。桌面版 CLI 仍读取个人数据目录。可用 `--data-dir` 或 `ARACHNE_DATA_DIR` 指定目录，显式参数优先。`--json` 的列表回执包含 `dataDir` 和 `projects`。

自动化脚本可从标准输出读取成功回执，从标准错误读取 `--json` 的失败回执。源稿部件重名返回 `duplicate_part`（退出码 2），拒绝覆盖已有输出返回 `already_exists`（4）。辅助程序无法启动时返回 `worker_start`，已启动但以失败状态退出时返回 `worker_failed`，两者的退出码均为 1。材质条件写入遇到修订冲突时返回 `conflict`（4）。

所有建模命令都可以加 `--json` 获取回执。创建、编辑和保存建模源稿只需要 `arachne`，无需启动工作台。`part list --archive` 也可独立使用，会校验工程包、模型和贴图，读取随包登记的模型部件，不会新建工程。要完整还原绘图和建模历史，请在工作台安装目录运行 `project open`。

```sh
arachne project create --name "巡检机" --file design.json
arachne part add --file design.json --name Shell --shape sphere
arachne part transform --file design.json --name Shell --position 0,1,0 --size 2,0.8,3
arachne part material --file design.json --name Shell --material Ceramic --color '#dce6df' --metallic 0.15 --roughness 0.32
arachne part list --file design.json --json
arachne project save --file design.json --output model.zip
```

在工作台的工程导入入口选择生成的 `.zip` 或 `.arcd`。继续参数化建模时打开原 JSON 源稿，可再次保存到新包。若明确要覆盖已有输出，使用 `--replace`。保存会先回读并核验模型、UV 和贴图，校验失败时保留原文件。导入后在工作台中添加的涂装和建模历史属于该工作台工程，另存源稿时请保留这份工程。

`part add --file design.json --from parts.json` 一次添加一个 JSON 数组中的部件，任一部件无效会拒绝整个批次。每项需包含唯一的 `name` 和 `shape`（`cube`、`sphere`、`cylinder`、`plane`、`cone`、`torus`、`ring`、`knob` 或 `cyclorama`）。可选字段为 `position`、`rotation`、`size`、`material` 和适用的 `bevel`、`radius`。坐标 Y 向上，圆柱沿 Y 轴，平面位于 XZ 面。尺寸是完整长宽高，旋转是依次绕固定 X、Y、Z 轴旋转的角度。相同材质名与参数对应一个共享槽。

```json
[{"name":"Front cap","shape":"cylinder","position":[0,0.7,1.1],"size":[0.4,0.06,0.4],"rotation":[90,0,0],"material":{"name":"Glass","color":"#27475c","metallic":0.6,"roughness":0.12}}]
```

用 `arachne studio schema parts` 离线查询形状和尺寸限制。新版源稿中，`knob` 为滚花旋钮，`ring` 为带内孔的圆柱，二者的 X、Z 直径须一致。`radius` 对圆环表示内孔半径，对无缝背景 `cyclorama` 表示地面与后墙的衔接半径。背景原点位于底面中心。单位为米。

运行 `arachne studio schema example > plan.json` 可生成双材质清单。在工作台运行时用 `arachne studio run --new Product --from plan.json --output product.png --brief` 新建并出图。每个 `slots` 项单独定义槽名、区域和图层，所有槽与场景设置共同撤销。重渲请用 `--render-only`，避免重复追加图层。

### 定位与局部返工

用 `bounds.subject.size` 取主体长宽高（XYZ，米），用 `bounds.scene` 取含背景的范围。主体统计按原名排除 Cyclorama、Sweep、无缝背景和弧形背景，`excluded` 列出实际排除项。自定义灯先按灯组旋转角旋转，再用 `lightOrigin + [x,z,-y] × lightRadius` 换算世界位置。完整回执还列出各物体范围。

**局部返工**　只提交要改的层。下面的清单把 Shell 槽中的 Band 改为 21 条刻度，保留图层 ID、顺序和分组。先预检，再用返回的修订号提交。未指定 `replace` 的层仍会追加。

```json
{"slot":"Shell","layers":[{"replace":{"name":"Band"},"name":"Band","color":"#EAE6DC","width":0.005,"ticks":{"from":[0.1,0.3],"to":[0.9,0.3],"count":21,"length":0.08}}]}
```

同名层请改用 `"replace":{"id":"图层ID"}`。需要给出该层的完整定义。仅支持同类型的独立填充、简单 UV 图形和 UV 文字。锁定层、实例及复杂蒙版受保护。用 `studio schema draw` 查阵列、直线和环形刻度、网格及正弦波。每组图形生成一个蒙版层，保留清单便于以后调参。单行文字显式指定 `align` 时贴合适配框，省略时保持居中。

**旋钮方向**　用 `layout --islands --slot Dial --project ID --brief` 找圆盘。看 `world.normal` 区分正面与背面，`world` 沿用相机的 Y 向上坐标。圆盘的 `mm` 是两轴直径，四角没有可绘制表面。把端面的 `region` 和 `clock` 分别传给图层和 `ticks.clock`，设 `count` 为 1，`start`、`end` 都为 90 即指向三点钟。用 `view --project ID --focus Dial --views front --output dial.png` 单独查看物体。

草稿状态下可继续使用 `studio run`。只改一个填充层时，可用 `arachne material set --project ID --slot Shell --layer-id LAYER_ID --color "#92552f" --draft --if-revision N`。将 N 换成当前修订号。修改可撤销，正式工程保持原样。省略 `--draft` 会直接写入正式工程，此时需要先保存已有草稿。实例层请在材质面板同步修改，或先解除实例关联。

### 组装、剖面与材质检查

例如把桌面和支架分别存成 `top.json` 和 `legs.json`。支架的长轴从局部 Y 转向世界 Z。

```json
[{"name":"Top","shape":"cube","position":[0,0.76,0],"size":[1.2,0.04,0.68]}]
```

```json
[{"name":"Rail","shape":"cylinder","rotation":[90,0,90],"position":[0,0.71,0],"size":[0.04,0.6,0.04]}]
```

源稿用米和角度，Y 轴向上。`rotation: [90,0,90]` 表示依次绕固定世界轴 X、Y、Z 右手旋转。等效的局部轴顺序为 Z、Y、X。此例中，部件原来的局部 +X、+Y、+Z 分别朝向世界 +Y、+Z、+X。圆柱原本沿 +Y，旋转后沿 +Z。

单独保存桌面和支架的部件数组，再逐批加入同一份源稿。做剖面时可以用相同步骤新建另一份源稿，只加入要保留的部件。部件名须唯一，同名材质的颜色、金属度和粗糙度须相同。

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

几何本身用 `arachne part check-geometry --glb room.glb --json` 预检，回答的是编辑命令报错后才会问的问题：哪条边是非流形、哪些面绕序相反、哪些三角是退化或重复、哪些 UV 岛落在同一块纹素上。

```sh
arachne part check-geometry --glb room.glb --json
arachne part check-geometry --glb room.glb --closed --uv-grid 512
```

| 指标 | 含义 |
| --- | --- |
| `nonManifoldEdges` | 被三个及以上三角面引用的边 |
| `openBoundaryEdges` / `boundaryComponents` | 只被一个面引用的边，及其连通块数量（链、环、8 字形都算 1 个连通块） |
| `windingConflictEdges` | 两个面共用但半边走同方向的边，即相反绕序 |
| `degenerateTriangles` | 面积不高于最长边平方 1e-9 倍的三角 |
| `duplicateFaces` | 顶点集合完全相同的三角 |
| `uvOverlapTexels` / `uvOverlapRatio` | 同一材质槽内被两个及以上面覆盖的纹素 |
| `uvCheckedTriangles` / `uvSkippedTriangles` / `uvMissingTriangles` | UV 光栅实际覆盖的三角数、因上限跳过的三角数、根本没有 UV 的三角数，三者之和等于 `summary.triangles` |
| `uvCheckComplete` | 所有带 UV 的三角都已检测时为 true；不表示没有 UV 的图元也被检查过 |

`issues` 里的缺陷会让命令以退出码 6 结束；`warnings` 里的开放边界、UV 重叠和缺 UV 默认不拦截，因为它们也可能是设计本身（平板、贴花共用 UV）。资产三角面超过 400 万时，UV 光栅跳过并给出 `uv_skipped`，拓扑检查照常进行。这个上限限制的是读入光栅的三角形数据量，不是运行时间：单个三角的采样代价取决于它的 UV 包围盒面积，极端展 UV 的资产即使在限额内也会变慢。`--closed` 把开放边界升级为缺陷，用于声明为封闭实体的资产；它只判边的关联次数，不检查顶点邻域（两个四面体共用一个顶点仍会通过），也不做自交检测。UV 重叠按材质身份（材质索引，而非名称）分别光栅采样，不同槽各占自己的 0–1 空间，跨槽不重复计算；光栅用左上规则处理共享边，落在边上的纹素只归一个三角，既不会重复计数也不会被丢弃；`--uv-grid` 默认 512，范围 64–1024，代价按平方增长。

检查先在同一图元内按存储坐标焊接顶点再判断拓扑，因为登记 GLB 会在 UV 接缝和硬边处分裂顶点；`summary.splitVertices` 给出被合并的数量。图元之间本来就是独立索引，接缝不会被跨图元合并。焊接只用于拓扑，UV 仍按原始角表读取，接缝不会被抹平。

### 撤销、重做与保存

对已登记的涂装工程，先用 `arachne --project ID project history` 查看当前修订和可撤销、重做的操作。工作台关闭时也能使用这些命令。

```sh
arachne --project ID project undo
arachne --project ID project redo --steps 1
arachne --project ID project history --json
arachne --project ID project checkpoint --if-revision 31
```

撤销和重做默认一步，`--steps` 可指定 1 到 1000 之间的整数。操作会更新工作副本。用 `checkpoint` 保存到正式工程时，把示例中的 31 换成工作副本的最新修订号。撤销和重做也能加 `--if-revision`，修订不匹配时返回 `conflict`（退出码 4），`--json` 错误回执中的 `details.currentRevision` 给出当前修订号。

### 在已有作品中返工

返工请用完整的 `--archive` 或已打开的 `--project`。用 `--file` 从建模源稿重建时，源稿中没有的相机和灯光无法恢复。

一次返工可直接读取 ZIP，再把部件平移到新包。两条命令使用临时工作副本。

```sh
arachne part list --archive scene.zip --json | tee parts.json
arachne part transform --archive scene.zip --output revised.zip --name Badge --name Label --relative-to Panel --translate=0.01,0,0 --json
```

可从缓存清单反复筛选 `name`、`materials`、`localDimensions` 和 `worldPosition`。部件清单的 `worldMatrix` 按行排列，前三列给出局部坐标轴，最后一列给出世界位置（米）。平移命令在独立数据目录重开待交付的包，比较实存世界位移、相机和灯光、其余 GLB 属性及涂装。回执的 `verification.positions` 列出直接移动和随父物体移动的部件。`unchangedNodes` 和 `unchangedMaterials` 列出核对过的其他部件与材质名称，`cameras` 和 `lights` 记录各设备的变换状态。核对通过才发布新文件。

`part transform` 对 `--project` 和 `--archive` 均检查建模侧栏的变换锁。平移和绕支点旋转会先换算为父级局部变换，再按侧栏的 Z 向上坐标和默认 XYZ 欧拉顺序核对。如果任一物体将改变已锁定的轴值，整个命令取消，请改用其他轴或在侧栏解锁。随父级移动但局部坐标未变的子物体仍保留锁定。

`part material --make-unique` 在工程中复制已有图层、材质节点、各 UDIM 瓦片和 UV 迁移记录。一次指定多个部件时，每个源材质生成一个副本，使用该源材质的选中部件共享副本。副本名取自首个实际使用它的选中部件。如果每个部件都需要不同的材质，请分次执行。副本内图层解除与原层的实例同步，原有实例之间仍同步。只改局部底色时，覆盖它的填充图层仍然有效。若能确认是独立的不透明底层填充覆盖了指定通道，回执的 `derived[].coveringFill` 会给出图层 ID 和通道。使用副本槽名和该 ID 一起定位图层，避免误改原槽。收到工程包时先用 `project open` 打开，并读取当前修订号。

```sh
arachne material set --project ID --slot "Shell · LeftFoot" --layer-id LAYER_ID --color "#92552f" --draft --if-revision N
arachne material preview --project ID --slot "Shell · LeftFoot" --channel color --size 512 --output feet.png
```

同一个 ZIP 也可以直接派生材质，或用另一个部件的原点与局部轴作支点。每条命令写入一个新工程包。材质回执的 `bindings` 逐物体给出新槽与参数，`unchangedUsersOfSourceSlots` 列出继续使用原槽的物体。旋转角以度计，按局部轴的右手方向取正值。

```sh
arachne part material --archive scene.zip --output feet.zip --name LeftFoot --name RightFoot --make-unique --metallic 0.7 --json
arachne part transform --archive scene.zip --output tilted.zip --name Lens --name Rim --pivot Mount --axis x --degrees 15 --json
```

先用 `arachne project open scene.zip --json` 打开独立副本，回执中的 `project` 是后续命令使用的 ID。用 `part list --project ID --json` 查询物体、材质槽、局部尺寸（米）和世界矩阵。

```sh
arachne part transform --project ID --name Badge --name Label --relative-to Panel --translate 0.01,0,0
arachne part material --project ID --name LeftFoot --name RightFoot --make-unique --roughness 0.45
arachne project save --project ID --output revised.zip
```

平移量沿参照物体的局部轴计量，省略参照物体时使用世界轴。父子同时选中时，子物体随父物体移动一次。派生材质时，共享同一源槽的所选物体仍共享一个新槽。上述每次编辑都在工作台历史里占一步。ZIP 是可重开的作品快照；工作副本保存撤销历史。

在已登记的工程中，填充层可以只启用粗糙度通道。例如先铺主漆，再把更光滑的一层限制在凸边。预览使用工作台的实际 UV 合成，默认输出 512 × 512 PNG，可用 `--size 256` 快速检查。可在材质区继续调整图层与蒙版。需要将工作副本保存为正式修订时，把上一步回执中的修订号传给 `checkpoint`。

单张预览用 `--channel` 指定 `color`（默认）、`roughness`、`metallic`、`normal`、`height`、`emission`、`alpha` 或 `ao`。`--channel all` 只合成一次，将同一修订的八张 PNG 写入新目录，文件名为通道名加 `.png`。已有文件和目录不会被覆盖。`--json` 的 `files` 字段列出各通道路径。

批量预览可重复使用 `--slot`，导出顺序与输入相同。`--all-slots` 先导出主材质，再按名称导出已有的副纹理集。每套材质使用一个编号子目录，`previews.json` 记录槽名、通道和相对路径。所有图片来自同一次修订。若中途失败，将清理本次已创建的文件。

离线执行 `material fill` 时，已有 GLB 纹理集中的简单填充层可直接由 Rust 写入工作副本，支持矩形 UV 蒙版和凸边磨损。首次初始化副材质槽、图层组、投影或复杂笔触会自动调用工作台运行时。每次新建都可单独撤销。

离线预览普通 GLB 材质槽时，Rust 会校验模型和贴图。有完整几何缓存就校验后复用。没有缓存时，普通 UV 预览直接计算 4K 图集中对应的采样点。需要三维表面、边缘磨损或采样点未覆盖到小岛时，通过同目录的 `arachne-paint-tools` 准备完整缓存。存在建模编辑记录、历史表面或图像文档时，仍需工作台运行时。

```sh
arachne material fill --project ID --slot Shell --layer 主漆 --color '#364950' --roughness 0.78
arachne material fill --project ID --slot Shell --layer 抛光棱边 --roughness 0.21 --edge-width 2
arachne material preview --project ID --slot Shell --channel roughness --output wear.png
arachne material preview --project ID --slot Shell --channel all --size 256 --output previews
arachne material preview --project ID --slot Shell --slot Glass --output colors
arachne material preview --project ID --all-slots --channel all --output materials
arachne project checkpoint --project ID --if-revision N
arachne material set --project ID --slot Shell --layer 主漆 --color '#92552f'
```

下图是将机壳主漆由蓝灰改为棕色后，重开工程并以 128 采样得到的渲染结果。改漆前后，凸边磨损的粗糙度图逐字节一致。

![棕色机壳与保留原材质的六枚螺钉](images/housing-repaint-render.png)

[改漆前的颜色通道](images/housing-color-before.png) · [改漆后的颜色通道](images/housing-color-after.png) · [重开后的粗糙度通道](images/housing-roughness.png)

新建源稿采用 v2 尺寸语义，`size` 对应旋转前的实际尺寸，平面的厚度为零。v1 源稿继续使用旧比例。查询两种源稿都可以读取 `localDimensions` 查看实际尺寸。

开发版离线打开工程会调用工作台的 Node 运行时，默认从 PATH 查找，也可通过 `ARACHNE_NODE` 指定。打包版使用随应用附带的运行时。独立数据目录使用 `ARACHNE_DATA_DIR`。

在已安装工作台依赖的源码目录中，可从 `workbench/console/native-paint` 复现工程打开、局部坐标变换、共享材质派生与旧尺寸兼容测试。

```sh
cargo build --locked --release -p arachne_paint -p arachne-cli --bin arachne-paint-tools --bin arachne
cargo test --locked --release -p arachne-cli --test registered_parts -- --ignored
```

### 对比命令行耗时

从 `workbench/console/native-paint` 运行以下命令。把 `model.arcd` 换成包含登记模型的工程包。测速会在临时目录打开副本，结束后自动清理。

```sh
cargo build --locked --release -p arachne_paint -p arachne-cli --lib --bins
cargo run --locked --release -p arachne-cli --example project_bench -- \
  --cli target/release/arachne --archive model.arcd --runs 7
```

加上 `--baseline /path/to/old/arachne` 可交替测量两个版本。加上 `--slot Porcelain` 可同时测试指定材质槽的八通道预览。每项预热一次后，统计命令从启动到退出的中位耗时和第 95 百分位耗时，单位为毫秒。部件清单、历史记录、另存的工程包或预览图片不一致时会报错。比对时间不计入耗时。

加上 `--all-slots` 可测量全部材质的首次预览。每轮使用新的工程副本，计时只包含导出 256 × 256 八通道图片的命令。程序会核对槽位顺序、文件清单及每张图片的 SHA-256。结果见 `allSlotsCold`。对比时两个版本都需要支持批量预览。

`images` 是每轮核对通过的图片数量。`maxGeometryBytes` 是各轮预览结束后留在 `model-geometry` 目录的文件总字节数最大值，包含预热轮。这个数值只统计磁盘缓存，不含导出的图片和运行内存。

要测试新建填充层，可加上 `--slot Porcelain --fill`。请选择已有的纹理集，并留出一层空间。每轮都会检查图层回执、其他图层和蒙版，撤销后核对涂装数据。计时只覆盖新建命令。

### 导入 PNG 素材

```sh
arachne asset import --project ID --file label.png --name '机身标识' --json
arachne asset import --project ID --file label.png --placement-json position.json --if-revision N
arachne asset import --project ID --file color.png --slot Shell --slot Shell_2 --placement-json '{"x":0.5,"y":0.5,"scale":1}'
```

PNG 最大 24 MiB，宽高各不超过 8192 像素。只导入素材时，重复导入相同图片会复用现有素材。加上 `--placement-json` 会新建贴花层，位置文件的内容例如 `{"x":0.25,"y":0.5}`。离线只导入素材时，Rust 直接写入工作副本，支持撤销和重做。

位置也可直接传 JSON 对象。默认缩放为 0.25，可用 `scale` 指定 0.01 到 4。居中、无旋转、缩放为 1 的整图 UV 贴花可覆盖共享 UV，受保护区域和三维笔触仍遵循原来的限制。重复指定 `--slot` 可同时向多个槽放置同一张图，一次撤销，材质槽名需逐个列出。多槽导入不接受 `parentId` 或节点目标。

### 添加与修改文字

新文字默认居中。用 `--x` 和 `--y` 指定位置，两者都在 0 到 1 之间。要更新已有文字，把第一次返回的 `layerId` 传给 `--layer-id`。只修改文字内容会保留位置与样式。

```sh
arachne text set --project ID --text 'M-01' --json
arachne text set --project ID --text '设备编号' --x 0.25 --y 0.75 --text-json style.json --json
arachne text set --project ID --layer-id LAYER_ID --text 'M-02' --if-revision N
```

`style.json` 可只填写需要的字段，例如 `{"fontSize":96,"color":"#ee8833"}`。文字字段为 `content`，同时传入 `--text` 时以命令行内容为准。

## 编辑工程中的网格

从工作台打开 GLB 涂装工程后，`arachne mesh` 与网页使用相同的网格操作和修订检查。离线使用时加 `--data-dir` 指向工程数据目录。下例对节点 0、第一个几何图元的第一个三角形所属的整个面挤出 10 mm。请使用当前工程的实际修订。

```json
{"revision":1,"operation":{"type":"extrude","node":0,"primitive":0,"triangles":[0],"mm":10}}
```

```powershell
arachne mesh --project <工程ID> --request edit.json --json
```

| type | 参数 | 输入 |
|---|---|---|
| extrude / inset | triangles、mm | 选区三角形行号从零开始，自动扩展到登记多边形。负挤出沿反法线移动 |
| bevel | edge、mm、segments | 每两个渲染顶点索引指定一条边；可同时选择多条凸边，1–32 段 |
| loop | edge、factor | 闭合四边面环或开放四边面带，沿有向种子边的位置在 0 与 1 之间 |
| mirror | axis、mm、uniqueMaterial | 局部镜像轴、镜像平面有向偏移、是否独立材质 |
| array | axis、mm、count、uniqueMaterial | 局部轴、有向间距、含原件的总数 2–128 |
| difference | cutter | 保留的切割体节点编号，支持由多个材质图元组成的封闭壳体；保留原有表面材质，孔壁使用目标 primitive 的材质 |

CLI 的 X、Y、Z 对应 GLB 局部轴。网页沿用工作台的 Blender Z 向上显示。距离均以毫米输入，已缩放物体也按实际尺寸求值。共享材质的镜像和阵列共用 UV，独立材质槽从源 GLB 材质复制。

请求中加入 `"preview":true` 可读取求值结果而不保存。预览包含 UV 和法线。大型预览可同时指定 `"previewEncoding":"indexed32"`，取得 Base64 编码的小端 Float32 顶点、法线和 UV，以及 Uint32 三角索引和高亮三角序号。用 `{"revision":2,"history":true}` 读取操作栈。修改已有记录时，沿用该项的 operation，修改参数，并在请求顶层加入从零开始的 `index`。对原件上的面或边编辑并同步到镜像和阵列时，在请求顶层加入 `"beforeModifiers":true`。后续步骤的选区无法对应时，操作会报告冲突。ZIP 保存和重开沿用 `arachne project save` 和 `arachne project open`。

## 原生工程路径追踪（实验性）

在同一版本的工作台和 CLI 中，给 `render start` 加上 `--native`，即可使用原生 GPU 渲染静态工程。省略该选项时仍使用原有正式渲染器。

```sh
arachne render start --project <ID> --native --use-project-camera --width 512 --height 384 --samples 32 --output m01.png --json
```

渲染任务使用工作台为本次修订准备的模型和材质贴图。`--use-project-camera` 沿用保存的相机。支持棚灯、面光、点光、日光和聚光灯，以及底色、金属度、粗糙度、发光、法线和环境遮蔽贴图。回执 `render.textureSampling` 里可查看实际后端、贴图数量、缓冲区字节数和耗时。

原生渲染会直接采样棚拍环境光，并将其与材质反射合并。即使只设置一次反弹，地面也能接收到天空光。若正式渲染按贴图预算需要缩小带线性标记的金属度或粗糙度 PNG，原生路径会在采样时匹配画布的数值转换，保留原图分辨率。回执里的 `canvasMaps` 是采用该兼容处理的贴图绑定数。两条路径的纹理过滤、随机采样和实际显存分配仍可能不同，交付前请用正式渲染器核对。

- 适用于不透明静态模型、AgX 或标准显示变换、8 位 sRGB PNG。上限为 8,388,608 像素、256 次采样和 32 次反弹，压缩后的贴图缓冲上限为 128 MiB。
- 需要复杂世界环境、景深、玻璃、透明背景、UDIM、局部渲染、建模步骤、OIDN 或 EXR 时，请去掉 `--native`。原生任务遇到未覆盖的 GLB 内嵌贴图会报错。

## 独立模型预览（开发版）

检查静态模型的构图、法线和底色时，可直接从仓库根目录运行下列命令，无需打开浏览器。输出路径必须是新文件。

```sh
arachne render native-preview --model examples/m01/M-01.arcd --output m01-preview.png --width 512 --height 384 --samples 8 --bounces 2 --json
```

输入可以是 GLB，也可以是含 `registration/model.glb` 的 ARCD。预览使用注册模型的几何、法线、底色、发光及金属度和粗糙度系数，ARCD 可沿用工程相机和灯光，单独的 GLB 使用自动取景和棚灯。独立预览不加载贴图、透明度、工程图层、后续编辑或动画。检查完整作品请继续使用 `render start`。

- 默认 `--traversal auto` 优先尝试设备支持的硬件光线查询，失败后使用 GPU 计算着色器遍历包围盒树。需要可用的原生 GPU。显式指定 `hardware` 时不支持会报错，指定 `bvh` 可对照普通计算路径。
- 查看回执的 `backend` 和 `traversal` 确认实际路径。`totalMs` 包括载入、初始化、渲染和写入 PNG，不含启动 CLI 进程。首次使用可能需要编译着色器。
- 预览最多 8,388,608 像素、256 次采样和 8 次反弹。解压后的模型上限为 512 MiB，展开的三角形缓冲上限为 128 MiB。

### 几何节点计算

启动工作台前设置环境变量 `ARACHNE_GPU_FIELDS=1` 可试用单精度密集噪波计算。采样数在 65,536 至 1,800,000 之间、指令不超过 32 条且噪波节点数乘采样数达到一百万时才尝试。命名属性、条件切换、小任务保留原计算方式。检查节点调试信息中的 `fieldBackend` 可确认原生求值使用了 GPU 还是 CPU。单精度误差可能改变阈值附近的结果，涉及精确选面时保留默认设置。

插件可通过 [AEP 共享属性场计算](extensions.zh-CN.md#共享属性场计算开发版)单独申请受限计算权限。
