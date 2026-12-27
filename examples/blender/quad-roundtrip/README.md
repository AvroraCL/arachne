# 四边面往返（Blender 示例）

Arachne 交出的网格是三角面。想在 Blender 里继续按四边面调整，需要先并回去；调完交回时，又得让三角划分回到原样，否则「更新工程模型」对不上旧表面。

这里有两套东西，先后顺序很重要：

| 入口 | 依据 | 什么时候用 |
| --- | --- | --- |
| `quad_from_groups.py` | GLB 里已有的 `primitive.extras.arachneFaceGroups` | 网格是 Arachne 导出的、面组还在 —— **首选**，不是在猜 |
| `arachne_quad_roundtrip.py` | 三角对的几何关系（共边、共面、UV/材质连续） | 面组已经丢了的老资产 —— 降级方案 |

面组记录的是「这两个三角本来是同一个四边面」，几何记录不了这件事：一条规则网格带里，同一堆三角可以有多种合法配对，`join_triangles` 找得到合理的四边面，但找不回美术最初建的那一个。

## 一、面组驱动（首选）

```sh
# 合并：导入 GLB，并四边面，把对角线记录存进 .blend
blender -b --factory-startup --python quad_from_groups.py -- \
  --glb model.glb --out-blend work.blend --report out/merge.json

# 编辑完之后：从 .blend 读记录，切回原来的两个三角，再导出 GLB
blender -b --factory-startup --python quad_from_groups.py -- \
  --restore --blend work.blend --out-glb out/model.glb --report out/restore.json
```

`--restore` 读的是 `.blend`，不是 GLB：记录存在 Blender 的面属性里，glTF 没地方放它。所以流程必然是「GLB 进 → `.blend` 编辑 → GLB 出」，中间那个 `.blend` 不能跳。

一个组只有在证据完整时才并面：

- 组里正好两个三角
- 两个三角共用且只共用一条边，且在两个面里方向相反（绕向一致）
- 四个角点互异，四条外边各出现一次
- 两个三角属于同一个材质槽
- 共享边为流形边，未标为接缝或锐边，两个面的平滑设置一致
- 共享角点的颜色一致，自定义法线方向一致
- 每一层 UV 在共享边两端都一致（四边面每个角每层只有一个 UV）

「每一层」不是笔误：一个网格可以同时带基础色贴图与光照贴图/裁剪表，对应 glTF 的 `TEXCOORD_0`、`TEXCOORD_1`，导入后是多个 UV 层。并面新建的四边面会把四个角写进**所有**层；只写活动层会让第二层塌成一个 `(0,0)` —— 那正是这个示例早先的缺陷（`fixture_double_uv_cli.glb` 现在覆盖它：两层合并与还原后各保持 8 个不同坐标）。

不满足就不动，逐组给出原因。夹具实测（`fixture_clean.glb`）：3 个四边面合并、1 个「组里只有 1 个三角」被跳过；`fixture_split.glb` 里那条被法线/UV 拆开顶点的四边面报「两个三角没有方向相反的公共边（顶点可能已分裂或绕向不一致）」。**不按坐标焊接**：位置重合不等于同一个拓扑点，那是导出时已经定下的分裂。

多网格或重名物体使用 GLB 的网格编号和材质编号对应，不依赖物体名或全局材质槽顺序。脚本只给临时副本加标记，导入后清除。多个物体共用一个网格时只处理一次。请使用内嵌贴图与缓冲区的 GLB。没有面组的图元保留原有三角面，数量记在报告的 `ungrouped`。

合并后四边面带 `arachne_group`（源组号）与 `arachne_diagonal`，还原用的是插件里同一套 `_diagonal_layer` / `_split_recorded`，两个入口不会各写一份。

耗时（100×100 网格，20,000 三角 → 10,000 四边面）：合并 0.26 s，还原 0.017 s。

## 二、几何启发式（无面组的降级路径）

`arachne_quad_roundtrip.py`，三个操作符，全部原生 `bmesh`：

| 操作符 | 用途 | 改网格 |
| --- | --- | --- |
| `mesh.arachne_quad_audit` | 面型分布、非流形边、分裂顶点、UV 越界、材质槽，以及交回后 Arachne 会看到的三角面数 | 否（写文本块 `Arachne Roundtrip Audit`） |
| `mesh.arachne_quadify` | `bmesh.ops.join_triangles`：共边、共面且 UV/锐边/材质连续的三角对并成四边面，并记录原对角线 | 是 |
| `mesh.arachne_restore` | 有记录的四边面用 `bmesh.utils.face_split` 切回原对角线；其余面按选定方式三角化 | 是 |

参数只有布尔、数值、枚举（工作台的 `blender.operator` 扩展点不接受字符串、路径或脚本），所以面组脚本是独立的、要路径的脚本，不进工作台操作符。

编辑模式下：必须先在编辑模式里选中面；没选中就报错退出，不会静默改整个网格。

## 三、三个层次，三种承诺

同一份数据，走的路不同，能承诺的东西不同，别混着说：

