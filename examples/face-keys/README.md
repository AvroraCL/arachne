# 从表情采样生成分层角色关键帧

[下载可编辑工程 Kite.arcd](Kite.arcd?raw=true) · [查看原始采样](samples.json) · [查看 Rust 源码](src/main.rs)

![Kite 转头、眨眼、张嘴的七帧检查图](Kite.png)

Kite 是一个由九个部件组成的小机器人。37 帧动画里，第 13 帧闭眼，第 19 帧张嘴，第 25 帧单眼眨动。上图用[检查图脚本](../../docs/development.zh-CN.md#动画检查图)从导出的 PNG 序列抽取。

## 离线试用

在本目录运行以下命令。只需要 Rust 和 Cargo。首次构建需要下载依赖。

```sh
cargo run --locked -- samples.json keys
```

打开新建的 `keys` 文件夹即可检查四份普通的 `studio.keys` 参数。已有同名目录时会停止，重新运行请换个输出目录。示例不连接工作台，不访问摄像头，也不会写入工程。

## 接入自己的角色

复制 `samples.json`，替换以下内容。输入使用已经提取的角度和表情权重。请先将时间换算为工程里的整数帧号。

| 字段 | 含义 |
| --- | --- |
| `head` | 已绑定的头部骨骼 ID，用 `studio.timeline` 查询 |
| `leftEye`、`rightEye`、`mouth` | 三个独立网格物体的名称，用 `studio.objects` 查询。眼口部件需随头骨运动 |
| `frame` | 严格递增，落在工程时间轴内。保留原帧号，允许跳帧 |
| `pitch`、`roll`、`yaw` | 俯仰、侧倾、左右转头，单位为度，依次对应示例骨骼的 X、Y、Z 轴 |
| `blinkL`、`blinkR` | 各自从 0 睁眼过渡到 1 闭眼。完全闭眼时高度为原来的 `closedScale` 倍 |
| `jawOpen` | 从 0 闭嘴过渡到 1 张嘴。完全张嘴时高度为原来的 `openScale` 倍 |

本例以 Z 轴为高度，眼口沿自身原点缩放。嘴部用网格高度表现开合。使用局部骨轴、不同朝向或真实下颌骨时，请在 `Input::tracks` 中调整映射。每个关键帧包含完整的变换值，建议从没有同名轨道的工程副本开始。

## 在工作台验证

使用与 main 配套的 CLI 和工作台，按[插件说明](../../docs/extensions.zh-CN.md)安装并确认启用工作台工具示例 `studio`。下列命令假定 `arachne` 在 PATH 中。

如已有绑定角色，跳过下面两条命令。要从零复现 Kite，请在本目录创建**新工程**，将第二条命令的 ID 和 N 换成第一条返回的工程 ID 和修订号。`--from rig.json` 会替换整个动画，只在刚创建的示例工程上使用。

```sh
arachne studio run --new Kite --from model.json --json
arachne animation --project ID --from rig.json --if-revision N --json
```

先预览一条轨道，检查 `changes` 里的目标、帧号和数值。确认后把 N 和 TOKEN 换成本次预览返回的 `revision` 和 `previewToken`。

```sh
arachne plugin run studio.keys --project ID --from keys/001-head.json --preview --json
arachne plugin run studio.keys --project ID --from keys/001-head.json --if-revision N --if-preview TOKEN --json
```

对 `001-left-eye.json`、`001-right-eye.json`、`001-mouth.json` 分别重复预览和提交。超过 128 个采样时，按文件编号逐批处理。每个文件独立提交、独立撤销。工程变化时重新检查，遇到同帧已有关键帧时先在时间轴核对冲突。

```sh
arachne animation --project ID --frames 1:37 --json
arachne project undo --project ID --if-revision N --json
```

第一条只读采样。第二条仅在需要撤销最后一次写入时使用，N 取自最近一次提交。导出 PNG 后，可以用 `node scripts/frame-sheet.mjs --frames DIR --count 7 --output Kite.png` 在 `workbench/console` 生成上图的版式。

感谢 [@zdu881 提出的分层角色工作流](https://github.com/AvroraCL/arachne/issues/26)。

## English quick start

Open [Kite.arcd](Kite.arcd?raw=true) to inspect the finished animation. Run `cargo run --locked -- samples.json keys` in this folder to create editable requests offline. The converter maps pitch, roll and yaw in degrees to X, Y and Z and uses independent 0–1 blink and jaw samples to scale three mesh objects vertically. Adapt the axes and target names for your rig.

For a fresh test, use the two Kite setup commands above on a new project only. Importing the rig replaces its animation. Enable the [Studio example](../../docs/extensions.en.md) and preview each generated file separately. Verify the target and values, then supply that preview's revision and token to commit. Each file has at most 128 keys and its own undo entry.
