# Arachne 社区插件快速入门

## 打开工作台

先完整解压便携包，再按需要选择入口。新工作区只默认启用 Camo Translator。其他 Blender 插件均未预装，视频编辑和内置智能体可在设置中按需开启。

| 入口 | 用途 |
|---|---|
| `Arachne.exe` | 打开工作台和 Camo Translator，支持社区 ZIP 和 AEP 扩展 |
| `bin\arachne.exe` | 命令行管理和执行任务 |
| `Arachne-MCP.cmd` | 供支持 stdio 的 Agent 连接 |

在「窗口 → 插件管理」点击「安装 ZIP」，选择 Arachne 社区插件包并启用。入口在视口侧栏的「视图」下方。开启「跟随智能体」可以观察相关工程的任务。上游 `.arcplugin` 的安装和授权位于「设置 → 插件与工具」。请先确认作者和来源，再信任本机程序。

## 连接 Agent

保持工作台运行，将 `Arachne-MCP.cmd` 的完整路径作为客户端的 stdio 命令。也可以从 PowerShell 在解压目录运行以下命令，启动无界面的工作台服务。

```powershell
.\bin\arachne.exe plugin serve --port 8872
```

在另一个终端用 `.\bin\arachne.exe plugin list` 查看插件。默认数据目录是 `%LOCALAPPDATA%\Arachne\Workbench\data`。使用自定义目录时，请让客户端和工作台指向相同的目录。独立的 Agent 可使用 `--agent-id`。需要导出文件时，传入 `--output-dir` 和已存在的目录。

默认四项工具涵盖查找、查询、执行与复验。要让 Agent 登记 Blender 模块，给 MCP 命令加 `--manage`。Agent 应先询问用户，获准后再从 Blender 官方站下载并校验 5.2.6 LTS 组件。下载约 406 MB，解压约 955 MB，同一数据目录可复用。独立发布的扩展按需单独下载。普通插件及 Camo 涂装导出不需要 Blender。原生插件仅支持适合后台执行的操作。

## 使用 Camo Translator

默认工作区在数据目录的 `camo-translator` 下。将现有项目放入 `projects\<项目名>`，包含 `Painter.fbx`、`prepare-report.json` 和 `project.json`。也可以在 `camo-translator\locations.json` 中指定外部工作区，格式例如 `{"workspace":"E:\\CamoWork"}`。更改路径后重启 Camo 入口。

在面板选择本地项目，导入静态绘制模型，再绑定相应纹理。旧工程缺少缩放信息时，请核对正式工程的比例。可按工程需要设置色彩补偿与去除贴纸。FBX 导入仅覆盖受支持的二进制 7.x 静态绘制网格。

## 继续阅读

[插件系统介绍](https://github.com/MinatoJT/arachne/blob/feat/modular-plugins/docs/plugins-overview.zh-CN.md)　[社区开发示例](https://github.com/MinatoJT/arachne/tree/feat/modular-plugins/examples/plugins)　[命令行与 MCP 指南](https://github.com/MinatoJT/arachne/blob/feat/modular-plugins/docs/community-plugins.zh-CN.md)　[Blender 兼容范围](https://github.com/MinatoJT/arachne/blob/feat/modular-plugins/docs/blender-native.zh-CN.md)
