# 把带孔圆环交付为 STEP 或 IGES

用一个外径 30 mm、厚度 4 mm 的圆环练习。把孔径从 10 mm 改成 12 mm，保留原件和旋转角度。STEP 交付实体与装配，IGES 交换曲面，另用 [GLB](delivery.html) 展示外观。

## 安装 CAD Bridge

使用 0.4.0 或更高版本的工作台和 [CLI](cli.html#s1)。解压 [CAD Bridge 独立包](https://github.com/AvroraCL/arachne/releases/download/v0.4.0/Arachne-0.4.0-CAD-Bridge.zip)。在解压目录打开终端。安装脚本通过 CadQuery OCP 调用 Open CASCADE，需要 Python 3.11 至 3.13 和对应平台的二进制包。

以下以 Python 3.12 为例。Windows 将第一行的 `python3.12` 换成 `py -3.12`。工作台保持开启。

```sh
python3.12 install_runtime.py cad-bridge.arcplugin
arachne plugin install cad-bridge.arcplugin
```

在[插件与工具](plugins.html#s3)核对本机程序、部件读取和文件生成权限，确认并启用。更换包后需为新包重新运行安装脚本。

## 已有参数工程时

在三维视口侧栏打开 CAD Bridge。先运行「检查部件与尺寸」，再选「导出 CAD」和格式，点「运行」。预览只做检查。默认遇到不支持的部件会停止，主动选择跳过时请核对回执里的遗漏清单。

支持参数长方体、正圆柱、带孔圆环和部分圆角、布尔操作。旧网格缺少参数、非等比变形破坏圆形或存在雕刻、细分时，回到参数源稿。预检显示基础尺寸，布尔后的外形还要另行测量。

## 从空目录复现圆环

在新目录把下列内容存为 `parts.json`。尺寸顺序为宽、高、深，局部 Y 轴穿过孔心。单位是米。`radius` 是内孔半径。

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

只在这种独立、无动画、无操作栈且拓扑不变的参数部件上使用上述改尺寸步骤。新建 `iges.json`，内容为 `{"format":"IGES"}`。把下面的 `ID` 换成最后一步返回的工程编号。

```sh
arachne plugin run cad-bridge.check --project ID --json
arachne plugin run cad-bridge.export --project ID --output Washer.step
arachne plugin run cad-bridge.export --project ID --from iges.json --output Washer.iges
```

## 在接收端量一次

打开 STEP，选择孔口的圆边读取直径。半径 0.006 米对应直径 12 毫米。再量外圆 30 毫米和两平面间距 4 毫米。零件已经旋转，按世界坐标量外包框会得到不同结果。打开 IGES 确认内孔曲面存在。
