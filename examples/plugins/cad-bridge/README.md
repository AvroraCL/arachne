# CAD Bridge

同一份阿拉克涅工程可导出渲染用的 GLB、带实体和装配名称的 STEP、修剪曲面 IGES。工作台保留尺寸和操作，插件仅在手动检查、导出时运行。需要 0.4.0 或更高版本的工作台和 CLI。[下载 CAD Bridge 独立包](https://github.com/AvroraCL/arachne/releases/download/v0.4.0/Arachne-0.4.0-CAD-Bridge.zip)。

## 安装

1. 启动新版工作台。已有 `cad-bridge.arcplugin` 可跳过打包。在仓库根目录运行 `arachne plugin pack examples/plugins/cad-bridge --output cad-bridge.arcplugin`。
2. 用 Python 3.11 至 3.13 运行下列命令。领取独立插件 ZIP 的用户在解压目录中将脚本路径换成 `install_runtime.py`。Windows 可用 `py -3.12`。
3. 在工作台的「设置 → 插件与工具」检查来源、授权并启用。插件需要运行本机程序、读取参数部件和生成交付文件的权限。本机程序可使用当前用户的系统权限，只信任自己核实过的包。

```sh
python3.12 examples/plugins/cad-bridge/install_runtime.py cad-bridge.arcplugin
arachne plugin install cad-bridge.arcplugin
```

安装脚本使用 [CadQuery OCP](https://github.com/CadQuery/OCP) 调用 [Open CASCADE](https://github.com/Open-Cascade-SAS/OCCT)，无需安装 FreeCAD。脚本将 `cadquery-ocp-novtk` 和 `cadquery-ocp-proxy` 固定到 7.9.3.1.1。需要对应平台的二进制 wheel，离线安装可加 `--wheels 目录`。每个插件包使用独立目录 `~/.arachne/aep-python/包摘要`。更换包后重新运行安装脚本。卸载后可手动删除脚本打印的对应目录。

## 操作

打开工程，从三维视口侧栏选择 CAD Bridge。先运行「检查部件与尺寸」，再选择「导出 CAD」和文件格式，点击「运行」。预览仅检查。默认遇到问题停止，勾选跳过会在回执中列出未导出的部件。内部尺寸以米为单位，CAD 文件以毫米为单位。

- 支持带参数的长方体、正圆柱、带孔圆环，长方体与圆柱的整体圆角，支持的布尔差、并、交。布尔工具体不单独交付。预检列出的为基础尺寸，布尔运算可能改变最终外廓。
- STEP 保存实体及可用的父子装配层级，部件位置已转换到世界坐标。IGES 用于曲面交换。材质、贴图和实时预览继续使用 GLB。
- 旧网格缺少参数时无法直接恢复，雕刻、细分、变形、剪切或会破坏圆形的缩放也会触发检查。带操作栈又有未合并编辑的工程应先处理这些编辑。只建议在无建模栈、无动画且拓扑不变的独立参数部件上使用 `part resize`。改变拓扑请修改原始建模源稿。

## 重现 #15 的圆环

将下列内容保存为 `parts.json`。圆环局部轴为 Y，尺寸依次为宽、高、深。`radius` 指内孔半径。

```json
[{"name":"Washer","shape":"ring","size":[0.030,0.004,0.030],"radius":0.005,
  "position":[0.023,0.034,-0.018],"rotation":[23,37,69]}]
```

```sh
arachne project create --file design.json --name Issue15
arachne part add --file design.json --from parts.json
arachne project save --file design.json --output original.arcd
arachne part resize --archive original.arcd --name Washer --radius 0.006 --output adjusted.arcd
arachne project open adjusted.arcd --json
```

返工会重开原工程、另存并回读副本。用返回的工程 ID 替换下方的 ID，另存 `iges.json` 为 `{"format":"IGES"}`。需要部分交付时可在参数中加入 `"skip":true`。文件扩展名应与格式匹配。

```sh
arachne plugin run cad-bridge.check --project ID --json
arachne plugin run cad-bridge.export --project ID --output Washer.step
arachne plugin run cad-bridge.export --project ID --from iges.json --output Washer.iges
arachne export glb --project ID --size 512 --output Washer.glb
```

## 回归验证

在 `workbench/console` 构建当前原生工具后，设置 `ARACHNE_PLUGIN_PYTHON` 指向已安装 OCP 的解释器，运行 `node tests/cad-bridge-integration.mjs`。测试启动隔离的本机服务并在临时工程目录中安装、信任本仓库插件。设置 `CAD_BROWSER=1` 和 `ARACHNE_BROWSER` 可加入 Chromium 导出下载和预检。设置 `ARACHNE_KEEP_TEST_DATA=1` 可保留临时文件。

验证直接读取 GLB 顶点和 CAD 曲面，核对旋转平移后的外径 30 mm、厚度 4 mm 和通孔 12 mm。GLB 采样只验证顶点，三角面仍有离散误差。另检查 STEP 体积与闭合性、装配标签、布尔孔和不支持操作的拦截。
