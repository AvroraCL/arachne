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
