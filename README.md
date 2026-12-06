# 阿拉克涅 · Arachne

[English](README.en.md) · [使用手册](WORKBENCH.zh-CN.md) · [从源码启动](#从源码启动)

Arachne 是给设计师和 AI Agent 用的本地设计工作台。你可以在一个工程里改模型、做 PBR 材质、画二维贴图，再把模型转到光下检查。设计师用画布、视口和图层工作，Agent 可以从终端找到同一件作品里的部件和材质，改完交回设计师继续做。

![Arachne 材质工作区。视口里是深绿色的 R17 接线盒，右侧展开了挡盐网、积盐和开盖磨损的图层。](docs/images/r17-workbench.png)

*R17 潮位站接线盒，截自工作台。盖边露出的铝、压扣周围的碰伤和盖上的校准标签都还可以改。* [下载这份可编辑工程](examples/tide-station-r17.zip?raw=true)

## 一件作品，从造型到交付

- **改造型。** 从基础体或 SVG 轮廓起步，也可以导入已有的 GLB。在盖板上内插、向里挤出做凹槽，用阵列排好散热孔。孔数需要调整时，可以回到建模操作栈改参数。
- **做表面。** 外壳和卡扣可以各用一套材质图层。给漆面加粗糙度，把露底的金属限制在凸边，再用笔把过于整齐的磨损擦掉。填充层可以沿 UV 铺图，也可以用三平面投影绕过折角。
- **画图案。** 按需要的宽高建图像，把编号留在文字层，把色带和标志放在各自的图层。用选区和软蒙版修边，把图像绑定到材质通道，就能在模型上检查接缝，以后也能回来改字。
- **看成品，交源稿。** 存下整机和细节机位，检查单个贴图通道，输出 PNG 或场景线性的 OpenEXR。交付时可以导出 GLB 和 4K PBR 贴图，也可以给同事一份能重开、能改层的工程 ZIP。

## 为什么把这些工具放在一起

做一块检修盖，很自然会在 Blender 里修倒角，在 Substance 3D Painter 里画磨损，在 Photoshop 里排字。麻烦常出在最后一句反馈：“编号往左一点，盖边再收窄些。”这时得找回文字源稿，重新导贴图和网格，还得确认刚刚调好的磨痕落在原处。Arachne 优先把这种需要来回改的步骤放进同一份工程。

Agent 也会在交接处花时间。即使它会操作每个软件，也得先弄清哪个导出文件是最新版、哪个材质槽属于外壳、哪层控制高光。Arachne 的 Rust 命令行工具可以直接查这些对象，也可以创建和变换部件、修改材质。这些命令到底省了多少返工，要拿同一件作品来比。

### 试着只换面漆颜色

打开上面的 R17 示例。在材质区找到「01 · 深海绿粉末面漆」，可以直接点色块改色。装好 CLI 后，也可以让 Agent 对同一工程执行下面的命令。第一条查这一层及其可改的通道，第二条只改面漆颜色。

```sh
arachne material inspect --name "潮位站 R17 · 季检后的遥测接线盒" --layer "01 · 深海绿粉末面漆" --json
arachne material set --name "潮位站 R17 · 季检后的遥测接线盒" --layer "01 · 深海绿粉末面漆" --color "#824c32" --json
```

在示例副本里，面漆从 `#205453` 变成了 `#824c32`。CLI 从保存后的工程读回颜色，并核对了其他涂装数据。这层的粗糙度来自贴图，查询结果也会告诉你为什么不能直接填一个新数值。打开同一工程的工作台会显示改了哪一层，你可以定位过去、转动模型看漆面，或撤销这次修改。[CLI 安装说明](workbench/console/release-support/使用说明.md#终端操作材质) · [更多命令与返工示例](docs/cli-modeling.md)

## 打开作品看看

**Mavic 4 Pro 外观习作**按公开照片估形。值得近看的是三摄云台。把主摄凹槽加深后，回到原机位，比较镜片、消光内壁和面框之间的距离。工程保留了侧盖上的校准标记、机壳粗糙度蒙版和两个机位。更新外部 GLB 时，物体层级、网格、材质槽、三角形索引和原 UV 要能对上。[精修工程 ZIP](examples/mavic-4-pro-studio.zip?raw=true) · [建模源稿与返工步骤](examples/mavic-4-pro-studio/README.md)

![Mavic 4 Pro 云台同机位返工对照，可观察镜座深度和侧盖标记](docs/images/mavic-4-pro-projection-update.webp)

**汐羽 04 海岸巡检机**从原创 SVG 轮廓挤出机壳和机臂。握持区被手套磨亮，散热盖边积了盐，检修口旁留着开盖的细划。打开工程，分别开关这三个材质层，比看一张成品图更容易分清每一层做了什么。[机盖特写](docs/images/tidewing-04-hatch.webp) · [轮廓 SVG](examples/tidewing-04.svg) · [可编辑工程 ZIP](examples/tidewing-04.zip?raw=true)

## 接下来想解决什么

现在，图像与材质通道之间的引用、可编辑的建模步骤和带修订检查的 CLI 写入，已经能帮作者做局部返工。往后我们想让工程也记住“为什么这样做”。比如“换拉花颜色，但保留跨过色带的那道划痕”。如果设计师和 Agent 同时改了那块表面，作者应该能看见两份修改在哪里相遇，再决定怎么合在一起。

另一个问题来自制作本身。一个人反复在不同机壳上校正贴花，也许值得把这几步做成工具。它是否好用，要看下一个作者拿到另一件资产，能不能用更少的返工交出同样好的成品。[设计理念与研究方向](docs/design-direction.zh-CN.md)

*以几何为经纬，以图像为丝线，让机器学会编织。*

## 从源码启动

当前源码版本为 **0.0.6**，仍在开发中。桌面端面向 Apple Silicon Mac 和 Windows x64，浏览器版连接本机服务。GitHub Releases 目前没有公开安装包，可下载源码或自行构建桌面版。[源码 ZIP](https://github.com/AvroraCL/arachne/archive/refs/heads/main.zip) · [Mac 打包说明](WORKBENCH.zh-CN.md#构建-mac-应用) · [Windows 打包说明](WORKBENCH.zh-CN.md#windows-x64-桌面版)

在仓库根目录执行。**Apple Silicon Mac** 需要 macOS 14 或更新版本、Node.js 24、当前稳定版 Rust（含 Cargo）和 Xcode Command Line Tools。

```sh
npm --prefix workbench/console ci
cargo run --locked --quiet --manifest-path workbench/console/native-paint/build-tools/Cargo.toml -- native
npm start
```

**Windows x64** 安装 Node.js 24、稳定版 Rust 的 MSVC 工具链及 Visual Studio C++ 生成工具，然后在 PowerShell 运行以下命令。

```powershell
npm.cmd run setup:win
npm.cmd run start:win
```

打开[本机工作台](http://127.0.0.1:8766/)，选「文件 → 打开涂装 ZIP」，直接选下载好的示例 ZIP。用源码版跑上面的 CLI 示例时，在仓库根目录用 `workbench/console/arachne`（Windows 为 `.\workbench\console\arachne.exe`），两条命令都加上 `--data-dir workbench/console/data`。需要正式出图时，先运行 `npm --prefix workbench/console exec -- playwright-core install --only-shell chromium`。

## 参与项目

如果制作中有一步特别费劲，欢迎带一份可公开的小工程或前后对照图来提 Issue。写清想改哪里、哪些部分需要保留，以及在哪一步遇到了问题。也欢迎提交修复、示例或文档改进。[反馈问题](https://github.com/AvroraCL/arachne/issues) · [提交改动](https://github.com/AvroraCL/arachne/pulls)

Arachne 自有源码采用 GPL-3.0-only。随附的开源组件和字体保留各自许可。[许可证](LICENSE) · [第三方声明](THIRD_PARTY.md)
