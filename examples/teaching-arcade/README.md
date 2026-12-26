# MINT-84 / 便携复古街机（Arachne 原生工程）

本作品使用 Arachne 0.4.0 的原生 CLI、工作台、模型求值与视口渲染。未调用 Blender，不通过外部 3D 渲染器模拟成品。固定复现基础为 Arachne fork PR #42 提交 `07d28d5aa9db04efbb22cb520a7bae43ee262715`（上游 main `3595ca41deb43f2e83cecaddcd6154dc7aaba945`）。

![MINT-84 原生建模短片](preview.webp)

[完整 MP4](lesson.mp4) · [全部源码、原生阶段和核验证据 ZIP](complete-source.zip)

仓库直接提供可审阅的全部创作与影片生成源码。完整阶段文件及证据保存在 ZIP 内；复现前将其解压到新目录（`unzip complete-source.zip -d /tmp/mint84-example`），以下命令在解压目录执行。

## 原生完整跟练版

另有 [从立方体开始、39次工作台操作与79条真实UI Flow](native-follow-along/README.md)，可从同一初始 ARCD 原生重放，最终 GLB 字节一致。它是独立低模跟练版，不替换本页72部件美术原作。

## 直接打开

- `assets/MINT-84.arcd`：原生基线，72 可编辑零件、7668 三角面，真实内凹屏框、两排按钮与 M84 像素招牌。
- `assets/MINT-84-array.arcd`：独立原生阵列版本，68 个节点，深度保持真实操作历史。两组阵列在重新打开后仍可求值；重新导出 GLB 与保存前逐字节相同。
- 两个同名 `.glb` 为评估后的交付资产，不能代替 ARCD 内的编辑语义。`stages/15.json` 和完整构建源稿还可用于参数编辑。
- `assets/poster.png` 为原生视口实际渲染；`lesson` 视频单独交付。教学片重构固定时间轴，不是录屏。

## 复现（Linux 本轮已验证）

1. 获取 [固定 Arachne 源码](https://github.com/eghrhegpe/arachne/tree/07d28d5aa9db04efbb22cb520a7bae43ee262715)。按其 README / `docs/development` 安装 Node 24 依赖、Rust 原生构建与 Python 3。`workbench/console/native-paint` 执行 `cargo build --locked -p arachne_paint -p arachne-cli --lib --bins`。在 `workbench/console` 执行 `npm ci`。配置 `ARACHNE_BROWSER`（有沙箱 Chromium）和 `ARACHNE_CONSOLE`（该 console 目录绝对路径）。
2. 原生参数化建模：`python source/build_arcade.py --cli "$ARACHNE_CONSOLE/native-paint/target/debug/arachne" --output /tmp/mint84-rebuilt`（新目录）。每一步 CLI 回执、源稿 `.json`、`.arcd`、`.glb` 与摘要在输出目录。`stages/` 保存本轮实际生成的文件，不需重新构建就可回放。
3. 构建阵列变体：`cp source/build_array_final.py source/native_export.mjs /tmp/mint84-rebuilt/`；`python /tmp/mint84-rebuilt/build_array_final.py "$ARACHNE_CONSOLE/native-paint/target/debug/arachne"`。输出 `array-final/`，原始分件版本不变。`source/compare_array.py` 需要 NumPy 与 SciPy；放在含 `11.glb` 和 `array-coral.glb` 的目录后运行，比较按钮表面，不使用 Blender。
4. 复现固定帧成片：进入 `visual/`；`export ARACHNE_GUI_PROOF_DIR=/absolute/path/to/verification/gui-proof`；`node render.mjs "$ARACHNE_CONSOLE" /absolute/path/to/stages/trajectory.json /tmp/mint84-film`。`--samples` 可先生成关键场景，`ARCADE_TRAJECTORY=/absolute/path/to/stages/trajectory.json node --test test-plan.mjs` 运行五项相关测试。请使用工作台现有 Native WebM 编码器。原生视口可见选区、CLI 参数和实际 GUI 操作区分标注。
5. 复现海报：`node source/hero.mjs assets/MINT-84.glb /tmp/mint84-poster`（配置 `ARACHNE_CONSOLE`、`ARACHNE_BROWSER`），由同一 Arachne 视口渲染原有材质。
6. 独立工作台跟练：为了保留软件原有隔离测试运行器，通过将 `source/arcade-gui-proof.mjs` / `source/arcade-dup-noscreenshot-proof.mjs` 复制到本仓库 `workbench/console/scripts/` 下运行。这些是仅用于证据的隔离脚本，不需要改工作台。使用单独临时目录；`ARACHNE_PAINT_KERNEL` 指向真实 `target/debug/libarachne_paint.so`。机身使用第 01 阶段：`ARCADE_GUI_KEYS='[["s","x","1",".","1","6","Enter"],["s","z","1",".","2","8","Enter"],["g","z","0",".","1","5","Enter"]]' node scripts/arcade-gui-proof.mjs --archive /absolute/path/to/stages/01.arcd --out /tmp/gui-new`。再用生成的 `recorded.json` 重新执行该脚本，不设置 `ARCADE_GUI_KEYS`，从同一 01.arcd 回放。`source/compare.mjs` 使用两个真实 GLB 的世界顶点双向距离比较。

## 验收口径

- 建模：本轮共 15 次原生变更（不含空项目创建后的保存）和 16 个阶段；累计记录的变更命令约 0.46s，15 次阶段原生存档约 37.22s。这不是包含设计、编译、代理协作和视频的总工时。
- 机身跟练：实际 `S X 1.16`、`S Z 1.28`、`G Z 0.15` 三次事务，录制 8 条记录、零警告。实际 UI Flow 在同一 seed ARCD 回放；GLB 与记录时逐字节一致，与 CLI 目标世界顶点距离约 5.55e-17m。
- 按钮跟练：在真实 10.arcd 上实际 `Shift+D X 0.093 Enter` 两次，与原生 11.glb 的世界顶点最大双向差为 0。注意 UI Flow 捕获的六条均为点击/视图，没有保存这两次复制的动作，且没有警告；这是独立发现的录制边界，不能声称完整自动历史。
- 原生阵列：圆柱按钮真实 mesh array 沿 X、93mm、count 3；三独立节点与一个阵列节点的拓扑/顶点数不同，双向表面抽样最大距离约 9e-6 mm；不是同拓扑或严格连续表面等价的证明。两个最终阵列历史操作重新打开后保留，模型字节稳定。
- 局部造型：屏幕开口来自几何框，内凹78mm；投币槽为装饰浮雕，不是贯通孔。艺术配色与操作高亮只属于视觉演出。
- 教学片使用各真实成功阶段的原生 GLB 进行回放；机身阶段使用独立真实录制矩阵，其他不同拓扑的步骤为真实离散阶段，不编造连续变化或虚构快捷键。未验证 Windows/macOS 或任意模型的通用转换。

本包作为 #42 中独立的可选示例，不影响默认工作台，也不替作者发起合并。原隔板、桌子示例继续保留。完整新源码位于 `source/` 和 `visual/`，已包含本轮保留的输入与回执；上游 Arachne 完整软件代码在固定仓库版本（无需私有临时文件）。

最终视频 V2 实测：644 个解码帧，1280×720、24fps、26.833 秒；79 次独立原生视口绘制，端到端 95.50 秒（含合成和原生 WebCodecs，非总设计工时）。早期机身取景专门修复，63 个相关帧更新，其余 581 帧逐字节一致。五项本地输入验证测试通过，证明见 `verification/visual-proof.json`。源代码包含独立复制核验卡的生成器 `visual/duplicate-card.mjs`。
