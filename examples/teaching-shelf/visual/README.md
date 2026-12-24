# 原生建模影像 · 极简教学版（可复现源码）

![完整的原生操作演出](preview.webp)

不将无字幕输出等同于录屏。此示例恢复 BAMS 教学片与之前 V8 验证过的视觉设计：满屏深青舞台、金色细线标题与星辉进度、薄荷色当前选区、紫色复制源、渐进键帽、几何上的可见标注、从成品预览平滑返回建模，以及结束时原生终态的转台。无旁白、无手写字幕、不常驻尺寸/坐标/部件统计，没有角色时把空间完全交给模型。

## 源文件与各自职责

- `plan.mjs`：使用现有 `receipt-adapter.mjs` 校验真实六次操作；从已保存的 `trace.json` 取得原生数值核生成的 150 个姿态。后接真实 `recorded-motion.json` 的 18 个矩阵采样（3 次变换）；从矩阵推导等效按键，未识别组合矩阵时拒绝。前六个按键来自已验证工作台操作，后三个明确标为等效按键。无额外课程 DSL。
- `stage.mjs`：Arachne 原生 `createViewport`、加载实际 GLB、共享几何、深度遮挡、相机与透明截图。显示配色只是教学演出，源材质和工程不被写入。源件与副本重合时不虚构空间间距；标注依据真实可见表面射线。UI 轴向的投影指示仅在对应操作时显示。
- `ui.mjs`：背景、紧凑教学 HUD、渐进键帽、星辉阶段条、对象标注。没有字幕槽或人设依赖。
- `render.mjs`：以固定逻辑帧组合原生视口与 UI，复用相同状态，复用 `scripts/lesson/encode-lesson.mjs` 和原生 `lessonEncoder`。不使用实时屏幕录制，不改变生产工作台。
- `plan.test.mjs`：几何与来源、复制源件、键帽确认时机、阶段索引、150 原生重建姿态覆盖的验证。

输入数据已经随本 PR 入库：`../trace.json`、`../receipt-adapter.mjs`、`../evidence/report.json`、原始 `00-cube.glb` 到 `07-reopened.glb`、`recorded-motion.json`、`recorded-motion-final.glb` 和 `recorded-motion-proof.json`。不需要额外的网络资源、人写旁白、手动分镜数据或未提交的本地代码。基础引擎、WASM、npm lockfile 均在同一仓库。

## 复现

在源码仓库根目录，使用 Node 24 和已安装依赖（`cd workbench/console && npm ci`），设置项目原有 `ARACHNE_BROWSER` 为有沙箱的 Chrome/Chromium/Headless Shell。系统需要支持中文字体（验证环境 Noto Sans CJK SC / Noto Serif CJK SC）以显示中文。只在新目录生成文件，不覆盖原资产。

```sh
V=examples/teaching-shelf/visual
node --test "$V/plan.test.mjs"
# 快速出关键场景审阅，不编码整片
node "$V/render.mjs" /tmp/shelf-visual-samples --samples
# 生成原生 PNG 序列、完整 WebM 和逐帧证据报告
node "$V/render.mjs" /tmp/shelf-visual-final
```

如需宣传 WebP 或手机 MP4，可使用现有 FFmpeg（仅转换成片，不重新生成几何）。

```sh
ffmpeg -i /tmp/shelf-visual-final/lesson.webm -vf 'fps=12,scale=960:540' -loop 0 -c:v libwebp_anim -quality 78 shelf-preview.webp
ffmpeg -i /tmp/shelf-visual-final/lesson.webm -c:v libx264 -pix_fmt yuv420p -crf 22 -movflags +faststart -an shelf.mp4
```

## 边界

这是本例的自动、无字幕、**展示级**固定帧输出。六次任务来源是此前真实键盘事务 + 原生数值核重建，后来三次来源是实时 UI Flow 矩阵轨迹再插值；不声称重建视频等同实时录屏或完整按键录制。只覆盖此三块隔板的根级单对象 TRS、复制示范；不是任意拓扑、材质或工程历史的通用转换器。用户未来可另选教学解释或角色导演，纯操作模式不强制承担它们的成本。Linux 实跑，Windows/macOS 视觉复验仍待完成。

### 本轮实测

原生几何端点 9/9，世界顶点最大误差约 5.7e-15 m；六组全部 150 个原生数值姿态进入逻辑轨迹，后续三组按原生录制的 18 个矩阵采样插值。实际 WebM 514 帧、24fps、21.4167 秒、1280×720。366 次独立原生视口绘制，62.2 秒端到端（Linux SwiftShader 复验）。5 项新测试通过。完整统计见 `proof.json`，逐帧 SHA 与选区/可见性记录见 `frame-receipts.json`。

### 统一语义层消融（A/B/C）

同一帧只捕获一次原生视口：A 保留历史 V8 讲解；B 删除人为教学标题、尺寸解释、选区/源件标签，保留真实原始操作和经过验证的键序；C 仅从收据、参数、选择身份及前后实际几何推导教学信息。新增信息由共享 lesson-visuals 函数绘制，而不是新建一套教程 UI。前三类历史缩放、移动、复制和后三类等效矩阵操作均保留各自证据等级。首个创建基本体的原始物理键序不在已核验的九次变换内，C 不冒称实际键序。

    node examples/teaching-shelf/visual/render.mjs /tmp/shelf-ablation --ablation

三份 WebM 共用几何、相机、帧数和时间轴；report.json 记录每个源帧 SHA 与三种实际合成哈希、自动推导信息。其他课程以同一个 workbench/console/scripts/lesson/derive-teaching.mjs 与 lesson-visuals.mjs 为基础。CLI 候选不等同于已经通过 GUI 复演，未知锚点不画定位标签。

现有 workbench npm test 自动发现 lesson-semantic-compatibility.test.mjs；其中 514 个 V8 参考覆盖 SVG 恒等、消融不读人工说明、真实射线锚点、候选不伪造按键、放大弹窗不遮挡模型，均作为跨入口门禁。
