# Arachne Agent 与原生插件实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 允许用户在原有侧栏操作插件，允许 Agent 完全经 CLI 发现、计划、执行、取消、核验任务。
**Architecture:** 沿用工作台数据锁、原生 CLI、本机路由和跟随事件。ZIP 使用 Worker，可信模块使用固定适配器，Blender 由本机后台进程运行。
**Tech Stack:** Node 24 / Rust / Python / Blender / Chromium
**Spec:** 2026-12-15 用户审核稿 Arachne-Agent-Design.html 及同日追加的 UI、原生插件兼容性和提示语要求。

## Global Constraints
- 纯本机默认设置，旧 ZIP、旧工作区和 Camo 可选启动均保留。不得自动下载第三方插件。
- 用户可见的管理页面只显示名称与启停，保留安装、关闭。无中点分隔符，使用两种字号和同一字重。技术信息通过机器接口返回。
- 原工程默认只读。写回需要明确的确认、预期修订和宿主事务。

## Review Focus
- 模型、配置或插件在计划后发生变化，提交前必须发现。
- 用户在首次 CLI 调用前打开管理器，不能影响一次性提示。
- 重启、取消或回执丢失后按执行键取回实际状态，不能重放副作用。
- ZIP 无法借助新命令或 Blender 取得系统路径或本机执行权限。
- UI 暂停跟随、切换工程或连续同修订导出时仍保持正确对应关系。

## Tasks
1. [x] 在 tests/plugin-ui-integration.mjs 添加颜色、控件、字号及点击测试，执行 node tests/plugin-ui-integration.mjs，记录旧版失败。修改 public/plugin-manager.*、侧栏和扩展点适配，再验真实页面截图及操作。
2. [x] 在 tests/plugin-agent.test.mjs 验证首次提示、多实例、失效计划、相同执行键与另一输入冲突、进程重启、取消和验收失败。实现 plugins/agent/ 的 createAgent、持久目录和调度，测试无数据越界。
3. [x] 在 tests/plugin-cli-integration.mjs 测试真实命令。新增 native-paint/cli/plugin_cli.rs、工作台路由、跟随事件、MCP 适配。期望 list 与 describe、plan、run、status、cancel、verify 在 JSON 下可复跑。
4. [x] examples/camo-translator/plugin/agent.mjs 无界面导出，使用工程快照，检验真实 Denia 的 88 个 PNG 和 41 个 CLI 输出。
5. [x] plugins/blender/ 受信任的 Blender 适配和操作符参数校验。用本机多个原生插件验证真实几何或场景变化、失败、超时与保护用户数据。生成单独结果，显式写回走宿主工程历史。
6. [x] 组合测试、复核源文件与审查差异，执行完整工作台及插件测试，记录结果，更新功能分支和本机启动入口。
