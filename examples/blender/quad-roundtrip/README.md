# 四边面往返（Blender 插件示例）

Arachne 交出的网格是三角面。想在 Blender 里继续按四边面调整，需要先并面；调完交回时，又得让三角划分回到原样，否则「更新工程模型」对不上旧表面。这个示例把两段路都做成原生 bmesh 操作，并给出实测边界。

对应反馈：[#37 Blender 茶壶涂装实测与四边面编辑网格往返的建议](https://github.com/AvroraCL/arachne/issues/37)。

## 三个操作符

| 操作符 | 用途 | 是否改网格 |
| --- | --- | --- |
| `mesh.arachne_quad_audit` | 面型分布、非流形边、分裂顶点、UV 越界、材质槽，以及交回 Arachne 后的三角面数 | 否（写入文本块 `Arachne Roundtrip Audit`） |
| `mesh.arachne_quadify` | `bmesh.ops.join_triangles` 把共边、共面且 UV/材质连续的三角对并成四边面，并记录原对角线 | 是 |
| `mesh.arachne_restore` | 按记录的对角线还原原来的两个三角；其余面按所选方式三角化 | 是 |

参数只有布尔、数值和枚举（工作台的 `blender.operator` 扩展点不接受字符串、路径或脚本）：

- `quadify`：`angle` 0–45°、`uv_safe`、`material_safe`、`scope`
- `restore`：`preserve`、`method`（FIXED / BEAUTY / ALTERNATE / SHORT_EDGE / LONG_EDGE）、`scope`

## 实测

Blender 5.2.5 LTS，工厂启动，资产取自仓库示例工程里的 `registration/model.glb`。

| 用例 | 三角 → 四边面 | 还原后三角 | 三角划分回收率 | UV 角数据 | 材质槽 |
| --- | --- | --- | ---: | --- | --- |
| 圆环面（全四边面，先三角化） | 2048 → 1024 | 2048 | 100% | — | — |
| `tide-station-r17` | 24 → 12 | 24 | 100% | 无变化 | 无变化 |
| `mavic-4-pro`（80 个网格） | 88,284 → 38,357 四边面 | 88,284 | 100% | 无变化 | 无变化 |

同一份 Mavic 的体检读数：62,273 个分裂顶点、87,512 条按未焊接顶点计的边界边，按位置焊接后非流形边 0、开放边 0——即模型本身是闭合的，边界边全是法线/UV 分裂造成的。

同一份 Mavic 资产，耗时：并面 0.32 s、体检 0.43 s、还原 0.10 s。

不记录对角线、只用 `FIXED` 三角化的回收率是 **99.916%**（37 个四边面的固定切分与原共享边不同，丢 74 个三角）。这就是 `arachne_diagonal` 这个 int 面属性存在的理由。

保存成 `.blend` 再打开，属性仍在，还原率保持 100%。

## 工作台里的用法

Blender 插件不在插件商店里，先让工作台能扫描到它：把 `arachne_quad_roundtrip.py` 放进工作台数据目录的 `blender-addons/`，或用 `ARACHNE_BLENDER_ADDON_ROOTS` 指向本目录。

```sh
arachne plugin list --available --query arachne_quad_roundtrip
arachne plugin install --blender blender.user.arachne_quad_roundtrip --if-hash <hash>
arachne plugin enable blender.user.arachne_quad_roundtrip --if-hash <hash>
arachne plugin describe blender.user.arachne_quad_roundtrip --operators
```

执行命令是 `blender.user.arachne_quad_roundtrip.run`，项目与修订号的要求见 [docs/blender-native.zh-CN.md](../../../docs/blender-native.zh-CN.md)。一次运行的输入形如：

```json
{
  "operator": "mesh.arachne_quadify",
  "project": "<project id>",
  "if_revision": 7,
  "params": {"angle": 12, "scope": "SCENE"},
  "context": {"scene": "input", "mode": "OBJECT"}
}
```

顺序是 `quadify` → 人工编辑 → `restore`，第二次用第一次的 `result.glb` 所在修订。只读体检把 `operator` 换成 `mesh.arachne_quad_audit`，结果在工作台交付的 `result.blend` 文本块 `Arachne Roundtrip Audit` 里。

## 边界（都测过）

1. **glTF 存不下对角线。** 把 `result.glb` 再导入，属性消失；同一次 Blender 会话和 `.blend` 里都在。工作台往返（导出 GLB → 再导入）里顶点还会因法线/UV 分裂从 106,677 变 106,710。所以「100% 还原」是 Blender 侧的承诺，不是跨格式的承诺。
2. **三角序号整体会变。** 并面后 Arachne 原有的三角形索引不再一一对应；这个示例只能让局部三角对复原，不能替 Arachne 做全局重映射。
3. **四边面进不了 `.arcd`。** Arachne 仍按三角面存储与验收，四边面只是编辑期的便利。
4. **`uv_safe` 对 Arachne 导出的 GLB 没有实际作用**：接缝处顶点已经分裂，两个三角本来就不共点。它只在「共享顶点但 UV 不同」的网格上生效（示例：同一对角线两侧 UV 分属两个岛时，开启后 2 个三角，关闭后并成 1 个四边面）。
5. **GLB 会把非流形边藏起来。** 示例里那条「一条边挂三个面」的缺陷，导出成 GLB 再导入后，分裂顶点让它变成 0 条非流形边；体检同时给出 `weldedNonManifoldEdges`，按位置焊接后才报出 1 条并给出警告。
6. **工作台 JSON 里没有操作符文本。** `scene.run` 只回 `before/after/changed`，只读体检的数字只能进 `.blend`。要让 Agent 直接读到数字，需要宿主把 `report` 透传到回执。

## 复现

```sh
# 直接在本机 Blender 里跑：几何、保存重开、缺陷、空场景
blender -b --factory-startup --python verify.py -- \
  --assets <含 tide-station-r17.glb / mavic-4-pro.glb 的目录> --out out/verify.json

# 走工作台的真实后台路径（worker.py + request.json + response.json）
python3 verify_host.py --blender /path/to/blender \
  --addon arachne_quad_roundtrip.py --glb <任意自包含 GLB> --out out/host.json
```

`verify_host.py` 按仓库根目录推算 worker 路径，克隆位置任意。

## 许可

与仓库一致 GPL-3.0-only。代码只用了 Blender 自带 `bmesh`，不引用第三方插件。
