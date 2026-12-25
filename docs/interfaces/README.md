# Arachne 接口基线与现状审查

**ARA-BASE-001　修订 1.0　2026-12-24　公开评审稿**

基准为 [AvroraCL/arachne 的 f5f94a6f](https://github.com/AvroraCL/arachne/commit/f5f94a6f4ed64bb1efff66158b6766100438b8c5)，工作台和包版本均为 0.4.0。本文按源码、已有指南和可复现测试整理。只覆盖下表所列的 15 组接口，未对全部私有函数、每个建模参数或所有平台逐项验收。

从下表找到要调用的接口，进入设计说明查看参数和返回值。要验证行为，可按同一编号查找测试。例如，插件任务对应 IF-09，测试见 TC-09。

## 1 文档入口

| 你要解决的问题 | 阅读顺序 |
|---|---|
| 准备提交改动 | [贡献指南](../../CONTRIBUTING.md) → [PR 模板](../../.github/pull_request_template.md) |
| 判断怎样才算满足需求 | [接口需求规格说明 IRS](requirements.zh-CN.md) → [检验条件与结果](verification.zh-CN.md) |
| 对接程序或排查冲突 | [接口设计说明 IDD](design.zh-CN.md) → [双向追踪表](design.zh-CN.md#4-需求的可追踪性) → 源码 |
| 检查过程证据是否充分 | [复测记录](verification.zh-CN.md) → PR 审查记录 |

## 2 接口索引

| 编号 | 边界 | 调用者最需要核对的内容 |
|---|---|---|
| IF-01 | [服务与 CLI](design.zh-CN.md#32-if-01-本机服务与-cli-身份) | 回环地址、数据目录锁、构建匹配 |
| IF-02 | [工程与导入](design.zh-CN.md#33-if-02-工程目录创建与导入) | 工程标识、按需读取、媒体类型与容量 |
| IF-03 | [编辑和历史](design.zh-CN.md#34-if-03-编辑与历史) | 旧修订拒绝、笔触重放、撤销与重做 |
| IF-04 | [事件和窗口](design.zh-CN.md#35-if-04-跟随事件与交互窗口) | 编辑游标、邀请与断线后的状态复查 |
| IF-05 | [工程任务](design.zh-CN.md#36-if-05-工程任务和文件交付) | 受理、完成、确认与预览校验 |
| IF-06 | [原生存储](design.zh-CN.md#37-if-06-原生工具和工程存储) | ABI 代际、帧长度与事务恢复 |
| IF-07 | [社区 ZIP](design.zh-CN.md#38-if-07-社区-zip-宿主) | 安装、启停、权限与 API 1/2 区别 |
| IF-08 | [AEP 1](design.zh-CN.md#39-if-08-aep-1-授权预览与提交) | 候选版本、授权、预览令牌与提交 |
| IF-09 | [插件任务](design.zh-CN.md#310-if-09-插件发现预检与任务) | 18 个动作、计划过期、幂等、终态与核验 |
| IF-10 | [MCP 网关](design.zh-CN.md#311-if-10-外部-mcp-网关) | 默认工具、显式开放的能力、文件交付 |
| IF-11 | [智能体](design.zh-CN.md#312-if-11-内置智能体与模型服务) | 密钥处理、事件序号、审批失效和回滚 |
| IF-12 | [载具涂装](design.zh-CN.md#313-if-12-载具涂装预检与交付) | 面板来源、修订、扫描、多车型报告 |
| IF-13 | [合成与媒体](design.zh-CN.md#314-if-13-动画合成与素材交换) | 媒体引用、格式版本、局部更新 |
| IF-14 | [桌面更新](design.zh-CN.md#315-if-14-桌面更新) | 待切换版本、健康确认与回退 |
| IF-15 | [可选适配器](design.zh-CN.md#316-if-15-可选适配器与模型写回) | Camo 环境、Blender 来源和写回确认 |

## 3 现状审查与处置

审查基线是上述上游提交。下表区分已有行为、本次文档修改和仍需补证的内容。编号用于后续 PR 引用。

| 审查项 | 现有证据与影响 | 本次处置与剩余问题 |
|---|---|---|
| F-01 查询字段容易取错 | [社区插件指南](../community-plugins.zh-CN.md)原来把两条查询和四个字段放在同一行。[分派器](../../workbench/console/plugins/agent/index.mjs)分别构造两种返回值 | **已修正文档。** `schema` 返回 `actions,receipt`。`capabilities` 返回 `host,catalog_id,plugins` 等。TC-09 核对了服务与 CLI |
| F-02 版本和权限含义交叉 | [插件宿主 v1 审核](../plugin-architecture.zh-CN.md)保留历史决策。[AEP](../extensions.zh-CN.md) 和 [ZIP](../community-plugins.zh-CN.md) 的安装与提交规则不同 | **已分列。** D-07 至 D-09 区分安装、授权、预览和写回。新功能应按 `host.capabilities` 检查，不能只比较应用版本 |
| F-03 受理、执行和验收不同 | [工程任务](../../workbench/console/jobs.mjs)可在 202 后继续运行。[插件调度](../../workbench/console/plugins/agent/jobs.mjs)允许已发布但核验失败，也允许无文件成功 | **已分列。** D-05、D-09 给出不同状态和恢复方式。普通 CLI 的回执继续依命令解析，没有推定全局幂等性 |
| F-04 接口之间的约束缺少统一索引 | 原有[智能体](../agent.zh-CN.md)、[载具流程](../war-thunder-livery-workflow.zh-CN.md)、[合成](../animation-composition.zh-CN.md)分别说明自己的入口。相同工程可能由不同调用方更新 | **已建立追踪表。** 从 SYS 到 R、IF、D、TC 可以反查。未枚举的私有子命令仍以该版本源代码为准 |
| F-05 提交时缺少验证信息 | 不同改动需要不同程度的验证 | [PR 模板](../../.github/pull_request_template.md)提示填写改动范围、复现步骤和未测项。小改动可简写 |
| F-06 有测试不等于实际环境已覆盖 | 模型服务有模拟测试，更新可用测试包验证。真实模型、不同发行配置和专业软件依赖另有前提 | **待补证。** 本轮环境、复测及未做项目详见[验证记录](verification.zh-CN.md)。后续变更按影响选择补验 |
| F-07 同一执行键在不同入口可接受的字符不同 | [任务引擎](../../workbench/console/plugins/agent/jobs.mjs)允许以点或短横线开头，[MCP 定义](../../examples/agent/plugin_mcp.py)的 `KEY` 要求首字符为字母、数字或下划线 | **已记录差异。** D-10 给出跨端通用写法。是否统一校验仍须考虑现有脚本，本次未修改运行时 |

### 一条易误判的调用链

用户要求通过 AEP 修改材质。先从 `plugin capabilities` 找到命令，读取 `preview_only` 与 `direct_command`。通用任务得到 `verified:true` 只说明预览产物通过校验。若 `project_changed:false`，仍须由有权限的直接调用带修订和适用的预览令牌提交，再读工程和历史确认。将此链路写成 PR 时，可引用 `SYS-04 → R-08b → D-08 → TC-08`。

## 4 文档来源

感谢 [MinatoJT](https://github.com/MinatoJT) 在 [#46](https://github.com/AvroraCL/arachne/pull/46) 中整理接口、实现位置和验证记录。下游使用时，请先核对实际构建对应的提交。

- 参考 forgeDoc 的[接口与数据契约](https://github.com/Xinyang-sxy/forgeDoc/blob/b6de281c30baabc969dc509e0871ab65c618f4f7/docs/04-接口与数据契约.md)、[过程证据审查](https://github.com/Xinyang-sxy/forgeDoc/blob/b6de281c30baabc969dc509e0871ab65c618f4f7/docs/development/gjb5000b-process-assessment.md)和[工作包验收记录](https://github.com/Xinyang-sxy/forgeDoc/blob/b6de281c30baabc969dc509e0871ab65c618f4f7/docs/development/wp-17-artifact.md)。保留基线、可复现证据与缺口分离的做法。项目协作直接使用 Git 和 GitHub PR，无需安装 forgeDoc。
