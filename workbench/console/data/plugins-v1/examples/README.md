# 从安装目录开始写插件

这里放着两份可直接打包的 API 2 源码。工作台只读取 `plugins-v1` 根目录中的安装记录，项目启动时不会安装或启用这里的示例。

| 模板 | 工作台入口 | 最小示例 |
|---|---|---|
| [project-count](./project-count/) | 工程命令 | 输入标题，读取工程数量，下载 count.json |
| [tile-color](./tile-color/) | 纹理导出 | 选中纹理集，输入 UDIM 编号，下载底色 PNG |

## 试跑

在源码目录 `workbench/console` 打开 PowerShell。以下命令使用该目录的 CLI，已安装 CLI 时也可直接使用 `arachne`。

```powershell
.\arachne.exe plugin pack .\data\plugins-v1\examples\project-count --output "$env:TEMP\project-count.zip"
.\arachne.exe plugin validate "$env:TEMP\project-count.zip"
.\arachne.exe plugin pack .\data\plugins-v1\examples\tile-color --output "$env:TEMP\tile-color.zip"
.\arachne.exe plugin validate "$env:TEMP\tile-color.zip"
```

在「窗口 → 插件管理」中选择「安装 ZIP」，选中刚打好的一个包并启用。到视口「视图」下方打开插件，填入参数后运行。纹理导出需要先打开带纹理集的工程。

## 写自己的插件

将选中的模板复制到自己的源码目录。修改 `plugin.json` 中的插件 ID、名称、权限与参数，再实现 `main.mjs` 中的 `run(api)`。工作台表单、CLI 和 MCP 共用同一份参数定义。不要直接改动上一层的安装记录。

[开发指南](../../../../../docs/community-plugins.zh-CN.md)说明了安装、执行、回读和重试流程。还可以查看[多命令示例](../../../../../examples/plugins/project-summary/)。
