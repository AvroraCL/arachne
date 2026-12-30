# 原生材质计算

「设置 → 系统与性能 → 图形后端」保存后重启生效。选择保存在本机，不写入工程，也不随偏好预设导出。启动时可用 `ARACHNE_GPU_BACKEND` 临时覆盖。

| 值 | 材质计算 | 桌面视口 |
| --- | --- | --- |
| auto | 大块、连续的蒙版模糊优先用 GPU | Windows 和 Linux 优先探测 Vulkan |
| vulkan | Windows 或 Linux 的 Vulkan | 同上 |
| metal | macOS 的 Metal | 系统管理 |
| dx12 | Windows 的 DirectX 12 | 系统管理 |
| cpu | CPU 参考路径 | 系统管理 |

独立浏览器的图形后端由浏览器决定。出图设备、OIDN 和原生材质计算分别选择设备。需要逐位重现 CPU 结果时请选择 CPU，GPU 与 CPU 的浮点舍入可能略有差异。

原生计算只处理满足条件的连续模糊、蒙版混合和预乘 RGBA 填充滤镜。自动模式对少于三层的链、彩色滤镜和小于 524288 像素的分块保留 CPU。手动选择设备可尝试更多分块。高精度蒙版的部分混合仍由 CPU 完成。单个缓冲区上限为 32 MiB。缺少设备、设备丢失或读回超时后保留原输入，交给 CPU 重算。

Vulkan 支持管线缓存时，将编译结果保存到当前用户的本机缓存目录。设备、驱动和着色器变化会产生不同的缓存键。缓存损坏时重新编译。该缓存不包含工程数据，也不控制 WebGL、WebGPU 或 Metal 的驱动缓存。

## 本机验证

在 native-paint 目录运行以下命令。后两条需要真实的图形设备。

```sh
cargo test --locked --release --lib
cargo test --locked --release --lib gpu::tests::device_smoke -- --ignored --nocapture
cargo test --locked --release --lib gpu_material_compare -- --ignored --nocapture
```

设置 `ARACHNE_GPU_TRACE=1` 可查看设备、载入缓存的字节数及实际提交的分块。用同一 Vulkan 设备连续启动两次检查缓存复用。首次初始化时间与热运行时间应分别记录。
