# 第三方组件

- [接口文档阅读器样例](examples/interface-reader/README.md)使用 Camo Translator 0.6.0 的等高线图和移植的桌面主题（[MIT](examples/interface-reader/assets/LICENSE.txt)）。字库为 [Noto Sans CJK SC](examples/interface-reader/assets/fonts/OFL.txt)、[Ubuntu Light](examples/interface-reader/assets/fonts/UFL.txt) 和 [Hack Regular](examples/interface-reader/assets/fonts/Hack-Regular.txt)，各自的许可随样例保留。

- 本机工程管理使用 [trash](https://github.com/Byron/trash-rs) 5.4.2 调用系统回收站。[MIT 许可](workbench/console/public/trash-LICENSE.txt)

- 接缝比色使用 [palette](https://github.com/Ogeon/palette)，DDS 回读使用 [dds](https://github.com/image-rs/image-dds)。可选的编号 OCR 插件使用 [Ocrs](https://github.com/robertknight/ocrs) 和 [RTen](https://github.com/robertknight/rten)。以上 Rust 库采用 MIT 或 Apache-2.0 双许可。[识别模型及说明](https://huggingface.co/robertknight/ocrs)由用户另行获取，未打包分发。

- 正式出图可选用 [Intel Open Image Denoise 2.5.1](https://github.com/RenderKit/oidn/releases/tag/v2.5.1)，采用 Apache-2.0 许可。安装时一并保留官方包中的许可和第三方声明，位于 `oidn/doc`。
- 视口和动画使用 [oidn-webgpu](https://github.com/pissang/oidn-webgpu)（MIT）及其打包的 @petamoriken/float16（MIT）。[HDR 权重](https://github.com/pissang/oidn-webgpu/blob/main/weights/rt_hdr.tza) 和 [底色与法线辅助降噪权重](https://github.com/pissang/oidn-webgpu/blob/main/weights/rt_hdr_alb_nrm.tza) 以 [Apache-2.0](workbench/console/public/oidn-weights-LICENSE.txt) 分发。

- 二维材质噪声沿用 Blender 的梯度噪声与 fBM 约定。版权与 BSD 三条款许可随实现保留。[Rust 实现与声明](workbench/console/native-paint/material_noise.rs) · [上游源文件](https://github.com/blender/blender/blob/v4.5.0/source/blender/blenlib/intern/noise.cc)
- 文档使用 Compact ICC Profiles 提供的 sRGB、线性 sRGB、Display P3、DCI-P3、Adobe RGB 兼容、ProPhoto RGB、Rec.709 和 Rec.2020 配置，按 CC0 分发。[配置文件与许可](workbench/console/public/color-profiles/)
- Three.js、three-gpu-pathtracer、three-mesh-bvh、xatlas-web和 Playwright 按各自 npm 包附带的许可证分发。
- 原生基础几何模板和 SVG 挤出、倒角沿用 Three.js 0.180.0 的网格布局。SVG 网格的三角剖分使用 Rust 的 Earcut。[Earcut 与 num-traits 许可](workbench/console/public/svg-profile-LICENSE.txt)随工作台分发。Three.js 的 MIT 许可见下文。
- Source Han Sans SC、Sarasa UI SC 和 IBM Plex Mono 遵循 SIL Open Font License 1.1，版权声明随字体保留。
- MMD 导入使用 Yohawing 的 [mmd-anim](https://github.com/yohawing/mmd-anim) 0.5.8、[Bullet Physics](https://github.com/bulletphysics/bullet3)、glam 和 image 等组件。[随附许可](workbench/console/release-support/licenses/Rust-MMD-LICENSES.txt)。外部回归模型、动作与配乐不随软件分发。
- Mac 构建保留 Node.js 和 Chromium 随附的许可证与声明。
- Windows 桌面构建随附 Electron 与 Chromium 的许可。
- 默认启动图中的雕像由阿拉克涅渲染，模型取自丹麦国家美术馆（SMK）对米开朗基罗《垂死的奴隶》石膏翻模的[公有领域扫描，馆藏号 KAS87](https://commons.wikimedia.org/wiki/File:Michelangelo_Buonarroti,_Den_d%C3%B8ende_slave,_,_KAS87,_Statens_Museum_for_Kunst,_3D_model.stl)。

绘制原生库和浏览器的图层拖动 WebAssembly 使用 Rust 运行库。[Rust 的 Apache-2.0 和 MIT 许可文本](workbench/console/release-support/licenses/)也随桌面包放在 `Resources/licenses`（macOS）或 `resources/licenses`（Windows）。

绘制区 PNG 编码和选区灰度 PNG 读取使用 Rust 的 `png` 和 `zlib-rs` 实现。二维 OpenEXR 导出使用 `zlib-rs` 压缩扫描线。模型登记的 NPZ 缓存和工程 ZIP 读写使用 Rust 的 `zip` 与 `zlib-rs`，工程归档和恢复的 SHA-256 由 RustCrypto `sha2` 计算，GLB 场景解析使用 Serde 和 `serde_json`。[依赖版权与许可](workbench/console/release-support/licenses/Rust-PNG-LICENSES.txt)随两种桌面包分发。

压实笔触的编码和读取使用 Rust 的 `base64` 和 `flate2`，后者通过 `zlib-rs` 读写 GZIP。[版权与许可](workbench/console/release-support/licenses/Rust-PNG-LICENSES.txt)随两种桌面包分发。

桌面启动使用 Rust 的 `libloading` 检查随包绘制库。[版权与许可](workbench/console/release-support/licenses/Rust-PNG-LICENSES.txt)随两种桌面包分发。

OBJ 导入预检的 WebAssembly 与原生 OBJ／MTL 导入使用 `encoding_rs` 读取 GB18030 文本。文件名匹配使用 `unicode-normalization` 和 `caseless`。[版权与许可](workbench/console/release-support/licenses/Rust-PNG-LICENSES.txt)随桌面包分发。

glTF、OBJ 和材质贴图的表单上传使用 Rust 的 `multer` 流式解析。[版权与许可](workbench/console/release-support/licenses/Rust-UPLOAD-LICENSES.txt)随两种桌面包分发。

绘制区用 `memmap2` 将大尺寸临时合成缓冲映射到文件。[MIT 版权与许可](workbench/console/release-support/licenses/Rust-PNG-LICENSES.txt)随两种桌面包分发。

工程字体使用 Rust 的 `ttf-parser` 检查 Unicode 字形覆盖，文字排版使用 `unicode-general-category` 识别组合附标和格式控制字符。[版权与许可](workbench/console/release-support/licenses/Rust-PNG-LICENSES.txt)随两种桌面包分发。
文字贴图通过 `freetype-rs` 使用静态链接的 FreeType 2.14.3 读取和栅格化字形。[版权与许可](workbench/console/release-support/licenses/Rust-FONT-LICENSES.txt)随两种桌面包分发。

绘制区和材质工作流的原生 ICC 转换使用静态链接的 Little CMS，由 Rust 的 `lcms2` 绑定调用。[版权与许可](workbench/console/release-support/licenses/Rust-ICC-LICENSES.txt)随两种桌面包分发。

原生 TIFF 读写使用 `rusty_tiff` 及其 JPEG 解码依赖 `rusty_jpeg`，LZMA2、Zstandard 和 WebP 解码分别使用 `lzma-rust2`、`ruzstd` 和 `image-webp`。按字对齐的 CCITT 解码使用 `fax` 的码表。This software is based in part on the work of the Independent JPEG Group. [版权与许可](workbench/console/release-support/licenses/Rust-TIFF-LICENSES.txt)随两种桌面包分发。

TIFF 的 YCbCr 转换沿用 [Pillow](https://github.com/python-pillow/Pillow/blob/13.0.0/src/libImaging/ConvertYCbCr.c) 与 [LibTIFF](https://gitlab.com/libtiff/libtiff/-/blob/v4.7.2/libtiff/tif_color.c) 的舍入约定，以保留已有导入结果。

## 选区栅格化和采样

浏览器的向量选区布尔运算使用 Rust 的 [iOverlay](https://github.com/iShape-Rust/iOverlay/tree/9.1.0)。
[依赖版权与许可](workbench/console/release-support/licenses/Rust-SELECTION-LICENSES.txt)随两种桌面包分发。

原生选区沿用 Pillow 13.0.0 的多边形端点规则、双线性仿射采样和 BOX 重采样约定。
[路径栅格化](https://github.com/python-pillow/Pillow/blob/13.0.0/src/libImaging/Draw.c)
[局部修边的圆形接合](https://github.com/python-pillow/Pillow/blob/13.0.0/src/PIL/ImageDraw.py)
[仿射采样](https://github.com/python-pillow/Pillow/blob/13.0.0/src/libImaging/Geometry.c)
[BOX 重采样](https://github.com/python-pillow/Pillow/blob/13.0.0/src/libImaging/Resample.c)
[边缘检查与文字样式的 Alpha 合成](https://github.com/python-pillow/Pillow/blob/13.0.0/src/libImaging/AlphaComposite.c)
[文字锚点和字形边界](https://github.com/python-pillow/Pillow/blob/13.0.0/src/_imagingft.c)

```text
The Python Imaging Library (PIL) is

    Copyright © 1997-2011 by Secret Labs AB
    Copyright © 1995-2011 by Fredrik Lundh and contributors

Pillow is the friendly PIL fork. It is

    Copyright © 2010 by Jeffrey 'Alex' Clark and contributors

Like PIL, Pillow is licensed under the open source MIT-CMU License:

By obtaining, using, and/or copying this software and/or its associated
documentation, you agree that you have read, understood, and will comply
with the following terms and conditions:

Permission to use, copy, modify and distribute this software and its
documentation for any purpose and without fee is hereby granted,
provided that the above copyright notice appears in all copies, and that
both that copyright notice and this permission notice appear in supporting
documentation, and that the name of Secret Labs AB or the author not be
used in advertising or publicity pertaining to distribution of the software
without specific, written prior permission.

SECRET LABS AB AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS
SOFTWARE, INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS.
IN NO EVENT SHALL SECRET LABS AB OR THE AUTHOR BE LIABLE FOR ANY SPECIAL,
INDIRECT OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE
OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```

## 基础几何模板

```text
The MIT License

Copyright © 2010-2025 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

原生本机工作台客户端通过 `ureq` 请求本机服务，通过 `uuid` 生成任务请求编号。[版权与许可](workbench/console/release-support/licenses/Rust-MCP-LICENSES.txt)随两种桌面包分发。

Rust 终端命令使用 clap 解析参数、time 生成 UTC 保存时间。[CLI 依赖许可](workbench/console/release-support/licenses/Rust-CLI-LICENSES.txt)

封闭网格的布尔差集使用 Manifold 3.3.2。桌面包随组件分发 Apache License 2.0，位置为 `node_modules/manifold-3d/LICENSE`。[Manifold 源码](https://github.com/elalish/manifold)

### Blender 视口导航图标

缩放、平移、相机、投影和相机锁使用 Blender Authors 的 [Blender 5.2.0 导航 SVG](https://github.com/blender/blender/tree/v5.2.0/release/datafiles/icons_svg)。工作台保留路径和变换，移除了编辑器元数据并使用当前界面颜色。[上游许可声明](https://github.com/blender/blender/blob/v5.2.0/COPYING)

## Chromove 随形布色

[HAREKAZE-467 / Chromove](https://github.com/HAREKAZE-467/Chromove/tree/38580bf4423b1808abc42fcb65b19afcfd86f2c8) (GPL-3.0-only).
Arachne adapts the OBJ face recovery and regression tests by HAREKAZE-467, preserving Arachne's resource policy. Chromove's DDS readback informed Arachne's native PNG export verification.

The chromove-* surface editing modules and tests under workbench/console,
projector picking in viewport3d.mjs and projected copy in paint.mjs adapt
HAREKAZE-467's decal transforms, UV chart mapping, alignment, source replacement,
linked surface paths, vector_path.rs, path shape validation, rasterization, warped sampling and seam routing from that revision. Local changes target
Arachne's material commands, shared viewports and editable image layers.

Optional AEP tools also credit HAREKAZE-467 (same revision and license).
The War Thunder exporter adapts chromove-wt-plan, chromove-wt-archive and
their tests. The host shares wt-delivery-plan.mjs with the panel. The native CLI and WebAssembly worker share chromove_dds.rs, which ports the uncompressed BGRA, material channel
packing and mip filters from chromove-dds and chromove-wt-maps. The original
JavaScript encoder is retained as a test reference.

The optional candidate review tool adapts HAREKAZE-467's five criteria,
randomized A/B ballot and review history from chromove-art-direction.mjs.

The photo studio adapts Chromove's chromove-studio-renderer, model layer
defaults, lighting presets, and poster and comparison layouts by HAREKAZE-467.
The workbench uses its own native asset and text pipeline for editable layers.

## texpresso 2.0.2

The optional War Thunder skin exporter uses [texpresso](https://github.com/jansol/texpresso) for DXT5 compression.

MIT License

Copyright (c) 2006 Simon Brown <si@sjbrown.co.uk>
Copyright (c) 2018-2021 Jan Solanti <jhs@psonet.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
