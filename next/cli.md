# AI 协作与命令行

让智能体先读工程，再明确允许修改的图层和通道。下面的例子只修改 R17 面漆的颜色，粗糙度、磨损和丝印都要保留。

## 安装 CLI

- Mac 将应用移入「应用程序」，在解压后的发布包目录运行 `sh install-cli.sh`。
- Windows 在安装目录打开 PowerShell，运行 `.\Install-CLI.ps1`，再重新打开终端。

执行 `arachne --help` 确认终端能找到工具。打开 [R17 副本](r17.md)，保存当前工程。在「文件 → 工程详情」找到工程 ID。以下命令中的 `PROJECT_ID` 与 `REVISION` 都需要替换为实际值。

## 查询后写入

先查询目标图层。核对回执中的 `project`、`revision` 和 `slots`。只有 `editability.color.editable` 为真、没有写入阻碍时，才继续操作。

```sh
arachne material inspect --project PROJECT_ID --slot Housing --layer "01 · 深海绿粉末面漆" --json
```

把下一条命令中的 `REVISION` 换成刚读到的修订号。`--if-revision` 可以拦截已经过期的修改。

```sh
arachne material set --project PROJECT_ID --slot Housing --layer "01 · 深海绿粉末面漆" --color "#824c32" --if-revision REVISION --json
```

## 验证与撤销

检查 `before`、`after` 和 `changes`，再次运行查询。确认只有 `values.color` 改变，颜色回读为 `#824c32`。如果已经是目标颜色，无需再次写入。

收到 `conflict` 时停止，重新读取并核对其他人的修改。`driven_channel` 表示参数受其他输入驱动。要恢复上一步，先检查历史，确认最后一步属于本次任务，再用当前修订号撤销。

```sh
arachne --project PROJECT_ID project history --json
```

```sh
arachne --project PROJECT_ID project undo --if-revision REVISION --json
```

撤销与重做会更新工作副本。回到工作台检查后，按 `Ctrl / ⌘ + S` 保存。

## 给智能体的资料

[结构化操作说明](operations.json) 提供参数、前置条件、命令、验证字段和失败处理。[纯文本目录](llms.txt) 指向当前版本的 Markdown 原文。更多示例见[建模 CLI 参考](https://github.com/AvroraCL/arachne/blob/main/docs/cli-modeling.md)。
