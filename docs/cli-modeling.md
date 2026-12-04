# 用 CLI 制作部件模型

在含有 `arachne` 和 `arachne-paint-tools` 的工作台工具目录运行。所有建模命令都可以加 `--json` 获取回执。建模源稿是普通文件，可在没有运行工作台时编辑。

```sh
arachne project create --name "巡检机" --file design.json
arachne part add --file design.json --name Shell --shape sphere
arachne part transform --file design.json --name Shell --position 0,1,0 --size 2,0.8,3
arachne part material --file design.json --name Shell --material Ceramic --color '#dce6df' --metallic 0.15 --roughness 0.32
arachne part list --file design.json --json
arachne project save --file design.json --output model.zip
```

在工作台的工程导入入口选择生成的 ZIP。继续参数化建模时打开原 JSON 源稿，可再次保存到新包。若明确要覆盖已有输出，使用 `--replace`。导入后在工作台中添加的涂装和建模历史属于该工作台工程；另存源稿时请保留这份工程。

`part add --file design.json --from parts.json` 一次添加一个 JSON 数组中的部件，任一部件无效会拒绝整个批次。每项需包含唯一的 `name` 和 `shape`（`cube`、`sphere`、`cylinder` 或 `plane`）。可选字段为 `position`、`rotation`、`size` 和 `material`。坐标 Y 向上，圆柱沿 Y 轴，平面位于 XZ 面。尺寸是完整长宽高，旋转是依次绕固定 X、Y、Z 轴旋转的角度。相同材质名与参数对应一个共享槽。

```json
[{"name":"Front cap","shape":"cylinder","position":[0,0.7,1.1],"size":[0.4,0.06,0.4],"rotation":[90,0,0],"material":{"name":"Glass","color":"#27475c","metallic":0.6,"roughness":0.12}}]
```

### 在已有作品中返工

一次返工可直接读取 ZIP，再把部件平移到新包。两条命令使用临时工作副本。

```sh
arachne part list --archive scene.zip --json | tee parts.json
arachne part transform --archive scene.zip --output revised.zip --name Badge --name Label --relative-to Panel --translate=0.01,0,0 --json
```

可从缓存清单反复筛选 `name`、`materials`、`localDimensions` 和 `worldPosition`。部件清单的 `worldMatrix` 按行排列，前三列给出局部坐标轴，最后一列给出世界位置（米）。平移命令在独立数据目录重开待交付的包，比较实存世界位移、相机和灯光、其余 GLB 属性及涂装。回执的 `verification.positions` 列出直接移动和随父物体移动的部件。`unchangedNodes` 和 `unchangedMaterials` 列出核对过的其他部件与材质名称，`cameras` 和 `lights` 记录各设备的变换状态。核对通过才发布新文件。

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

在已登记的工程中，填充层可以只启用粗糙度通道。例如先铺主漆，再把更光滑的一层限制在凸边。预览使用工作台的实际 UV 合成，输出 512 × 512 PNG。可在材质区继续调整图层与蒙版。需要将工作副本保存为正式修订时，把上一步回执中的修订号传给 `checkpoint`。

```sh
arachne material fill --project ID --slot Shell --layer 主漆 --color '#364950' --roughness 0.78
arachne material fill --project ID --slot Shell --layer 抛光棱边 --roughness 0.21 --edge-width 2
arachne material preview --project ID --slot Shell --channel roughness --output wear.png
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
