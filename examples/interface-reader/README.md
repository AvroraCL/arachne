# Arachne 接口阅读器与 PR 样例

在本地打开 [index.html](index.html)，可切换[填好的 PR 说明](PR.zh-CN.md)和[空白模板](../../.github/pull_request_template.md)。页面直接读取同目录的样式、脚本、等高线底图和字体。使用浏览器打开即可，不需要启动工作台。下载或复制样例时须保留整个 `examples/interface-reader/` 目录。

![Arachne 的 PR 说明及前端资产下载入口](preview.png)

## 复用的前端资产

原始版本是 [Camo Translator 0.6.0 的 51f5e76](https://github.com/MinatoJT/WarThunder-Camo-Translator/tree/51f5e761fd23b7f44ea7a81d75cac533b93725ba)。桌面端使用 egui，样例将其[主题](https://github.com/MinatoJT/WarThunder-Camo-Translator/blob/51f5e761fd23b7f44ea7a81d75cac533b93725ba/src/desktop/theme.rs)和[背景绘制规则](https://github.com/MinatoJT/WarThunder-Camo-Translator/blob/51f5e761fd23b7f44ea7a81d75cac533b93725ba/src/desktop/artwork.rs)转写成 CSS。顶部用纯文字标出项目与版本，黄色表示当前页面和主操作。窄屏将目录和搜索收进同一菜单。

| 文件 | 内容与来源 | 授权说明 |
|---|---|---|
| [camo-theme.css](assets/camo-theme.css) | 适用于 HTML 的配色、网格、字体、控件、分区栏及切角主按钮 | [Camo 0.6.0 的 MIT 许可](assets/LICENSE.txt) |
| [title-contours.png](assets/title-contours.png) | Camo 的原版标题底图，SHA-256 为 `1f98b4460cd8a50caec64e1dd5de445a7bd6a0cc40d4ec4c6cec563983c41f13` | [MIT](assets/LICENSE.txt) |
| [Noto Sans CJK SC Regular](assets/fonts/NotoSansCJKsc-Regular.otf) | Camo Windows 安装包的原始 OTF，版本 2.004。© 2014–2021 Adobe。Noto 是 Google Inc. 的商标 | [SIL OFL 1.1](assets/fonts/OFL.txt) |
| [Ubuntu Light](assets/fonts/Ubuntu-Light.ttf) | 西文，版本 0.83。© 2011 Canonical Ltd. | [Ubuntu Font Licence 1.0](assets/fonts/UFL.txt) |
| [Hack Regular](assets/fonts/Hack-Regular.ttf) | 代码，版本 3.003。© 2018 Source Foundry Authors，© 2003 Bitstream, Inc. | [Hack 字体声明](assets/fonts/Hack-Regular.txt) |

西文和等宽字体取自 Camo 锁定的 [epaint_default_fonts 0.33.3](https://docs.rs/epaint_default_fonts/0.33.3/epaint_default_fonts/)。三份字体均为完整字库，直接随页面加载。桌面源码可选的本机 ITC Avant Garde 未随 Camo 安装包分发，此处采用其默认西文字体。样例未引入图标字体和额外标识。保留字体文件和相应许可，不需要向操作系统安装字体。

[reader.css](reader.css) 处理阅读布局与打印，[reader.js](reader.js) 负责页内导航、搜索、资产下载和复制。`Ctrl+K` 聚焦搜索，`Esc` 收起菜单。复制权限不可用时，页面可显示选中的 Markdown。

## 生成与检查

已生成的目录样例无需安装依赖。如需在完整仓库更新示例，或把[接口文档](../../docs/interfaces/README.md)与[贡献规范](../../docs/pull-requests.zh-CN.md)一起打包为离线单文件，可在仓库根目录执行下列命令。生成器使用 Python 3.10 及以上版本，Markdown 渲染使用 markdown-it-py。

```sh
python -m pip install markdown-it-py==4.4.0
python examples/interface-reader/build.py
python examples/interface-reader/build.py --check
python examples/interface-reader/build.py --standalone Arachne-interfaces.html
```

更新 `PR.zh-CN.md` 或默认 PR 模板后，重新生成 `index.html`。若修改了界面，请同步更新本页预览。单文件包含六份资料和一份 PR 样例，在“PR 样例”中可直接下载主题、底图、字体和许可。所有阅读、查找与复制操作均可离线完成。外部源码和标准链接需要网络。

## 离线验收

1. 将单文件单独放在空目录，浏览器切换为离线后打开。搜索 `IF-09`，选择“接口设计”，应定位到第 3.10 节。页面加载和搜索期间不应产生远程请求。
2. 在“PR 样例”中查看前端资产，核对浏览器的实际渲染字体。中文应为 Noto Sans CJK SC，西文应为 Ubuntu Light，代码应为 Hack。下载三份字体后与本目录对应文件比较 SHA-256。
3. 分别复制已填写的说明与模板，比较四节标题和正文。浏览器拒绝剪贴板写入时，应出现可选择的 Markdown 文本。
4. 将窗口缩至手机宽度，打开“目录与搜索”，切换页面，检查表格、按钮和资产入口均可访问。
