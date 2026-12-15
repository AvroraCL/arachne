# 为 Arachne 开发社区插件

本分支在工作台上提供插件管理、侧栏入口、命令行和 stdio MCP。为普通扩展编写两个文件即可安装。打算接入已有工具时，先按运行环境选择扩展点。

![插件系统与工作台的边界](./community-plugins.svg)

| 需求 | 建议入口 | 执行环境和边界 |
|---|---|---|
| 按名称查找工程、生成交付清单 | `workspace.command` | 自包含 ZIP，通过 Worker 读取获准的清单副本 |
| 导出当前槽的涂装图像 | `texture.export` | Worker 获取瓦片元数据，按权限依次读取 PNG |
| 在导入模型上运行已有 Blender 操作符 | `blender.operator` | 按摘要登记的模块，由工作台管理的独立 Blender 进程执行。详见[原生模块](./blender-native.zh-CN.md) |
| 需要受控的命令行程序或原生文件格式 | 随发行配置注册可信适配器 | 在代码审查后由发行者加载。参考 [Camo 示例](./camo-agent.zh-CN.md)，其他插件无需引入该项目 |

## 跑通第一个 ZIP

以下示例面向 PowerShell 7。在仓库根目录开始，先构建本分支的 CLI，或将 `$cli` 改为便携包中的 `bin\arachne.exe`。为测试指定一个独立的数据目录，避免误操作日常工作区。若已有工作台在运行，直接使用它的数据目录并跳过启动步骤。

```powershell
$cli = (Resolve-Path .\workbench\console\arachne.exe).Path
$data = Join-Path $env:LOCALAPPDATA 'Arachne\CommunityLab'
& $cli --data-dir $data plugin serve --port 8872
```

`serve` 在前台运行，执行任务期间保持这个进程。另开终端，在同一仓库根目录执行下列命令。安装与启用是两个独立动作。示例从本仓库打包一个可审阅的插件，用户亲自操作 CLI 时使用 `--manual`，自动化调用省略这个标志。

```powershell
$cli = (Resolve-Path .\workbench\console\arachne.exe).Path
$data = Join-Path $env:LOCALAPPDATA 'Arachne\CommunityLab'
$zip = Join-Path $env:TEMP ("project-summary-" + [guid]::NewGuid() + ".zip")
& $cli --data-dir $data plugin pack .\examples\plugins\project-summary --output $zip
$check = & $cli --data-dir $data plugin validate $zip | ConvertFrom-Json
if (!$check.passed) { throw '请检查插件清单' }
$installed = & $cli --data-dir $data plugin install $zip --manual | ConvertFrom-Json
if ($installed.plugin.hash -ne $check.hash) { throw '安装前后摘要不一致' }
$id = $installed.plugin.id
& $cli --data-dir $data plugin source $id --if-hash $check.hash
& $cli --data-dir $data plugin enable $id --if-hash $check.hash
& $cli --data-dir $data plugin describe "$id.summary"
```

输入可以放在 UTF-8 文件中，也可以经标准输入传递。对同一次操作保存并复用执行键。若第一次未收到回执，先用该键查状态。

```powershell
$inputJson = @{params=@{title='交付清单'; format='JSON'; include_revision=$true}} | ConvertTo-Json -Compress
$plan = $inputJson | & $cli --data-dir $data plugin plan "$id.summary" --input - | ConvertFrom-Json
if (!$plan.passed) { throw $plan.error.message }
$key = "summary-" + [guid]::NewGuid()
$job = & $cli --data-dir $data plugin run --plan $plan.plan_id --key $key --wait | ConvertFrom-Json
if (!$job.terminal) { & $cli --data-dir $data job status --key $key }
$receipt = & $cli --data-dir $data job verify --key $key | ConvertFrom-Json
if (!$receipt.verified) { throw '请检查任务状态与产物' }
Get-Content (Join-Path $receipt.output_directory 'projects.json') -Raw -Encoding UTF8
```

