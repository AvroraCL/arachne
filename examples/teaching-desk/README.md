# 原生建模教学短片（实验示例） / Native modeling lesson proof of concept

![实际桌子建模短片](desk-preview.webp)

这是基于真实 Arachne CLI 建模记录的可选源码示例，不替换现有 UI Flow 实时录制、编辑器或动画渲染任务。它借鉴 [Blender-Ai-Motion-Studio](https://github.com/eghrhegpe/Blender-Ai-Motion-Studio/blob/0543c06c1ceec4df07a2a53e5121281927a33276/engine/cut.py) 的逻辑帧、2:1 舞台教学面板、颜色/当前操作提示及成品结束页。参见 [MIT 署名](BAMS-MIT-NOTICE.txt)，没有复制原项目的课程、作品、视频或字体。

桌子由空白工程开始，通过现有 `project create / part add / part transform / part material / project save` 构建；8 个阶段，0 → 9 部件，最终 2700 三角面；7 个中间桌面变换由 CLI 独立求值。加入部件是离散切换，不插值不同拓扑。画面使用已有 `createViewport`、`selectPreviewObject`、`capture()` 及 `lessonEncoder`；原生 WebGL 图像与实际 CLI 参数合成，非键盘事件录制，也不是伪造 Blender 按键。

## 复现 / Reproduce

Linux 源码环境已实测；需要 Node 24、Python 3（仅标准库用于本示例）、已安装本仓库依赖、原生 CLI 和 Chromium。推荐一份包含 CJK 字体的环境。Windows/macOS 尚未实测。工作台用户界面和默认构建流程不变。

从仓库根目录（使用全新输出目录）：

```sh
cd workbench/console
npm ci
cd native-paint
cargo build --locked -p arachne_paint -p arachne-cli --lib --bins
cd ../../..
export ARACHNE_BROWSER=/absolute/path/to/chromium
CLI="$PWD/workbench/console/native-paint/target/debug/arachne"
D="$(mktemp -d)"
E=examples/teaching-desk
S=workbench/console/scripts/lesson
python3 "$E/replay.py" --cli "$CLI" --output "$D/stages"
python3 "$E/transitions.py" --cli "$CLI" --stages "$D/stages"
python3 "$E/verify_bounds.py" "$D/stages"
node "$E/render-native.mjs" workbench/console "$D/stages/trajectory.json" "$D/native"
python3 "$E/enrich_manifest.py" "$D/native/manifest.json" "$D/stages/trajectory.json" "$D/lesson.json"
node "$S/render-lesson.mjs" "$D/lesson.json" "$D/desk.webp" 720 "$D/frames"
node "$S/encode-lesson.mjs" workbench/console "$D/frames" "$D/desk.webm" 8
node --test "$E/timeline.test.mjs"
```

输出：`desk.webp` / `desk.webm`、80 张 720×405 的固定逻辑帧、每个原生画面/GLB 的摘要及相机、完整实际命令与回执、可编辑源 `stages/desk.json` / `stages/07.arcd`。动画 WebP 8fps/10 秒，同主视频 80 帧；不把输出帧率当作实时桌面帧率。原始几何与选择由原生视口产生，截图与编码墙钟不进入教学时间轴。

固定8fps仅用于轻量宣传样例；尚未支持任意编辑历史、所有 UI 操作、真正的录制按键序列、连续拓扑变化、所有 BAMS 分享布局或完整电影渲染特性。核心设计是一条可复现实验链，不预设上游正式产品集成方式。

The sample is a source-tree experiment using the actual Arachne CLI, preview viewport, outline renderer and WebM encoder. It starts from empty, builds editable parts, and produces a ten-second deterministic storyboard from actual source snapshots. The optional diagram panels label CLI parameters, not recorded keyboard events. No changes to the editor or real-time UI Flow recording are required. Fixed camera/model states are verified; cross-platform behavior and arbitrary modeling histories remain outside this example.

## 后续跟练验证

[三层隔板（真实事务与三种教学粒度）](../teaching-shelf/README.md) 在独立工作台验证了实际缩放、复制与保存。仍为可选示例；连续动画为原生数值核的教学求值，不冒充逐帧操作历史。
