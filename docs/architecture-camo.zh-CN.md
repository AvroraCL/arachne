# Arachne 的工程结构与 Camo Translator 接入

针对 [MinatoJT/arachne 的功能分支](https://github.com/MinatoJT/arachne/tree/feat/modular-plugins)，工作台版本为 **0.2.5**，已从 8e1a0a84 迁移到 [694b531e](https://github.com/AvroraCL/arachne/commit/694b531e2771d65018fdb3b01926d64ba032a860)。Camo 使用 [v0.6 的源码 51f5e76](https://github.com/MinatoJT/WarThunder-Camo-Translator/tree/51f5e761fd23b7f44ea7a81d75cac533b93725ba)。

上游这次加入了 AEP 1，提供原生扩展包、权限、材质命令、隔离面板与本机进程。分支把 AEP、社区 ZIP、可信适配器和 Blender 操作符接入共同的[发现与任务接口](community-plugins.zh-CN.md)。下图只画可选的 Camo 路径。

随后合入 [98016253](https://github.com/AvroraCL/arachne/commit/98016253b03aeb900d45793de525da9801ab5cec)，独立纹理面板缺少工作台主菜单时也能同步已启用的插件。测试同时覆盖没有工具栏的 AEP 扩展和通过可选插件入口提供的 Camo 面板。

**选型建议**　涂装可以在 Arachne 里完成，固定色、复用 UV 和游戏材质打包交给 Camo。需要复杂结构修改、程序化造型、镜头或最终场景时，保留 Blender。两边交换的是模型与贴图，节点、动画和可编辑图层不会完整互转。

[插件系统架构审核](./plugin-architecture.zh-CN.md) · [命令行规则审查](./cli-plugin-review.zh-CN.md) · [可安装 ZIP 示例](../examples/plugins/README.md)

## 从一次绘制看整个程序

```mermaid
flowchart TD
  UI["工作台界面 · paint.html / paint-ui.mjs"]
  VP["Three.js 视口与浏览器 WASM"]
  API["本机 Node 服务 · server.mjs"]
  STORE["工程、修订、历史与恢复"]
  CPU["Rust 原生工具与绘制库"]
  RENDER["Chromium · WebGL 路径追踪"]
  PLUGIN["Camo 纹理面板与命令适配器"]
  CLI["Arachne CLI"]
  PY["Python 桥接 · Bridge"]
  MCP["MCP 客户端"]
  CT["Camo Translator CLI 0.6"]
  UI <--> VP
  UI <-->|HTTP| API
  API <--> STORE
  API <--> CPU
  API --> RENDER
  CLI -->|在线| API
  CLI -->|部分离线命令| STORE
  UI --> PLUGIN
  PLUGIN -->|纹理集与瓦片| API
  API -->|启用本地模式| PY
  MCP -->|stdio| PY
  PY -->|FBX 临时 GLB 或 OBJ 与 MTL| API
  PY --> CT
  CT --> DDS["DDS / BLK"]
  CT -->|可选 Blender 后台进程| MODEL["BLEND / FBX"]
```

1. **导入。** [server.mjs](../workbench/console/server.mjs) 只监听本机回环地址，默认端口 8766。其模型导入路由接收 GLB、glTF 或 OBJ。网页上传的 OBJ 和 MTL 经 [model-registration.mjs](../workbench/console/model-registration.mjs) 调用 Rust 的 [obj_import.rs](../workbench/console/native-paint/obj_import.rs) 和 [obj_material.rs](../workbench/console/native-paint/obj_material.rs)，生成带材质与纹理坐标的 GLB。Camo 的模型沿用同一入口。
2. **编辑。** [paint-ui.mjs](../workbench/console/public/paint-ui.mjs) 组织窗口、工具与工程状态，[viewport3d.mjs](../workbench/console/public/viewport3d.mjs) 创建 Three.js WebGL 视口。切换材质槽时，[material-focus.mjs](../workbench/console/public/material-focus.mjs) 把当前槽的图层映射到编辑视图。插件通过 `projectDocument` 找回原工程，避免把焦点槽误当成主槽。
3. **计算。** [paint-live.mjs](../workbench/console/paint-live.mjs) 为预览、二维图像和 UV 拾取调度常驻子进程。[material_stack.rs](../workbench/console/native-paint/material_stack.rs) 组织材质栈，[material_eval.rs](../workbench/console/native-paint/material_eval.rs) 求值。基础色、金属度、粗糙度、法线、高度、自发光、透明度和 AO 都有通道定义。浏览器和 Node 也会加载编译自 Rust 的 WebAssembly 模块。
4. **保存。** [store.mjs](../workbench/console/store.mjs) 区分工作草稿和正式保存点，[project-transaction.mjs](../workbench/console/project-transaction.mjs) 用事务内核处理文件与快照，[project-history-store.mjs](../workbench/console/project-history-store.mjs) 处理历史。正在编辑的版本用 `id + revision` 定位。直接修改工程目录里的 JSON 会绕过这些逻辑。
5. **导出。** [texture-output.mjs](../workbench/console/public/texture-output.mjs) 的 `tilePng` 优先读独立瓦片，否则按通道合成共享图层。8K 的共享图层走单独的原生导出端点。路径追踪另走 [path-trace-render.mjs](../workbench/console/path-trace-render.mjs)，通过 Playwright 驱动 Chromium，并实例化 [WebGLPathTracer](../workbench/console/public/path-tracing-engine.mjs)。选 CPU 时可用 SwiftShader。常规贴图导出和路径追踪是两条独立路径。
6. **自动化。** [Rust CLI](../workbench/console/native-paint/cli/main.rs) 会检查工程由谁持有。在线材质命令可转交本机服务，部分离线命令直接调用原生工程逻辑。上游的 [CLI 回归测试](../workbench/console/tests/cli-workbench.test.mjs) 专门验证旧版 `arachne-paint-tools mcp` 子命令已移除。本分支的 [camo_mcp.py](../examples/camo-translator/camo_mcp.py) 是单独的 Python stdio 服务。

## 和 Blender 有哪些实质区别

| 工作 | Arachne 0.2.5 的实现 | Blender 源码与实际选择 |
| --- | --- | --- |
| 场景组织 | 纹理工程围绕登记模型、材质槽、图层、资源、修订和任务组织。 | [依赖图](https://github.com/blender/blender/blob/main/source/blender/depsgraph/intern/eval/deg_eval.cc) 负责场景求值，[源码构建清单](https://github.com/blender/blender/blob/main/source/blender/CMakeLists.txt) 包含动画、模拟、合成、序列编辑和修改器。复杂场景更适合保留在 Blender。 |
| 建模与 UV | [hard-surface.mjs](../workbench/console/hard-surface.mjs) 确实执行挤出、内插、倒角、镜像、阵列、差集、焊接与重拓扑。[mesh-uv.mjs](../workbench/console/mesh-uv.mjs) 按材质读写 UV。这条硬表面操作栈追加时限制 100 步，部分网格操作检查 25 万个面。限制只适用于相应操作。 | Blender 有 BMesh、修改器和[几何节点](https://github.com/blender/blender/blob/main/source/blender/nodes/geometry/CMakeLists.txt)。需要反复改拓扑或参数化生成结构时，先在那里定稿，再让 Camo 生成绘制模型。 |
| 贴图 | [纹理集编辑器](../workbench/console/public/texture-set-editor.mjs) 直接管理槽、通道、瓦片和图层。Camo 可按准备报告一次取出多张瓦片。 | Blender 也有[投影绘制](https://github.com/blender/blender/blob/main/source/blender/editors/sculpt_paint/mesh/paint_image_proj.cc)。本分支对涂装最有用的功能是将槽名、瓦片号和 Camo 的导入规则直接对齐。 |
| 动画 | [animation_motion.rs](../workbench/console/native-paint/animation_motion.rs) 有骨骼、权重、形变、IK、动作条和驱动表达式。[animation-exchange.mjs](../workbench/console/public/animation-exchange.mjs) 有动画交换代码。 | Blender 有专门的动画和约束系统。本次只验证静态绘制模型，没有验证复杂绑定、约束或动作往返。Arachne 能处理 FBX 动画，也不能据此推断其普通模型导入器接收 FBX。 |
| 出图和扩展 | 路径追踪基于浏览器 WebGL。插件宿主提供菜单命令和纹理导出扩展点，机器侧由 Python 调用 CLI。 | Blender 有 [EEVEE](https://github.com/blender/blender/blob/main/source/blender/draw/engines/eevee/eevee_engine.cc)、[Cycles](https://github.com/blender/blender/blob/main/intern/cycles/blender/session.cpp) 和 [bpy](https://github.com/blender/blender/blob/main/source/blender/python/intern/bpy.cc)。本分支可以经 Camo 生成可继续编辑的 Blender 场景。 |

对照链接指向 Blender 源码主线。最初的文件验证使用 Blender 3.2.1，当前 Windows x64 可选插件桥接使用 5.2.6 LTS。Arachne 使用自己的工程和编辑器实现。这里只比较实现范围，没有在同一场景进行速度、显存或画质排名。

## 为什么需要 Camo 作为独立一步

[prepare.rs](https://github.com/MinatoJT/WarThunder-Camo-Translator/blob/51f5e761fd23b7f44ea7a81d75cac533b93725ba/src/prepare.rs) 会在准备阶段保存逐面的原 UV、绘制 UV、瓦片编号和可用的第二套 UV。假设原来两块面共用一片纹理，画成红、绿两色以后，简单地把两张 PNG 改名成 DDS 无法决定每个游戏像素该取哪个颜色。[bake.rs](https://github.com/MinatoJT/WarThunder-Camo-Translator/blob/51f5e761fd23b7f44ea7a81d75cac533b93725ba/src/bake.rs) 按三角面重投影，结合 Reused 标记、UV2 和材质绑定生成固定色、材质图或 Camo 图，并记录冲突。

- **进入工作台。** `camo_import` 接受现有 Painter.fbx 或 OBJ 和 MTL。插件仅为绘制工作台临时转换 FBX 为 GLB，模型导出直接使用原 FBX。准备阶段需要的 Reused 分组仍由作者确认。默认不会改动源文件。
- **离开工作台。** [Camo 插件](../examples/camo-translator/plugin/main.mjs) 以清单记录来源工程、修订、目标报告的 SHA-256、槽与通道。直连模式通过 [本机入口](../examples/camo-translator/plugin/service.mjs) 传给 [panel.py](../examples/camo-translator/panel.py)。也可以下载同样的 ZIP。
- **校验并发布。** 网页面板、命令行和 MCP 复用 [Bridge](../examples/camo-translator/bridge.py) 的检查与发布逻辑。`check_id` 绑定工程文件、报告、有序输入包、法线选项及旧工程补充的缩放档位。它不能证明模型从未重排 UV，也不会验证作者选对了哪份外部模型。
- **进入 Blender。** Camo 的 [render.rs](https://github.com/MinatoJT/WarThunder-Camo-Translator/blob/51f5e761fd23b7f44ea7a81d75cac533b93725ba/src/render.rs) 调用 Blender 后台模式。[适配脚本](https://github.com/MinatoJT/WarThunder-Camo-Translator/blob/51f5e761fd23b7f44ea7a81d75cac533b93725ba/adapters/render_blender.py) 按槽和 UDIM 拆分材质、连接贴图，保存 FBX 和 BLEND。桥接层单独为这条路径准备 OpenGL 法线，兼容缺少 `ShaderNodeSeparateColor` 的旧版 Blender。

## 实测范围

用仓库中的合成色板验证了真实 OBJ/MTL 导入、工作台面板、双瓦片四通道、Camo CLI 0.6.0 和 Blender 后台导出。512 × 512 的 `swatch_c.dds` 在 (128, 256) 与 (384, 256) 的 RGB 分别为 (239, 68, 68) 和 (13, 148, 136)。材质 DDS 和 BLK 同时生成。重开 BLEND 后 8 个外部图像文件均存在。

该样例的两个面板不共用原 UV，不触发实际游戏模型的 Reused 分流。另外对三份现有绘制工程做过重放，88 张 PNG 的像素与输入一致，41 个同参数输出与正式 CLI 及面板的 SHA-256 对齐。一份旧报告缺少缩放记录，按 100% 重放。此结果只覆盖选定输入与参数，游戏内显示和其他模型还需单独验收。详见[运行与复测步骤](../examples/camo-translator/README.md)。