同样的 ZIP 可在「窗口 → 插件管理」安装，启用后从视口侧栏「视图」下方打开。两条命令由同一份清单产生表单，既能导出全量清单，也能筛选工程。可从[完整示例](../examples/plugins/project-summary/)开始修改。另有[纹理导出](../examples/plugins/basecolor/)和[旧 API 的工程清单](../examples/plugins/project-list/)可供对照。

## 清单与入口

ZIP 的根目录只有 `plugin.json` 和 `main.mjs` 两个非空 UTF-8 文件，使用 Store 或 Deflate 压缩。清单最大 8 KiB，模块与 ZIP 各最大 1 MiB。请将依赖预先打成单一模块。`pack` 只读取指定的两个文件，拒绝覆盖现有目标。`validate` 检查包结构、权限和输入定义，既不会执行脚本，也不能证明代码正确或来源可信。

```json
{
  "id": "studio.inventory",
  "name": "工程统计",
  "version": "1.0.0",
  "api": 2,
  "point": "workspace.command",
  "permissions": ["projects.list", "download"],
  "commands": [{
    "id": "count",
    "description": "按名称统计工程并导出 JSON",
    "inputSchema": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "contains": {"type": "string", "description": "名称包含", "default": "", "maxLength": 60}
      }
    }
  }]
}
```

```javascript
async function run(api) {
  const query = api.params.contains.trim()
  const count = api.projects.filter(p => p.name.includes(query)).length
  const blob = new Blob([JSON.stringify({query, count})], {type: 'application/json'})
  return {message: '已统计 ' + count + ' 个工程', file: {name: 'count.json', blob}}
}
```

- `id` 以小写字母开头，最多 64 字符，允许小写字母、数字、点和连字符。`blender` 名称空间保留给桥接层。版本用三段十进制数字。新增 ID 与其他命令全名冲突时安装失败。
- `api: 1` 延续原来的单入口交互行为，`ui_only` 为真时只能从前端调用。迁移时把 `api` 改为 2，新增 1 至 16 条 `commands`，在 `run(api)` 中依据 `api.command` 和 `api.params` 分派。完整命令名为 `<插件 ID>.<命令 ID>`，例如 `studio.inventory.count`。
- 命令 ID 最长 48 字符，小写字母开头，后续允许小写字母、数字、下划线和连字符。命令说明最多 256 字符。根参数是对象，必须指定 `properties` 及 `additionalProperties: false`。对象最多 48 个属性，嵌套深度上限 5。可使用 `required`、标量默认值与枚举、数值范围、字符串长度和数组长度。字符串默认上限 4096，数组默认上限 512。宿主不会把字符串转换成数字。
- 原生表单处理标量、布尔值、枚举、默认值和多命令选择。数组与嵌套对象可从 CLI 或 MCP 传递。必填项缺失时应先取得真实输入，不能凭空生成客户指定的标题等业务值。
- `workspace.command` 申请 `projects.list` 后只拿到 `id`、`name` 和 `revision`。`texture.export` 的输入还须包含 `project`、`if_revision` 和 `slot`。运行时提供 `api.id`、`api.revision`、`api.slot` 与 `api.layout`。具有 `texture.read` 权限时，可依次调用 `await api.png(1001, 'color')` 读取当前槽的瓦片，每次任务最多 100 张。
- 可以只返回 `{message}`，也可以申请 `download` 权限交付一个文件。允许的后缀为 PNG、JSON、TXT，单文件上限 128 MiB。使用英文字母、数字、下划线或连字符开头的普通文件名。Worker 限时 60 秒。浏览器的隔离边界无法提供独立的系统级内存配额。
- 界面使用简短动作或结果。名称、按钮、操作提示不要用居中圆点连接文字，不显示版本、哈希、权限、执行计划或关于原工程是否改变的声明。将这些信息留在结构化回执。不要用 HTML 渲染来自 ZIP 的字符串。
