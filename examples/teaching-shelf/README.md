# 三层隔板：同源演出与跟练（可选实验）

![11.55 秒同源建模教学动画](evidence/unified-preview.webp)

为了回答桌子示例尚无真实快捷键记录的问题，这次在隔离的完整原生工作台中，从空工程添加 2m 立方体，真实键盘操作 `S X 0.38`、`S Y 0.14`、`S Z 0.01`、`G Z 0.11`、两次 `Shift+D Z 0.49`。每步 Enter 确认后保存；六次 HTTP 成功回执对应 r2–r7。取消复制不改变 revision/GLB，刷新重开后有 3 个独立隔板；均为 760×280×20mm，中心位于 Z=110/600/1090mm（GUI Z-up，GLB Y-up）。两次复制报告的所有既有对象世界顶点哈希不变。

- **演出** 11.55s / **精确跟练** 19.25s / **精简** 6.35s。共用一份几何轨迹，折叠重复步骤只改变播放节奏和文字，复制仍从源件同位移出。
- 150 个姿态是通过 Arachne 原生 `createModelTransform` / `numericModelDelta` 数值核计算的教学重建，连续运动不是历史录屏；真实工作台本轮验证的是六步端点、成功事务、复制身份及取消。
- 输入位置按钮显示相应事务真实截图：在视口键盘模态输入，不是虚构的属性字段。截图由原 PNG 无损转换为 WebP，逐像素确认一致。
- `evidence/shelf-native.arcd` 是原生另存工程，registration/model.glb 与 `07-reopened.glb` 字节一致。ARCD 并不自带逐键轨迹；不能由任意最终文件推断完整历史。
- 与原有桌子固定帧/WebP 生成器并列的实验示例，**不安装进默认工作台、不添加 DSL、不替代 UI Flow、不改变建模或原生存储**。

## 运行

Node 24，在仓库 `workbench/console` 执行 `npm ci` 或使用已有依赖。进入本目录：

```sh
export ARACHNE_CONSOLE="$(cd ../../workbench/console && pwd)"
export ARACHNE_BROWSER=/path/to/chromium
node --test receipt-adapter.test.mjs
node build-page.mjs
node verify-player.mjs
node render-preview.mjs
```

用浏览器直接打开生成的 `lesson.html`（完全离线）。构建器从提交回执逐项检查 revision、模型 SHA、真实 GLB 文件、来源与几何端点才关联截图。输出文件独占创建，避免覆盖现有成品。可选择输出地址：`node build-page.mjs evidence /tmp/lesson.html`。生成文件不提交。

## 原生复验

实跑基线为 `e13511f5b8a3fb35b2b1791d1aa813054578fe67`（Arachne 0.4.0，Linux/Chromium SwiftShader）。准备编译后的 CLI 与 libarachne_paint.so，按项目已有构建方式设置环境。不使用真实用户工作目录：

```sh
export ARACHNE_NATIVE_BIN=/path/to/native-target/debug
node make-trace.mjs "$ARACHNE_CONSOLE"
node native-shelf.mjs
node build-page.mjs native-run /tmp/native-shelf-lesson.html
```

`native-shelf.mjs` 创建独立数据目录和截图/GLB/env 回执；`native-run/` 不入库。默认使用本例冻结的已验收轨迹，`trace.generated.json` 仅供独立复验。当前数据验证范围：6 次原生成功提交、取消负控、刷新重开、2µm 几何端点容差；3 模式×150 姿态逐项一致、切换/暂停/单步、390px 无溢出及浏览器错误为零。尚未验证 Windows 上原生示例的完整执行，实际按键录制系统和正式产品入口都留待维护者讨论。

原有桌子 [BAMS MIT 署名](../teaching-desk/BAMS-MIT-NOTICE.txt) 保留；此示例自产截图、几何与代码，不搬运 BAMS 课程、字体或宣传视频。

## 原生录制 → 无字幕操作影像（仅物体变换）

![同一原生轨迹的固定帧操作影像](evidence/recorded-motion-preview.webp)

此次直接调用原生 `ui record`，在隔离工作台中选中隔板并实际键入三次缩放、移动、旋转（`S X 0.8`、`G Z 0.2`、`R Z 15`）。`ui stop` 给出 10 条记录、18 个变换采样、零警告、零 caption。在清洁恢复的同一个 ARCD 上用 `ui:run` 回放，三次变换均成功，保存 GLB 与录制终态逐字节一致（SHA-256 见 `evidence/recorded-motion-proof.json`）。录制器保存矩阵与选择，**不保存完整按键序列**；因此操作短片仅按矩阵标出对象、变换类型及目标数值，不伪造键帽。

原生实时录制可直接运行以下命令。Linux SwiftShader 本轮 9.625 秒视频实际仅编码 4 帧，虽能正确回放却不够流畅；原有 WebM 时间戳语义没有改变。这不是 24 张实际图像/秒。可选固定帧示例通过已有原生视口和编码器，将矩阵轨迹中的平移、旋转、缩放采样做可解释的 TRS 插值，用 32 张不同原生渲染图得到 135 帧、5.625 秒 960×540 的 WebM；只显示左上角自动参数和原生选区，不需要字幕、角色或旁白。终态矩阵最大绝对差 5.56e-17；源二进制网格相同（终态多两个零填充字节）。

```sh
# 根目录；已按现有文档安装依赖与原生工具，ARACHNE_PAINT_KERNEL 指向已构建库
E=examples/teaching-shelf
D=$(mktemp -d)
(cd workbench/console && npm run ui:run -- --from ../../$E/evidence/recorded-motion.json --archive ../../$E/evidence/shelf-native.arcd --video --out "$D/raw")
node "$E/render-recorded-ops.mjs" "$E/evidence/07-reopened.glb" "$E/evidence/recorded-motion.json" "$E/evidence/recorded-motion-final.glb" "$D/fixed"
node workbench/console/scripts/lesson/encode-lesson.mjs workbench/console "$D/fixed" "$D/operations.webm" 24
```

固定帧仅为三块隔板、根级单物体变换的隔离示范；未知步骤、多选、非 TRS 以及终态不符都会拒绝，不承诺任意 ARCD 历史、拓扑变化或跨平台验证。原生录制、回放和导出不需要模型写课程文案；仍需在建模时启动录制并保留初始、终态资产。尚未将录制器接入固定帧生产入口，不改工作台或建模内核。基线 `3595ca4`，Linux / Chromium 145 SwiftShader；专项 CI 待复验 Windows/macOS。

### 最终视觉样片（完整可复现代码）

[查看极简教学版源码、自动生成 WebP、实测报告与运行方法](visual/README.md)。前面的无字幕灰底录像只作为自动录制技术基线，不是最终视觉设计。新版保留 V8 的构图、键帽、选区配色、操作引线、艺术进度与成品开场，按真实事务和录制矩阵自动生成，不依赖额外教程文字。
