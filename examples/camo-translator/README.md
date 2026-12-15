# Arachne × Camo Translator

在「窗口 → 纹理集 → UDIM → Camo Translator」导出多瓦片贴图。用同一目录的 Python 程序，或在支持 stdio 的 AI 助手里，检查贴图并调用 [Camo Translator 0.6 CLI](https://github.com/MinatoJT/WarThunder-Camo-Translator/releases/tag/v0.6) 生成自定义涂装。

适配 Arachne 0.2.5 和 Camo Translator CLI 0.6.x。工作台负责绘制，Camo 负责原 UV 重投影及材质打包。[架构图、源码索引及 Blender 对照](../../docs/architecture-camo.zh-CN.md) 说明了两者的分工。

- **本地直连** 可在面板选项目，校验贴图，再生成 DDS 和 BLK。Python 与 Camo 可执行文件都由本机配置指定。
- **文件交接** 可在普通工作台手选准备报告，下载 ZIP。下载本身无需 Python。也可将多个槽分批打包，在命令行或 MCP 一起发布。
- **MCP** 通过 stdio 提供 11 个工具，可从准备报告到模型导入，再到涂装或 Blender 模型导出。

## 先看示例

从本仓库根目录进入 `examples/camo-translator`，在 Windows PowerShell 中运行。使用 Python 3.12，示例目录需为空。

```powershell
py -3.12 -m venv .venv
$py = (Resolve-Path .\.venv\Scripts\python.exe).Path
& $py -m pip install -r requirements.txt
& $py example.py demo
$check = & $py bridge.py --settings demo/demo.json check Swatches swatches.zip | ConvertFrom-Json
& $py bridge.py --settings demo/demo.json png Swatches swatches.zip --check-id $check.check_id
```

示例用两块合成色板，不依赖游戏或 Camo CLI。查看 `demo/out/r7-*/png`，1001 应为红色，1002 应为青绿色。每块各有底色、金属度、粗糙度、法线。若要试用面板，可以在当前分支的工作台中导入 `demo/projects/Swatches/Painter.obj` 和配套 MTL，给两个瓦片分别设置底色，使用同目录准备报告。将新 ZIP 放到 `demo/inbox`，把上述命令中的 swatches.zip 换成实际文件名。

## 启动直连模式

使用本分支的源码工作台。新机器需准备 Node.js 24 或更高版本、Rust 及原生构建工具。在仓库根目录执行 `npm run setup:win` 安装工作台依赖并构建组件，确认工作台能启动。以下命令在 `examples/camo-translator` 内运行，`$py` 沿用上节的虚拟环境。

1. 从 `settings.example.json` 创建本机专用的 `settings.json`。`workspace` 指向 Camo 工作区，`cli` 指向 v0.6 的 `camo-translator-cli.exe`。若首次试用，可将 `workspace` 指向上节 `demo` 的绝对路径。`arachne_data` 与 `arachne_cli` 用于查询相同的工程列表，`arachne_port` 默认 8766。`game_root` 和 `blender` 分别供读取游戏资源和生成渲染模型使用。未使用的可选字段可删去。
2. 第一扇 PowerShell 窗口运行以下命令。服务只监听本机。`--open` 用默认浏览器打开工作台。按 Ctrl+C 关闭服务。

```powershell
& $py start_workbench.py --open
```

3. 在同一目录另开 PowerShell。使用 `camo_import` 或以下命令导入 `Painter.obj` 和 `Painter.mtl`，按返回的链接打开。每次导入会创建独立工程。已有同一工程时直接在「文件 → 打开工程」里打开。

```powershell
& .\.venv\Scripts\python.exe bridge.py import Swatches
```

4. 保留导入的 UV，先在纹理集内给 1001 与 1002 设置不同底色。打开「窗口 → 纹理集 → UDIM → Camo Translator」，本地项目选 `Swatches`。首次试验建议选 512 px。勾选四通道时，按绘制来源指定 OpenGL 或 DirectX。
5. 先点「校验并发送」。这里只将包送到本机 `inbox`。确认提示的共享图层和跳过的槽，再点「生成 DDS 和 BLK」。输出在 `out` 的新子目录。面板一次处理一个包，分批发布用下面的文件流程。需要更改选项时重新校验。

启动脚本为该进程设置 `ARACHNE_CAMO_PYTHON` 和 `ARACHNE_CAMO_SETTINGS`。本地路由只接受同源 POST，支持列出项目、读取必要的报告字段、接收 ZIP 校验及发布。没有新监听端口。普通启动默认只提供文件交接。

## 用文件交接已有项目

1. 将 `settings.example.json` 复制为 `settings.json`。修改工作区和可执行文件的绝对路径。请指定 `camo-translator-cli.exe`。仅模型提取、查询载具和准备模型需要 `game_root`，这些命令读取本地游戏资源。可选的 `arachne_cli` 仅用于查询工程。
2. 运行 `& $py bridge.py list` 初始化工作区。将**完整的** Camo 项目复制到 `projects/项目名` 下，保留 project.json、prepare-report.json 及绘制模型。也可以先整理 OBJ 的 Reused 对象，把 OBJ 放进 `sources`，通过 MCP 创建新项目。
3. 把该工程的 Painter.obj 和 Painter.mtl 导入 Arachne，保留 UV 和材质槽。不要重新展开。绘制后展开 UDIM，点击 Camo Translator，选择同一份 prepare-report.json。确认对应的纹理集。未初始化的副槽可先切换至对应纹理集进行编辑。未绑定游戏贴图的槽需先在 Camo 侧处理。
4. 默认只导出底色。可勾选四通道。没有独立覆盖的瓦片沿用 Arachne 的共享图层，面板对多瓦片的共享底色另行提示。单包上限 512 MiB，可分槽导出。多包必须来自同一工程、修订和通道组合，且不能重复选槽。保存或移动 ZIP 到工作区的 `inbox`。
5. 通过下列命令检查并导出。将 MyDesign 和 ZIP 名换成实际值。检查输出中的 skipped、shared_color 和 scale。需要合并多个包时，两条命令中按相同顺序列出包名。

```powershell
& $py bridge.py inspect MyDesign
$check = & $py bridge.py check MyDesign Camo-r7-s0.zip | ConvertFrom-Json
$check
& $py bridge.py export MyDesign Camo-r7-s0.zip --check-id $check.check_id --size 4096
```

每次输出至 `out` 下的新目录。png 保留转换后的贴图，skin 中是 DDS、BLK 和 export-report.json。receipt.json 记录输入、跳过的槽、缺失 UV2 和冲突像素数。不会改写原工程或游戏目录。需要只生成 PNG 时将 export 换成 png。

色彩补偿可选 `--color-adjustment full-v2` 或 `--color-adjustment a3-shadows`。`--remove-vehicle-decals` 只适用于支持对应遮罩的材质。`--camo-size` 单独指定 Camo 图尺寸。这些选项均由 v0.6 CLI 处理。

同一份检查结果可用于创建 Blender 和 FBX 模型。请先设置 `blender` 的绝对路径。保留整个输出目录，模型引用同级的 `png` 目录。报告中的 `missing` 和 `unused` 便于检查漏图，只有底色时缺少其他三个通道属于预期。

```powershell
& $py bridge.py render MyDesign Camo-r7-s0.zip --check-id $check.check_id
```

## 用作 MCP 服务

参考 `codex.example.toml`，用本机的虚拟环境 Python 和 camo_mcp.py 绝对路径配置客户端。默认读取脚本旁的 settings.json。可在 args 追加 --settings 和指定配置的绝对路径。请仅使用可信的本地项目和程序。

| 工具 | 用途 |
| --- | --- |
| camo_status | 核对 CLI 版本、可选组件路径和本机工作台端口 |
| camo_list、arachne_projects | 列出工作区文件或查询已登记的 Arachne 工程 |
| camo_vehicles、camo_extract | 按关键词查找载具或将原 UV1 美术模型提取到新 ZIP |
| camo_prepare、camo_inspect | 从已整理的 OBJ 新建项目或查看槽位、复用及 UV2 检查摘要 |
| camo_import | 将 Painter.obj 和 Painter.mtl 上传至已启动的本地工作台，返回工程链接 |
| camo_check、camo_export | 先校验，再传入同一组参数和 check_id 导出。png_only=true 可跳过 Camo CLI |
| camo_render | 复用校验结果，调用本机 Blender 后台模式生成两种渲染模型 |

可以向助手发出这样的请求。

> 检查 Swatches 的 swatches.zip。列出共享底色和跳过的槽。如果没有问题，只生成 PNG 并给我输出路径。

## 数据约定和边界

- ZIP 包含 manifest.json 和 s{槽索引}/{通道}.{UDIM}.png。清单记录 Arachne 工程 ID、修订、报告 SHA-256、源纹理集和目标材质槽。校验和可以发现输入变化，无法证明用户选对了模型或 UV 从未调整。
- `color` 转为 `Painter_槽名_BaseColor.1001.png` 等。金属度和粗糙度原样传递，最终打包由 Camo CLI 完成。默认假定输入为 OpenGL 法线，转 DirectX 时反转 G。已按 DirectX 绘制的瓦片，检查和导出都应指定 `--normal keep`。请在实际项目中核对凹凸方向和透明边缘。
- 只接受标准 8 位 PNG。每次最多 32 个包、合计 2 GiB 解压数据。按准备报告中的比例回写。面板不为未绑定的槽猜测游戏贴图，不自动重排 UV，也不处理 FBX 或 C4D 的导入。
- 桥接程序只将参数列表传给本机配置的可执行文件。提取和准备模型需要自行安装游戏。不随本示例提供游戏数据或第三方二进制文件。

## 安装其他插件

在「窗口 → 插件管理」中安装 ZIP，再核对来源、版本和权限，点击「启用」。第三方扩展可通过 [示例与 SDK 说明](../plugins/README.md) 调用工作台菜单或当前纹理集接口。每次运行都会创建独立 Worker。

Camo 随工作台源码注册，包含 [客户端](../../workbench/console/plugins/camo/main.mjs) 和 [可选的本地服务](../../workbench/console/plugins/camo/service.mjs)。内置插件可以停用，不能通过 ZIP 覆盖。若按钮不可见，请同时检查插件状态与工作台偏好中的「启用 Camo Translator」。直接调用 Camo 需使用配置过 Python 的源码工作台，普通打包版保留手动文件交接。独立 MCP 由客户端配置管理。

## 回归测试

在示例目录用 `python -m unittest discover -s tests -v` 运行 Python 测试。测试包括真实 stdio 握手、工具发现、校验和 PNG 输出。验证 DDS 调用参数时使用替代回执。

在 workbench/console 运行 `node --test tests/camo-bridge.test.mjs`。测试覆盖单通道与四通道、共享底色、额外瓦片、修订变化和取消操作，不要求游戏环境。

Windows desktop 工作流在 Chromium 中用模拟工程验证修订冲突、ZIP 下载和 PNG 像素。设置 `ARACHNE_CAMO_SMOKE=1` 与 `PYTHON` 后可在本地复现。下列附加测试使用真实 Camo CLI。测试工作台需要本机原生组件和 Playwright Chromium，也可以把 `ARACHNE_BROWSER` 设置为兼容 Chromium 的可执行文件路径。

```powershell
$cfg = Get-Content -Raw settings.json | ConvertFrom-Json
$env:ARACHNE_CAMO_PYTHON = $py
$env:ARACHNE_CAMO_CLI = $cfg.cli
$env:ARACHNE_CAMO_BLENDER = $cfg.blender
& $py -m unittest discover -s tests -v
node ../../workbench/console/tests/camo-live-integration.mjs
```

集成测试会创建独立工作区，用测试 OBJ、MTL 和两块色板检查真实导入、面板、旧修订拒绝、跨来源拒绝和最终 DDS 像素。设置 `ARACHNE_CAMO_BLENDER` 时，Python 测试还会通过 stdio 生成渲染模型。
