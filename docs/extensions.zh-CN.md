# Arachne 插件协议 AEP 1

[English](extensions.en.md) · 开发版，0.2.5 安装包尚不包含此功能。

## 先试批量调色

在源码的 `workbench/console` 目录编译原生工具并启动工作台。以下命令使用同一数据目录下的 `arachne`。先打开 [M-01](../examples/m01/M-01.arcd) 的副本。

```sh
npm run plugin:pack -- ../../examples/plugins/tint tint.arcplugin
arachne plugin install tint.arcplugin
```

在「设置 → 插件与工具」核对来源和权限，确认安装。选「窗口 → 批量调色」，选两层，预览颜色变化，再应用。一次撤销可恢复两层。命令行也能完成相同修改。

```sh
arachne plugin list --json
arachne plugin inspect tint --json
arachne plugin run tint.layers --project ID --json
arachne plugin run tint.apply --project ID --from args.json --preview --json
arachne plugin run tint.apply --project ID --from args.json --if-revision N --json
```

把 `ID` 换成工程 ID，`N` 换成预览返回的 `revision`。`args.json` 示例为 `{"slot":"Porcelain","layers":["实际图层ID"],"color":"#3274b6"}`。请用查询结果中的同一纹理集和可编辑的底色填充层。检查 `changes` 的前后值。修订冲突时重新读取和预览。`committed` 为真表示已提交到工作台，交付文件仍需保存。

## 安装和管理

- 可从本地文件、HTTPS 或 `github:作者/仓库/资源名` 安装。GitHub 简写取最新正式发布的同名文件。添加自建源后展开该源选择版本。源是 HTTPS 上的 JSON 数组，元素为 `{"id":"tint","name":"批量调色","version":"1.0.0","url":"https://example.org/tint.arcplugin","digest":"打包工具输出的64位十六进制摘要"}`。
- `plugin enable ID`、`disable`、`update`、`rollback` 和 `remove` 管理已装版本。更新重新读取原链接，本地文件请重新选择。安装、更新及卸载请求需在界面确认。保留一个回滚版本，回滚后锁定。卸载后清理不再引用的包。断线续传需要服务器支持范围请求和强 ETag。
- 权限与版本记录留在本机数据目录的 `.extensions`，不随工程分享。第三方签名显示公钥指纹，请通过作者独立渠道核对。签名只说明持有该密钥的人签过这份内容。安装本机程序需逐版本额外信任。**受信任程序能以你的系统账户访问文件和网络，预览只阻止宿主提交工程修改，无法限制外部程序自身的行为。**

### 插件异常时

- 下载中断可重试，工作台会核对续传位置和长度。已安装的包损坏或丢失时，重新选择内容和签名相同的原包，可以修复文件并保持原有启用状态、锁定和授权。
- 如果本机插件记录无法读取，工作台会暂停插件，仍可打开工程。前往「设置 → 插件与工具」，确认「备份并重建插件记录」。旧目录会保存在本机数据目录下的 `.extensions.backup-<编号>`。第三方插件需要重新安装并授权。

## 写插件

参考 [批量调色面板](../examples/plugins/tint) 和 [Python 色板统计](../examples/plugins/swatches)。`manifest.json` 的 `api` 为 1，`version` 为三段数字，`id` 用小写字母开头，可含数字和连字符。命令使用局部 ID，公开名为 `插件ID.命令ID`。`parameters` 的所有参数必填，类型支持 `string`、`number`、`boolean`、`color` 和 `array`。完整校验规则见 [Rust 实现](../workbench/console/native-paint/aep.rs)。

| 权限 | 能做什么 |
| --- | --- |
| `material.read` | `inspect` 读取材质槽与图层摘要 |
| `material.write` | 提交已有图层的底色、粗糙度、金属度、不透明度或可见性。`tint` 还需读取权限 |
| `texture.read` | 获取瓦片清单，按请求向受信任进程提供临时 PNG |
| `panel` | 指定单文件 `panel`，在隔离的 iframe 中绘制界面 |
| `process` | 通过 `executable` 运行外部进程，命令类型为 `rpc` |

默认用「窗口」菜单和自动表单。`toolbar`、`texture` 可增加工具栏和纹理集入口。`shortcut` 可填 `Mod+Alt+Shift+T`。自绘面板用宿主传入的 `event.ports[0]` 发送 `{command,args,preview,revision}`，只可调用本包声明的命令。首版 `host` 仅供随工作台校验的官方组件。

### 外部进程

使用当前平台的独立程序。Windows 用 `.exe`。Python 示例可在启动工作台前将 `ARACHNE_PLUGIN_PYTHON` 设为解释器绝对路径。每次调用运行一个进程，从标准输入读取一条 JSON-RPC 2.0 请求，标准输出只写一份带相同 `id` 的 JSON 回执。运行上限 120 秒，回执上限 4 MiB。

```jsonl
{"jsonrpc":"2.0","id":"123","method":"swatches.count","params":{"project":"ID","revision":7,"args":{},"preview":true,"slots":[]}}
{"jsonrpc":"2.0","id":"123","result":{"colors":{"#3274b6":2}}}
```

写入时返回 `result.edits` 数组，每项例如 `{"slot":"Porcelain","id":"图层ID","roughness":0.42,"visible":true}`。同一纹理集内每个图层只能出现一次，多个字段请写在同一项中。最多 128 项，通过 Rust 校验后一起预演或提交。纹理请求声明 `tiles` 数组参数，传入 `[{"slot":"Porcelain","tile":1001,"channel":"color"}]`。宿主用 Chromium 合成贴图，`params.tiles[].file` 指向临时工作目录中的 PNG，最多 32 张、共 512 MiB，调用结束清理。

### 打包和验证

打包命令最后可追加 Ed25519 私钥文件路径。输出为 UTF-8 JSON，`payload` 为包含 `manifest` 和 `files` 的 JSON 字符串，文件名为单层，内容为 Base64。`digest` 是该字符串原始 UTF-8 字节的 SHA-256。签名包另有 PEM 公钥 `key` 和对同一字节序列的 Base64 `signature`。单包上限 32 MiB。私钥放在包目录外。

本分支的 AEP 目录包含剪辑和可选智能体。设置 `ARACHNE_LEAN=1` 构建精简包，只保留目录清单。独立补装官方组件需要与当前构建摘要一致的签名包。剪辑移出的是编辑界面和合成模块，三维动画、编码与工程数据读写仍在核心。缺少剪辑时可以保留合成、另存工程。

在[社区插件目录](community-plugins.zh-CN.md)中，AEP 命令以 `aep.` 开头，统一计划只预览。原生提交、授权与回滚仍在 AEP 中完成。Camo 由独立的发行配置注册，详见[适配器说明](../examples/camo-translator/README.md)。

运行 `node --test tests/extensions.test.mjs`、`npm run verify:extensions`。设置好 Camo Python 后运行 `npm run verify:extensions-camo` 验证交接。完整 DDS 和 BLK 导出需配置实际转换器并运行 `node tests/camo-live-integration.mjs`。
