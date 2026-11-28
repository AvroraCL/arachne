# 第三方组件

- 二维材质噪声沿用 Blender 的梯度噪声与 fBM 约定。版权与 BSD 三条款许可随实现保留。[Rust 实现与声明](workbench/console/native-paint/material_noise.rs) · [Python 实现与声明](workbench/console/material_noise.py) · [上游源文件](https://github.com/blender/blender/blob/v4.5.0/source/blender/blenlib/intern/noise.cc)
- 文档使用 Compact ICC Profiles 提供的 sRGB、线性 sRGB、Display P3、DCI-P3、Adobe RGB 兼容、ProPhoto RGB、Rec.709 和 Rec.2020 配置，按 CC0 分发。[配置文件与许可](workbench/console/public/color-profiles/)
- Three.js、three-gpu-pathtracer、three-mesh-bvh、xatlas-web、Playwright 和 polygon-clipping 按各自 npm 包附带的许可证分发。polygon-clipping 的浏览器构建保留内嵌依赖的版权声明。
- Source Han Sans SC、Sarasa UI SC 和 IBM Plex Mono 遵循 SIL Open Font License 1.1，版权声明随字体保留。
- Mac 构建保留 Node.js、Python、NumPy、Pillow、fontTools 和 Chromium 随附的许可证与声明。
- Windows 桌面构建保留 Electron、Chromium、Python、NumPy、Pillow、fontTools 和内置 Blender 的许可。Blender 5.2.3 对应的源代码由 Blender 基金会提供。[源码归档](https://download.blender.org/source/blender-5.2.3.tar.xz)
- macOS 和从源码运行的浏览器工作台使用本机安装的 Blender。

绘制原生库和浏览器的图层拖动 WebAssembly 使用 Rust 运行库。[Rust 的 Apache-2.0 和 MIT 许可文本](workbench/console/release-support/licenses/)也随桌面包放在 `Resources/licenses`（macOS）或 `resources/licenses`（Windows）。
