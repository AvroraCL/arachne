# 用命令行从 Arachne 工程生成 Camo 涂装

`camo.export` 读取指定修订的纹理，检查 Camo 准备报告，生成 PNG、DDS、BLK 和回执。流程使用本机工作台服务和无头浏览器，无需手工打开网页、操作面板或打包。原工程、游戏目录和 Camo 项目保持只读。

## Windows 社区便携包

用 `Arachne-Camo.cmd` 启动可选配置。普通 `Arachne.exe` 不注册 Camo。使用 CLI 时，设置 `$env:ARACHNE_PLUGIN_PROFILE = '1'`，在便携包目录运行 `.\bin\arachne.exe --data-dir $data plugin serve --port 8872`。服务启动后，其他终端使用相同的 `--data-dir` 即可。`$data` 是工作台数据目录，日常桌面默认在 `%LOCALAPPDATA%\Arachne\Workbench\data`。

默认 Camo 工作区为 `<data>\camo-translator`。若已有正式工程，可在这个目录的 `locations.json` 中指定 `workspace` 和可选的 `game_root` 绝对路径，然后重启服务。不要手改自动生成的 `runtime-settings.json`。插件使用包内的 Python 和 Camo CLI。静态 Painter FBX 读取、色彩补偿、去除贴纸及涂装导出无需 bpy。此处的 FBX 入口面向带 UV 的二进制 7.x 静态三角面和四边面网格，不能往返骨骼、动画或任意变换栈。单独请求 Blender 场景渲染时另需渲染环境。

## 启动服务

