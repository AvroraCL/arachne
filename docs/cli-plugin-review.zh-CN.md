# 命令行规则对插件开放的影响

本文记录开发前的源码审查。各项问题的当前实现、用法和限制见[社区插件指南](./community-plugins.zh-CN.md)。

**结论**　安装和启停只需要插件目录与包格式。只读命令需要稳定的能力清单、输入范围和回执。允许第三方写入工程，还需定义版本冲突、重试、提交确认和撤销的规则。安装接口和命令行契约可以分步推进。

## 迁移到 694b531e 后

新上游已经提供 [AEP 1](extensions.zh-CN.md) 和原生命令。分支保留 AEP 的包身份、批准、回滚和修订检查，另用 `plugin schema`、`plugin capabilities`、`plugin describe` 暴露统一机器接口。`plugin plan` 绑定输入与修订，`plugin run --plan` 按执行键去重，`job verify` 再读产物，模型写回单独确认。原有非插件命令仍有各自的返回结构，不能假设全软件共用一套语义。

迁移测试还复现并修复了两个问题。原生命令的 `--from`、`--preview` 和 `--if-revision` 若与 `--plan` 混用，旧解析会静默忽略这些参数。现在直接返回 `usage`。Windows 规范化工作区路径带长路径前缀时，离线预览会把包内正斜杠当作文件名的一部分。现在先转换分隔符，再做受限拼接。实测副槽的 2048 像素预览、撤销、重做与贴图恢复均通过。

## 最初审查的范围

本页依据 [上游 8e1a0a84](https://github.com/AvroraCL/arachne/tree/8e1a0a840549fdc7505c368a39b2e7338ac8d28c) 的 Rust CLI 源码、Windows 0.2.5 发布包和独立克隆后重新编译的 Windows CLI 的执行结果。两套二进制都显示 0.2.5。以相同的参数执行 project list --default-output，旧版以 2 退出，新编译版成功。这也说明版本字符串不能单独用来决定能力。这些是独立核查的工程问题，不代表维护者对某个未来版本的承诺。

## 可复现的行为

使用独立数据目录打开自带的 M-01 工程，未对已有工程做写入。表中的命令省略 `--project ID` 和明确指定的 `--json`。从新打开的修订 0 开始。

| 操作 | 观察结果 | 插件需要注意 |
|---|---|---|
| `schema`、`plugin list` | 均以 2 退出，stderr 中为 `usage` | [命令分派](../workbench/console/native-paint/cli/main.rs#L101) 是固定枚举。没有面向第三方的命令登记和结构化参数清单。 |
| `--help`、`--version` | 即使带 `--json`，仍返回帮助文本和版本字符串 | `guide --json` 只把帮助文字放进 `guide` 字段。不能用自然语言帮助替代稳定的数据结构。 |
| `project open`、`project history`、`material inspect` | 首个返回 `project` 与 `revision`，历史返回两个栈，材质查询有 `objects`、`slots`。同时使用 `--brief` 时会裁剪字段 | 机器调用要区分命令和输出模式。[新版本的默认输出偏好](../workbench/console/native-paint/cli/main.rs#L866) 不等于命令协议版本。 |
| `project checkpoint` 不传修订号 | 退出 2，缺少参数 | checkpoint 要求显式修订。文字、撤销等操作允许省略，调用者无法依靠统一默认值保护上一次读取的状态。 |
| checkpoint、undo 或 text set 携带过期修订 | 退出 4，`code=conflict`，附当前版本 | 冲突保护有效。先重新读取并核对业务意图，避免自动改成最新版本重试。 |
| `text set` 新建相同文字两次，不传 `--layer-id` 或 `--if-revision` | 两次都成功，产生不同的图层 ID。修订 0 → 1 → 2，撤销记录增加两条 | 两次新增是有效的用户操作。但网络重试和有意重复没有统一的区别标识。 |
| 空历史 `project undo` | 返回 0，`steps=1`，`previousRevision=revision=0`，撤销记录仍为 0 | `steps` 反映请求数。[命令回执](../workbench/console/native-paint/cli/registered_scene.rs#L145) 未单列实际执行步数。空栈允许无操作成功。 |
| 有历史时撤销 | 旧修订被拒绝，传入 2 后撤销成功，修订变成 3，撤销和重做记录各一条 | 撤销会产生新修订。不能把撤销理解为版本号减一。 |
| 工作台未启动时 `image create` | 退出 1，`code=scene`，消息提示先启动服务 | 同类依赖有时使用 [service](../workbench/console/native-paint/cli/registered_scene.rs#L178)，有时由[场景错误转换](../workbench/console/native-paint/cli/main.rs#L366)处理，程序需要逐条命令区分。 |

## 最需要先解决的三件事

1. **写入能否安全重试。** [image stroke](../workbench/console/native-paint/cli/delivery_cli.rs#L343) 已按输入、工程、起始版本与批号产生稳定的请求标识。可以参考它为新增图层等写入提供调用方可复用的操作 ID、有效期和按 ID 查询结果的入口。缺少这些规则时，超时后应检查历史，不应直接重放。
2. **提交和验收需要分开。** [draw](../workbench/console/native-paint/cli/draw.rs#L433) 在提交后还会解析图层回执并执行验收。验收结果为 false 可退出 6，提交后的验收异常也可能进入[一般错误路径](../workbench/console/native-paint/cli/main.rs#L906)。插件不能从非零退出码推断工程没有变化。建议正式回执始终携带是否提交、前后修订、受影响对象及验收状态。
3. **每条命令需要可查询的执行条件。** 可从现有 Clap 枚举和事件类型生成一份带协议版本的能力清单，声明需要在线还是可离线、只读还是写入、要求哪些参数、是否能预览、能否撤销、怎样取消，以及失败时的结构化错误。这样插件不必解析中文提示或猜测当前机器的默认值。

以上是对原始 CLI 的审查建议。现有 API 1 ZIP 仍通过界面运行。API 2 通过清单声明命令，宿主控制参数、权限及返回结果。Camo 由可选适配器独立注册，普通 ZIP 无法调用它的本机程序。

## 验证与排错

- 仅检查安装状态时请求 `GET /api/plugins`，无需启动外部 CLI。
- 调试 Rust CLI 时同时记录程序来源、提交、命令、退出码、stdout 和 stderr。上游与已发布版本可能显示相同的 `0.2.5`，可用 `project list --default-output` 区分是否已包含本次新增选项。
- 使用全新测试目录并单独导入示例工程。重试前记下历史和目标图层 ID；异常后重新查询两个值。没有确认提交状态前，不要连续执行同一条新增命令。
