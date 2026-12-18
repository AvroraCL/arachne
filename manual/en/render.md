# Cameras, rendering and export

Keep the same camera, lighting and output size when comparing paint revisions.

## Enter camera view

Search the outliner for 摄像机 and double-click a camera. Below the frame, choose a camera or guides and click the resolution to set width and height. 锁定跟随 makes navigation update the camera. Turn it off before exploring details.

![The overhead M-01 inspection shot. Check lettering inside the frame.](assets/top.jpg)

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

## Export a painted model

To deliver a GLB without opening the editor, use [the GLB command](cli.html#s13). Start at 1024 for a preview. Increase the size if fine lettering looks soft. A uniform color can be stored directly in the material. A stripe covering only part of a surface still needs a map. Reopen the exported file to check both sides of the model.

## Sky, ocean and characters

In 渲染属性, open 场景布光 and enable 调整场景布光. Choose 物理天空 under 世界环境 to adjust sun angles and haze. 默认 clears the world. To keep the panorama for lighting while hiding it from the camera, turn off 显示天空.

- 导入 HDR / EXR accepts 2∶1 equirectangular images up to 8192 × 4096 and 128 MiB. Use single-layer scanline EXR. The project embeds an RGBE copy up to 2048 × 1024. Older projects retain their existing resolution. Import the original again to recover distant detail. The brightest patch above the horizon sets the initial sun direction. Adjust the angles if needed. 全景旋转 rotates the sun with the panorama. 背景曝光 adjusts the visible sky independently of environment lighting and reflections.
- 高度雾 softens the horizon. 海洋 evaluates waves at the timeline frame. Set sea level, wind direction, speed, wave height and foam. Enable 船舶航迹 and select a hull or parent mesh in 跟随船体. Align the center, heading, length and beam in local coordinates. The wake follows translation, rotation and scale. Beam cannot exceed length. Existing wakes stay in world coordinates until bound.
- With animation toon shading on, enable 仅角色卡通着色 to restrict outlines and stepped shading to materials tagged by the MMD importer. The rest of the scene retains PBR shading.

Both realtime rendering and path tracing support sky, sun, water and height fog. Enable 使用工程布光 in 渲染预览. Path tracing works for stills and animation exports. Choose realtime animation export for toon outlines.

### Turning wakes and bow waves

In 跟随船体, select the hull mesh that crosses sea level. Animate the hull or its parent with object keyframes. Foam spreads and fades along the stern’s path over the previous 18 seconds. Seeking, reverse playback and out-of-order renders all use the same timeline history. A teleport breaks the trail. Manually placed wakes still extend along the current heading.

Bow foam follows the intersection of the hull mesh and sea level. If it looks misplaced, check the water level, local heading, length and beam. The renderer estimates the hull profile from these settings when it cannot obtain a usable section. The effect does not simulate buoyancy or full fluid dynamics.
