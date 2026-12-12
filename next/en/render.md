# Cameras, rendering and export

Keep the same camera, lighting and output size when comparing paint revisions.

## Enter camera view

Search the outliner for 摄像机 and double-click a camera. Below the frame, choose a camera or guides and click the resolution to set width and height. 锁定跟随 makes navigation update the camera. Turn it off before exploring details.

![The overhead M-01 inspection shot. Check lettering inside the frame.](../../assets/top.jpg)

## Sampling and denoising

In 渲染属性, set viewport sampling (视口采样) and final render sampling (渲染采样) separately. Enable viewport denoising and choose a starting sample, for example 64. Set the maximum higher, hold the view still and watch the status bar.

Where supported, OIDN starts denoising previews at that threshold while sampling continues. The viewport falls back to ordinary denoising without WebGPU. Check AI 降噪 · OIDN separately for final renders.

## Choose a deliverable

| Deliverable | Menu | Output |
| --- | --- | --- |
| Still or compositing pass | 渲染 → 路径追踪出图 | PNG or linear OpenEXR |
| Textured 3D asset | 文件 → 导出 | GLB |
| Game materials | 文件 → 导出 → 贴图输出 | 4K PBR texture ZIP |
| Editable original | 文件 → 导出工程文件 | .arcd |

Texture output offers separate channels, Unreal ORM or Unity HDRP. Unreal uses DirectX normals and Unity uses OpenGL normals. Find packed textures under `presets/` and the eight source channels under `textures/`. Verify normal direction in the destination software.