按照 [Camo 本地配置](../examples/camo-translator/README.md#启动直连模式) 准备当前分支的工作台、Python 虚拟环境和 Camo Translator CLI 0.6.x。确认 `settings.json` 中的 `arachne_cli` 指向带有 `plugin` 和 `job` 子命令的可执行文件，`arachne_data` 指向绘制工程所在的数据目录。Camo 工作区的 `projects/<项目名>/` 应有配套的 `project.json` 和 `prepare-report.json`。

在仓库的 `examples/camo-translator` 目录执行以下命令，保持该终端运行。

```powershell
& .\.venv\Scripts\python.exe .\start_workbench.py --settings .\settings.json
```

在同一目录另开 PowerShell，读取工程和命令信息。

```powershell
$cfg = Get-Content -Raw -Encoding UTF8 .\settings.json | ConvertFrom-Json
$cli = $cfg.arachne_cli
$data = $cfg.arachne_data
& $cli --data-dir $data project list --json
& $cli --data-dir $data plugin list --json
& $cli --data-dir $data plugin describe camo.export --json
```

仅专用启动器注册 Camo。它为本次进程配置 `ARACHNE_CAMO_PYTHON` 和 `ARACHNE_CAMO_SETTINGS`。如果清单显示插件已停用，核对插件摘要后使用 `plugin enable camo --if-hash <完整摘要>`。任务输入无法另选脚本、可执行文件、项目路径或输出路径。

## 计划与执行

将下例保存为 UTF-8 编码的 `job.json`。按实际工程替换 ID、修订号、Camo 文件夹名和材质槽名。导入 FBX 与绑定贴图是两个独立步骤，导出读取的是该修订已经保存的绑定。单独放在 `Painter PNG` 目录中的文件不会自动用作输入。

```json
{
  "project": "demo-project",
  "if_revision": 5,
  "camo_project": "L2A8 Front armor fix",
  "materials": ["Body", "Turret", "MG", "Gun"],
  "channels": ["color", "metallic", "roughness", "normal"],
  "normal": "keep",
  "size": 4096,
  "camo_size": 4096,
  "legacy_scale": 100,
  "color_adjustment": "a3-shadows",
  "remove_vehicle_decals": true
}
```

```powershell
$plan = & $cli --data-dir $data plugin plan camo.export --input .\job.json --json | ConvertFrom-Json
if (-not $plan.plan_id) { throw ($plan | ConvertTo-Json -Depth 8) }
$plan.summary | ConvertTo-Json -Depth 8
$key = 'front-armor-r5-export-01'
$job = & $cli --data-dir $data plugin run --plan $plan.plan_id --key $key --wait --json | ConvertFrom-Json
$job | ConvertTo-Json -Depth 8
```

计划列出每个材质槽的源尺寸和 UDIM、跳过的槽、共享图层用途、缩放档位、PNG 数量、预计文件数和相对输出位置。额外的伪装贴图取决于重投影结果，最终数量以 `result.skin_count` 为准。计划绑定修订、贴图来源、参数、准备报告、Camo 工程和转换程序摘要。任一项变化时重新计划。

同一次导出始终使用同一个执行键。若等待超时或终端断开，先查实际状态。只有首次发起一项不同的任务时才换键。

```powershell
& $cli --data-dir $data job status --key $key --json
& $cli --data-dir $data job verify --key $key --json
```

任务仍在运行时可执行 `job cancel --key <执行键>`。适配器会停止本次启动的 Camo 子进程，宿主清理尚未发布的目录。已发布的结果可用 `job verify` 重新读取并核对摘要。

## 输入约束

| 字段 | 含义 |
| --- | --- |
| `project`、`if_revision` | 必填。工作台工程 ID 和非负整数修订号。 |
| `camo_project`、`materials` | 必填。单个 Camo 项目文件夹名和非空材质槽名数组。槽名需和 Arachne 纹理集、准备报告完全一致，共用同一游戏贴图的槽需一起选择。 |
| `channels` | 默认仅 `["color"]`。四通道使用示例中的固定顺序。 |
| `normal` | 默认 `keep`，适用于 DirectX。OpenGL 法线使用 `flip-green`，只翻转法线的绿色通道。 |
| `size`、`camo_size` | 输出边长支持 512、1024、2048、4096、8192。默认 4096，省略或设为 `null` 的 `camo_size` 沿用 `size`。 |
| `legacy_scale` | 仅报告缺少缩放时必填，按原工程档位提供，不能推测。已有档位时删除该字段。 |
| `color_adjustment` | `null`、`a3-shadows` 或 `full-v2`，默认关闭。 |
| `remove_vehicle_decals` | 默认 `false`。开启时需要相应材质支持去贴纸。 |
| `allow_shared_layers` | 默认 `false`。只有确认缺少独立绑定的瓦片应沿用该材质槽的图层时，才显式设为 `true`。 |

- 同尺寸的绑定 PNG 直接读原始字节，校验 SHA-256。缺失、损坏或尺寸与纹理集不一致的已绑定资源会阻止发布。纯色瓦片按绑定色生成。单个交接包上限为 512 MiB。
- 缺少绑定时默认返回 `shared_layers_required`。显式允许后，同一材质槽的缺图瓦片共用对应通道的结果。512 至 4096 像素使用工作台原生 PBR 帧和分块缩小算法，8192 像素调用工作台的 8K 通道导出。计划和回执中的 `shared` 列出每一处复用的材质槽、UDIM 和通道。
- `missing_legacy_scale` 表示需要补充旧报告档位。`unexpected_legacy_scale` 表示报告已经记载档位。`revision_mismatch` 或 `plan_changed` 表示需要核对变更并重新生成计划。

## 核对结果

成功后从 `output_directory` 取得本次独立目录。临时 ZIP 和中间文件只存在于宿主分配的暂存目录。工作区的 `inbox`、`out` 和游戏目录不会接收新文件。

- `png/` 保留交给 Camo 的贴图，`normal: keep` 时原始绑定 PNG 逐字节保留。
- `skin/` 包含 DDS、BLK 和 `export-report.json`。适配器检查实际文件清单、材质槽、导出参数及 DDS 文件头和尺寸。
- `receipt.json` 记录原始 PNG 摘要、参数、`check_id`、跳过的槽、共享通道和 UV 统计。宿主回执的 `artifacts` 记录每个最终文件的相对路径、大小及 SHA-256。

若已有独立基准，在计划命令中增加 `--expected .\expected.json`。该文件是相对路径到小写 SHA-256 的映射。下例从独立的涂装基准文件夹生成清单。

```powershell
$expected = @{}
Get-ChildItem -File .\reference\skin | ForEach-Object {
    $expected['skin/' + $_.Name] = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant()
}
$expected | ConvertTo-Json | Set-Content -Encoding UTF8 .\expected.json
```

`artifacts_published` 表示文件是否已经发布，`verified` 表示是否通过验收。若出现 `verification_failed`，查看 `verification.mismatches` 和已发布的实际文件，再决定是否调整输入。没有独立基准时，重新核验只能证明产物与记录的清单和摘要一致。

## 开发验证

在仓库根目录运行下列命令。设置两个进程环境变量后，Node 集成用例会调用本机 Camo CLI，对两块合成色板验证单通道、四通道、法线翻转、共享图层、取消和修订变化。测试不需要游戏数据。

```powershell
$env:ARACHNE_CAMO_PYTHON = (Resolve-Path .\examples\camo-translator\.venv\Scripts\python.exe).Path
$env:ARACHNE_CAMO_CLI = (Get-Content -Raw -Encoding UTF8 .\examples\camo-translator\settings.json | ConvertFrom-Json).cli
node --test workbench/console/tests/camo-agent.test.mjs
& $env:ARACHNE_CAMO_PYTHON -m unittest discover -s examples/camo-translator/tests
```
