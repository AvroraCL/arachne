# MINT-84 · 原生工作台完整跟练版

这是从种子立方体开始的独立低模练习，不是 72 部件、美术配色原版的几何复刻。完整原版照片、动画、工程与源码仍在上级目录。

- 39 次真实工作台操作：31 次移动/缩放/旋转、8 次复制，最终 9 个可编辑物体、108 三角面。
- 原生记录 `recorded.json` 有 79 条 UI Flow 事件、39 次写入，修订 0→39，零警告。洁净恢复同一个 `seed.arcd` 后原生回放 79/79，最终 GLB 逐字节相同（SHA256 `386a4bc17f61385b5639f5c1f1835df9fa7c6cea042011323a8c4696ebaf57a3`）。最终 `final.arcd` 为原生项目保存命令生成，不是从 GLB 重新构造。
- 逐个原始变换的 232 个真实矩阵轨迹采样以及每次提交后的 40 个真实 GLB 保存在证据包；未伪造新拓扑的中间状态。录制事件的复制位置参数是真实提交值，快捷键来自本次实际执行的键序，而不是从任意 CLI 参数猜测。
- 同一次工程运行的独立小验证：从空工程创建立方体、填写 N 面板尺寸和 Z 位置均已录制且干净回放 GLB 字节一致；两个实际按钮复制记录与回放也逐字节一致。GUI 和 CLI 基元材质、UV、倒角不自动视为相同。
- 工程源证据：`evidence/native-snapshots-and-control-proof.zip` 内含步骤 GLB、创建/数值/复制独立原生回放证据；`course-proof.json`、`replay-report.json` 直接可审阅。

## 直接跟练

打开 `seed.arcd`，按照影片中每次操作的真实键序在建模物体模式执行；每次复制前的源物体和完成后的目标物体有记录。可随时暂停对照 `source/native-course-keys.json`，不要求 LLM 写字幕。使用本 PR 版本的 Arachne，可按官方 UI Flow 协作流程加载 `recorded.json` 并使用 `ui run --from` 重放（新离散复制记录需要本 PR 的支持）。最终工程为 `final.arcd`，原始种子保留。

## 实测复现（Linux）

按仓库说明安装 Node/Rust 与工作台依赖、构建 native CLI；设置 `ARACHNE_BROWSER` 和 `ARACHNE_PAINT_KERNEL`。从仓库根路径：

```sh
ROOT="$PWD"
E="$ROOT/examples/teaching-arcade/native-follow-along"
C="$ROOT/workbench/console"
cp "$E/source/native-course-proof.mjs" "$C/scripts/"
cd "$C"
ARCADE_COURSE="$E/source/native-course-keys.json" node scripts/native-course-proof.mjs --archive "$E/seed.arcd" --out /tmp/mint84-record-new
node scripts/native-course-proof.mjs --archive "$E/seed.arcd" --from /tmp/mint84-record-new/recorded.json --out /tmp/mint84-replay-new
cmp /tmp/mint84-record-new/final.glb /tmp/mint84-replay-new/final.glb
```

原生操作契约从成功提交中生成，而非监听所有按键后猜测操作。新增稳定的基本体创建与项目侧栏字段入口、复制语义事件；不登记未验证的材质/倒角为等价操作。原有 v1 记录仍可使用；旧版工作台不理解新增 duplicate 操作。Windows/macOS 仍以新 CI 为准。

## 影片与逐步导航

![原生跟练预览（加速）](preview.webp)

[完整89.1秒影片](lesson.mp4) · [离线逐步导航](index.html) · [抽帧核查](contact-sheet.jpg)。
动画预览为加速展示，真正跟练用完整影片与逐步导航。下载同目录文件后打开 HTML；可逐步暂停/确认并打开原生工程与录制文件。
实际原生导出 891 帧，1280×720 / 10fps；31 个操作使用真实选中物体矩阵采样，8 次复制只用实际提交前后网格。182 次原生绘制、292 次合成与599个复用帧，耗时87.70秒（不含建模与回放）。

要重建影片，从上面实跑产生的 `/tmp/mint84-record-new` 读取同一目录中的39个提交及初始模型、录制与回执；亦可解压证据 ZIP 中 snapshots 与 raw course-proof/recorded、复制 final ARCD/GLB 到同一目录。

```sh
node "$E/source/mini-course-render.mjs" "$C" "$E/source/mini-stage.mjs" /tmp/mint84-record-new/course-proof.json "$E/source/native-course-keys.json" /tmp/mint84-film-new --all
ffmpeg -i /tmp/mint84-film-new/mini-course.webm -c:v libx264 -crf 23 -pix_fmt yuv420p -movflags +faststart /tmp/mint84-film-new/lesson.mp4
node "$E/source/mini-course-guide.mjs" "$C" /tmp/mint84-record-new/course-proof.json "$E/source/native-course-keys.json" "$E/seed.arcd" /tmp/mint84-replay-new /tmp/mint84-guide-new
```

本轮整合两个原生控件补丁后又从相同种子回放了79/79条事件，最终 GLB 与录制字节相同；证据见 integrated-replay-report.json。
