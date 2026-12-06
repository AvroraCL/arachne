<div align="center">

<img src="workbench/console/public/arachne-icon.png" alt="Arachne" width="88" height="88">

# 阿拉克涅 · Arachne

*以几何为经纬，以图像为丝线，让机器学会编织。*

[![Source version 0.0.6](https://img.shields.io/badge/source-0.0.6-586575?style=flat-square&logo=github&logoColor=white)](package.json)
[![macOS on Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-333333?style=flat-square&logo=apple&logoColor=white)](WORKBENCH.zh-CN.md#apple-silicon-macos)
[![Windows x64](https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square)](WORKBENCH.zh-CN.md#windows-x64-开发环境)
[![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](WORKBENCH.zh-CN.md#从源码运行)
[![Rust 1.89+](https://img.shields.io/badge/Rust-1.89%2B-555555?style=flat-square&logo=rust&logoColor=white)](WORKBENCH.zh-CN.md#从源码运行)
[![GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-3D638C?style=flat-square)](LICENSE)

[English](README.en.md) · [使用手册](WORKBENCH.zh-CN.md) · [从源码启动](#从源码启动)

</div>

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

在这份工程里，外壳材质槽 `Housing` 有 49 个图层条目。改色命令找到指定的面漆层，从正式保存的工程里读回新值，同时核对其余涂装数据。如果另一位作者也在编辑，可以给写入加上 `--if-revision` 和刚查到的修订号。对方先保存了，命令会报冲突，设计师刚补的那一笔也就不会被一条过期指令盖掉。

![同一份 R17 工程输出的三张 UV 预览，从左到右是原面漆颜色、改后颜色和粗糙度。](docs/images/r17-repaint-channels.webp)

*左、中是面漆从深绿 `#205453` 改成棕色 `#824c32` 前后的颜色通道，右边是粗糙度。我们把同一材质槽改色前后的粗糙度各输出成一张 512 × 512 预览，两张图的每个像素都相同。*

要是反馈改成“让这层漆更亮一些”，操作就不同了。查询能看到粗糙度由贴图控制，直接写一个数值会被拒绝。此时可以回到工作台，看究竟是整片粉末漆该更光滑，还是只有被手经常碰到的部位该磨亮。打开同一工程的设计师可以定位到 Agent 改过的图层，在灯光下判断，或撤销这次改色。[CLI 安装说明](workbench/console/release-support/使用说明.md#终端操作材质) · [更多命令与返工示例](docs/cli-modeling.md)

## 打开作品看看

### Mavic 4 Pro，涂装完成后再改镜座

这件按公开照片估形的外观习作里，有两次修改来自不同地方。作者先在工作台把右侧云台轴盖缩到初版直径的 78%，沿盖边放了一枚白色和琥珀色的校准标记。后来从「Infinity · 镜组」机位看，主摄还可以再往里收，于是回到建模源稿，把镜座内缩量从 1.8 调到 2.5 个源稿单位，重新生成 GLB。

在原工程选「文件 → 更新工程模型」，工作台会在新模型上重放缩盖的步骤，标记沿用原来占据的 UV 区域。回到同一机位，看镜片前方多出来的内壁，再看侧盖标记与盖边的距离。撤销这次更新，镜座回到上一版，先前缩过的侧盖和标记还在。整机机位、灯光和机壳的粗糙度蒙版也随工程保留。

这条路适合保留物体层级、网格、材质槽、三角形索引和原 UV 的返工。重新拓扑或重排 UV 之后，旧标记该落在哪片新表面，需要另行处理。如果源稿和工作台改到了同一组绝对顶点，更新会指出冲突的物体。[精修工程 ZIP](examples/mavic-4-pro-studio.zip?raw=true) · [建模源稿、旧版与复现步骤](examples/mavic-4-pro-studio/README.md)

![Mavic 4 Pro 云台同机位返工对照，可观察镜座深度和侧盖标记](docs/images/mavic-4-pro-projection-update.webp)

**汐羽 04 海岸巡检机**从原创 SVG 轮廓挤出机壳和机臂。握持区被手套磨亮，散热盖边积了盐，检修口旁留着开盖的细划。打开工程，分别开关这三个材质层，比看一张成品图更容易分清每一层做了什么。[机盖特写](docs/images/tidewing-04-hatch.webp) · [轮廓 SVG](examples/tidewing-04.svg) · [可编辑工程 ZIP](examples/tidewing-04.zip?raw=true)

## 接下来想解决什么

R17 的漆色能单独替换，是因为作者把颜色、粗糙度和磨损分开做了。还有些决定只存在于作者脑子里，比如“校准标记要贴着盖边，开盖时拧松螺钉的手会蹭过这里”。以后若把盖板加宽，我们希望工程能记住哪些东西该跟着盖边走，哪些手绘痕迹该留在原处。如果设计师刚补过掉漆，Agent 又挪了标记，两份修改重叠的地方应当能单独拿出来看，由设计师决定。记录这些意图、沿依赖关系局部更新、合并两个人做的修改，都是接下来的研究题目。

怎么判断这值得做？拿两份相同的工程，让同一个模型按同一简报改镜座。查帮助、操作、失败重试和人工补救都计入成本。交回设计师时，再量镜片的位置、从原机位看标记是否拉伸，记录还要修多久才能交稿。如果很多作品都卡在同一步，就把这一步做成小工具，换一件资产再试。某个作者对这台云台的偏好可以随工程保存；能跨作品减少返工的做法，才值得大家一起维护。[设计理念与研究方向](docs/design-direction.zh-CN.md)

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