| 层次 | 能承诺 | 实测 |
| --- | --- | --- |
| 同一次 Blender 会话 | 三角身份、绕向、逐角 UV、逐面材质完全一致 | 圆环面 2048→1024→2048、`tide-station-r17` 24→12→24、`mavic-4-pro` 88,284→38,357→88,284 全部 `exact: true` |
| 保存 `.blend` 后重开 | 同上，记录随文件保存 | 384 个四边面全部带记录，还原后 `exact: true` |
| 导出 GLB 再导入 | **只有面数** | 记录消失（`recordSurvived: false`），只剩三角面数对得上 |

第三层不是「还原」：glTF 没地方放这个属性，本示例也不假装它还在。工作台每次运行都导出 `result.glb`，所以工作台往返落在第三层。

## 四、实测（Blender 5.2.5 LTS，工厂启动）

比较口径是「有向三角（顶点循环序，起点归一）多重集合」，不是顶点集合：

| 用例 | 三角 → 四边面 | 还原 | 有向三角 | 逐角 UV | 逐面材质 | 顶点数 |
| --- | --- | --- | --- | --- | --- | --- |
| 圆环面 | 2048 → 1024 | 2048 | 一致 | 一致 | 一致 | 一致 |
| `tide-station-r17` | 24 → 12 | 24 | 一致 | 一致 | 一致 | 一致 |
| `mavic-4-pro`（80 个网格） | 88,284 → 38,357 | 88,284 | 一致 | 一致 | 一致 | 一致 |

不记录对角线、只用 `FIXED` 的回收率是 99.916%：38,357 个四边面里有 37 个，`join_triangles` 选的对角线与原共享边不同。这就是需要 `arachne_diagonal` 的原因。

编辑模式下同一套验证也跑通了：384 个四边面合并、还原后逐项一致，且会话仍在编辑模式里。

## 五、边界

1. **glTF 存不下对角线**，也存不下面组与三角的源关系。跨 GLB 只有面数能对上。
2. **三角序号整体会变**：本示例只保证局部三角对复原，不替 Arachne 做全局索引重映射。
3. **四边面进不了 `.arcd`**：Arachne 仍按三角面存储与验收。
4. **`uv_safe` 对 Arachne 导出的 GLB 基本无效**：接缝处顶点已分裂，两个三角本就不共点；它只在「共享顶点、UV 分属两岛」的网格上生效。
5. **按位置焊接只是诊断**：`weldedNonManifoldEdges` 只说明「坐标重合处是否存在三面共边」，不能反推这些顶点原本属于同一拓扑点，也不能据此断言模型是闭合实体。
6. **工作台 JSON 没有操作符文本**：`scene.run` 只回 `before/after/changed`，只读体检的数字只能进 `.blend`。
7. **改拓扑后记录失效**：记录的是「这个四边面的第 0–2 个顶点是原对角线」，顶点循环顺序一变（并邻面、翻转法线、加环切）就不再指原来那条边，切出来是一对三角，但不保证是原来那两个。存记录后只做形状调整是安全的。
8. 在 Blender 5.2.3 LTS 实测 Rust 工具导出的立方体、UV 球体和圆环体，分别还原了 6、1056、768 个四边面。重新打开 `.blend` 再切回三角面，绕向、UV、材质槽和平滑设置与导入时一致，自定义法线各分量误差小于 0.001。M-01 的 80 个网格没有原始面组，88,736 个三角面保持不变。

## 六、复现

从 `groups/` 目录运行。验证阿拉克涅真实导出时，将 `--tools` 指向本机编译的 `arachne-paint-tools`，Windows 使用对应的 `.exe`。可选的 `--without-groups` 接收一份不含面组的 GLB。

```sh
blender -b --factory-startup --disable-autoexec --python-exit-code 2 --python verify_native.py -- \
  --tools ../../../../workbench/console/arachne-paint-tools

# 面组：夹具生成 + 九用例（干净 / 分裂顶点 / 三个层次 / 原生四边面 / 双 UV 层 /
# 双 UV 层冲突拒绝 / 双 UV 层命令行往返 / 双网格 / 4×400 四边面）
python3 make_fixture.py                       # 只生成 GLB，不需要 Blender
blender -b --factory-startup --python verify_groups.py -- --out out/groups.json

# 面组耗时
blender -b --factory-startup --python bench_groups.py -- --size 100 --out out/bench.json

# 插件本体：几何、编辑模式、保存重开、缺陷、真实 GLB
blender -b --factory-startup --python verify.py -- \
  --assets <含 tide-station-r17.glb / mavic-4-pro.glb 的目录> --out out/verify.json

# 走工作台的真实后台路径
python3 verify_host.py --blender /path/to/blender \
  --addon arachne_quad_roundtrip.py --glb <任意自包含 GLB> --out out/host.json
```

资产从仓库示例工程里取：`unzip -j examples/tide-station-r17.zip registration/model.glb`。

## 七、许可

与仓库一致 GPL-3.0-only。只用 Blender 自带 `bmesh` 与标准库，不引用第三方插件。
