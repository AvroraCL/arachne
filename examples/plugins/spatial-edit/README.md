# 空间编辑 · Spatial Edit 0.1.0

[English](#english) · [AEP 1](../../../docs/extensions.zh-CN.md)

在独立面板中点击静态 GLB 的表面，用一个定向框选取可移动顶点。只限制本面板本次提交的几何范围。关闭面板后不保留选区，也不会锁住主视口或其他工具。

## 安装与使用

1. 在「设置 → 插件与工具 → 安装 AEP」选择本地 `.arcplugin`，核对来源及四项权限后确认安装。打开带 UV0 的原生静态 GLB 工程，在视口侧栏打开「空间编辑 · Spatial Edit」。右上角切换中英文。
2. 首次自动读取列表中的第一个物体、图元 0。切换物体或输入从 0 开始的图元编号后点「读取」。AEP 1 的物体列表没有图元总数。只显示当前图元，按双面实体显示，不考虑其他物体遮挡、材质透明度或贴图。
3. 左拖环绕，右拖或 Shift + 左拖平移，滚轮缩放，「适配」复位相机。单击最近的可见三角面放框，重新点选会重置参数。青色线框表示边界，橙色点表示可移动顶点，白点是锚点。小坐标轴表示世界方向。
4. 「范围框」设置三轴全长、偏移和旋转。尺寸和偏移以世界毫米计。表面 Z 轴按三角面绕序取世界法线，X、Y 为切线方向。偏移沿初始表面轴，框绕自身中心按初始轴依次旋转 X、Y、Z。隐藏线框仍会限域。「重置框」保留锚点并恢复默认尺寸、姿态和变换。
5. 「变换」选择世界轴或物体局部轴。在框中心依次应用三轴倍率、XYZ 旋转（度）和平移（毫米）。局部毫米随物体缩放。法线位移始终沿锚点原始世界法线，以世界毫米计。所有计算从读取时的快照开始。「归零」保留范围框。
6. 先检查面板预览，再点「宿主预览」。核对受影响面数后点「应用」，在宿主确认框中再次确认。成功后一次原生撤销即可恢复，也支持重做。需要另行保存工程。「取消」丢弃面板草稿。参数或目标变动会使预览失效，修订冲突时需重新读取。
7. 在插件中心可停用或启用。卸载可用 `arachne plugin remove spatial-edit` 发起，再在插件中心确认。已保存的更改无需插件即可重开。

## 范围与限制

- 需要 AEP 1 的 `mesh.page` 和 `preview.token`。仅通过私有 MessagePort 使用 `model.list`、`mesh.page`、`mesh.move`。权限为 `panel`、`model.read`、`mesh.read`、`mesh.write`。无网络依赖、额外服务或插件运行时。
- 要求单个可可靠编辑的静态三角图元。宿主拒绝蒙皮、变形目标、扩展图元等。面板无法读取动画轨道，请先准备静态副本。无效索引、未引用顶点、退化面、不一致接缝组、不可可靠求逆的世界矩阵会中止。宿主预览若涉及额外图元或面数与三角数不同，也会拒绝应用，例如某些多边形或带修改器的模型。
- 任一关联三角面有角点在框外，就固定整组顶点。缺少显式共享组时，局部位置完全相同的行一起移动。框会选中深度范围内的背面。空选时可放大框或加深 Z。选区统计显示顶点行数、关联面或实际影响面数、框内固定行数。
- 移动后按单精度局部坐标复核所有影响面的角点，越界或退化即拒绝。只写绝对位置。宿主可展开索引行、更新法线，按有序三角面角点、共享关系和逐角 UV 比较结果。此约束只作用于面板操作，直接调用宿主命令不经过面板检查。
- 同一修订每页请求 2,048 行，遵守宿主返回的分页和预算。面板上限为 60,000 顶点、80,000 三角面，一次最多 16,384 行移动、2 MiB 移动数组。宿主可施加更低上限。超限请缩小范围或简化副本，不自动拆单。

## English

**Spatial Edit** moves vertices on one static GLB primitive in a sandboxed panel. Its oriented box applies to one panel submission only. It creates no persistent selection or lock in the main viewport.

1. In Settings → Plugins & Tools → Install AEP, select the local `.arcplugin` and confirm its source and permissions. Open a native static GLB project with UV0. Open Spatial Edit from the viewport sidebar. Use the top-right button to switch languages.
2. The first object and primitive 0 load automatically. Choose an object and a zero-based primitive number, then click **Load**. AEP 1 does not enumerate primitive counts. Only this primitive is visible. The view treats both sides as opaque and ignores textures and occlusion by other objects.
3. Drag to orbit, right-drag or Shift-drag to pan, scroll to zoom and use **Fit** to reset. Click the nearest visible triangle to place the box. Picking again resets the controls. Cyan edges mark the bounds, orange dots the movable rows and the white dot the anchor. The small tripod shows world axes.
4. **Box** uses full lengths and offsets in world millimetres. Z follows the world face normal from triangle winding. X and Y are tangent axes. Offsets and XYZ angles use the initial surface axes. Rotation pivots at the box center. Hiding the outline keeps the constraint active. **Reset box** preserves the anchor and resets the box and transform.
5. **Transform** scales independently, rotates in XYZ order about the box center, then translates. Choose world or object-local axes. Angles are degrees. Local millimetres inherit object scale. Normal displacement always uses the original world face normal and world millimetres. Each change starts from the loaded snapshot. **Reset** clears the transform only.
6. Check the panel draft and click **Preview** for host validation. Review the counts and click **Apply**, then confirm in Arachne. One native undo restores the edit. Redo is supported. Save the project separately. **Cancel** discards the draft. Parameter or target changes invalidate approval. Reload after a revision conflict.
7. Disable or re-enable in the extension center. To remove, run `arachne plugin remove spatial-edit` and confirm removal in the center. Saved edits reopen without the plugin.

### Scope and limits

- Requires AEP 1 with `mesh.page` and `preview.token`. Only `panel`, `model.read`, `mesh.read` and `mesh.write` are requested. The private MessagePort carries only declared list, page and move commands. No network, sidecar or additional plugin runtime is required.
- Use a static copy. The host rejects skins, morph targets and extended primitives. This panel cannot inspect animation tracks. It rejects invalid indices, unused rows, degenerate triangles, inconsistent welds and unreliable transforms. A preview reporting extra primitives or a different face count blocks Apply. Some polygonal meshes and modifier stacks fall into this category.
- A group stays fixed if any incident triangle crosses the box. Without explicit groups, exactly coincident local rows move together. Back surfaces inside the box are eligible. Enlarge the box if the selection is empty. Counts show movable rows, incident or affected triangles and pinned rows inside the box.
- All affected corners must remain inside after rounding to local float32 coordinates. Degenerate results are rejected. Only absolute positions are submitted. The host may expand indexed rows and update normals. Compare ordered corners, weld relationships and corner UVs. Direct host commands outside this panel do not run its bounds checks.
- Each page requests 2,048 rows at the same revision. The panel allows 60,000 vertices and 80,000 triangles, with at most 16,384 moves and 2 MiB of move data per submission. Lower host limits apply. Oversized edits are rejected without splitting.

## 本地开发与验证 / Build and verify

在仓库根目录执行。使用 Node.js 24、Rust 及仓库的浏览器测试环境。测试在隔离的临时工程中运行。

Run from the repository root with Node.js 24, Rust and the workbench browser test prerequisites. The integration test uses a private temporary project.

```sh
cd workbench/console
npm ci
npx --no-install playwright-core install --only-shell chromium
node scripts/build-paint-kernel.mjs
node --test tests/spatial-edit.test.mjs
node tests/spatial-edit-integration.mjs
npm run plugin:pack -- ../../examples/plugins/spatial-edit spatial-edit.arcplugin
```
