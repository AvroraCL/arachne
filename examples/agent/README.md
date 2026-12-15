# Arachne 的 MCP 入口与 Windows 社区便携包

[功能介绍](../../docs/plugins-overview.zh-CN.md)　[插件协议和 CLI](../../docs/community-plugins.zh-CN.md)　[原生模块](../../docs/blender-native.zh-CN.md)　[对照实验](../../docs/plugin-benchmark.zh-CN.md)

## 使用已构建的版本

- `Arachne.exe` 直接打开社区版工作台。新工作区唯一默认启用的插件是 Camo Translator。视频编辑和内置智能体可在设置中开启。现有启停选择会保留。
- `bin\arachne.exe` 是命令行程序。无界面工作可用 `.\bin\arachne.exe plugin serve --port 8872`。离线查询同样可以读取 Camo 命令定义，无需启动 Python 或创建 Camo 工程。临时排查发行配置时，给桌面或 CLI 进程设置 `ARACHNE_PLUGIN_PROFILE=0` 可跳过整个发行配置。
- `Arachne-MCP.cmd` 启动 stdio 网关，通过 CLI 访问同一数据目录。默认将 `ARACHNE_DATA_DIR` 设为 `%LOCALAPPDATA%\Arachne\Workbench\data`，显式设置时以指定的目录为准。不同客户端使用独立的 `--agent-id`。启动桌面或无界面服务后才可创建执行计划。
- 无需安装系统 Node、Python 或 Blender。Blender 的 Windows x64 运行组件须在 Agent 获准首次安装原生模块时联网获取。打包不收集用户插件、工程、账户、API 密钥或 Blender。

只接受可执行文件的 MCP 客户端可按下例配置。把 `E:\Apps\Arachne` 和 `E:\Studio` 改成实际路径。交付目录需要预先存在。不要把客户端的配置文件提交到仓库。

```json
{
  "mcpServers": {
    "arachne": {
      "command": "E:\\Apps\\Arachne\\resources\\runtime\\python\\python.exe",
      "args": [
        "-B", "-X", "utf8", "-u",
        "E:\\Apps\\Arachne\\resources\\workspace\\examples\\agent\\plugin_mcp.py",
        "--cli", "E:\\Apps\\Arachne\\bin\\arachne.exe",
        "--data-dir", "E:\\Studio\\data",
        "--agent-id", "studio",
        "--output-dir", "E:\\Studio\\delivery"
      ]
    }
  }
}
```

`--profile full` 为需要显式计划与轮询的自动化开放 17 个工具。`--manage` 添加 Blender 模块登记和启停管理，`--allow-apply` 添加经确认的模型写回。默认的 4 个工具已经覆盖查找、用法、执行、复验、取消与通知。网关将结果同时置于 `structuredContent` 与文本兼容字段，便于不同客户端读取。

## 从源码构建

构建机需要本项目的 Node 24、Rust、Windows x64 MSVC、WebAssembly 工具链和 Python 3.12 x64。普通工作台构建保持独立。以下示例从仓库根目录以 PowerShell 7 运行。`$assets` 放置经核对的 [CPython 3.12.10 嵌入式压缩包](https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip) 和 [Camo 0.6](https://github.com/MinatoJT/WarThunder-Camo-Translator/tree/51f5e761fd23b7f44ea7a81d75cac533b93725ba) 的 CLI 与许可证。将 `$crt` 指向构建机 Visual Studio 的 x64 可再发行运行库目录，其中需要 `vcruntime140.dll`、`vcruntime140_1.dll` 和 `msvcp140.dll`。

```powershell
$repo = (Get-Location).Path
$assets = 'E:\build-inputs'
$crt = Join-Path $env:VCToolsRedistDir 'x64\Microsoft.VC143.CRT'
$stage = Join-Path $env:TEMP ('arachne-' + [guid]::NewGuid())
py -3.12 -m venv .\examples\camo-translator\.venv
$python = "$repo\examples\camo-translator\.venv\Scripts\python.exe"
& $python -m pip install -r .\examples\camo-translator\requirements.txt
& $python .\examples\agent\stage_python.py $stage --archive "$assets\python-3.12.10-embed-amd64.zip"
$env:ARACHNE_PACKAGE_PYTHON = "$stage\runtime\python"
$env:ARACHNE_PACKAGE_MSVC = $crt
$env:ARACHNE_PACKAGE_CAMO_CLI = "$assets\camo-translator-cli.exe"
$env:ARACHNE_PACKAGE_CAMO_LICENSE = "$assets\LICENSE"
$env:ARACHNE_PACKAGE_PROFILE = "$repo\examples\agent\build-profile.mjs"
$env:ARACHNE_PACKAGE_OUTPUT_DIR = "$stage\output"
Set-Location .\workbench\console
npm ci
node scripts/package-windows.mjs
```

打包脚本沿用上游的 Electron、无头浏览器和原生工具流程。`stage_python.py` 校验嵌入包摘要，从构建虚拟环境按允许列表复制运行依赖，生成 `runtime.json`，并以隔离解释器检查导入。`build-profile.mjs` 只在构建阶段运行，发布后不能通过安装的 ZIP 指定配置脚本。Windows 社区包将 VC 运行库随使用它们的程序放置，沿用原工作台的动态数学库以保持像素结果可比。

## 检查

```powershell
Set-Location $repo
$env:ARACHNE_PYTHON_ARCHIVE = "$assets\python-3.12.10-embed-amd64.zip"
$env:ARACHNE_NODE = (Get-Command node.exe).Source
node --test examples/agent/build-profile.test.mjs
& $python -B -X utf8 -m unittest discover -s examples/agent -p 'test_*.py' -v
```

集成测试在源码工作台中查找原生 CLI。如仅有发行包，需要先按工作台开发步骤构建源码目录中的可执行文件。

构建后，在源码根目录运行下面的发行包验收。测试创建临时用户目录，以仅含 Windows 系统目录的 PATH 启动 CLI、无界面服务与实际的 MCP 启动脚本。它验证初始仅启用 Camo、停用状态持久化、手动安装通知，以及工程清单插件的导出和文件回读。测试不会下载 Blender。

```powershell
$bundle = (Get-ChildItem "$stage\output" -Directory -Filter 'Arachne *').FullName
& "$bundle\resources\runtime\python\python.exe" -B -X utf8 .\examples\agent\verify_release.py
```
