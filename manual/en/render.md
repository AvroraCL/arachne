# Cameras, rendering and export

Keep the same camera, lighting and output size when comparing paint revisions.

For editable assets see [model and texture delivery](delivery.html) or [CAD export](cad.html).

## Native still rendering

Add `--native` to `render start` to prefer GPU tracing for 8/16-bit PNG or 16/32-bit single-layer EXR. Transparency, depth of field and OIDN are supported. Cropped regions trace only the selection unless OIDN is on. Denoising and uncropped output trace the full frame. Large images use GPU bands, while denoising and high bit depths still need full-frame host memory.

Use daylight, HDR panoramas, height fog, basic glass or baked UDIM maps. The job switches to the standard renderer for oceans, blended skies, mapped refraction and some special materials. Check job progress for the reason.

## Enter camera view

Search the outliner for 摄像机 and double-click a camera. Below the frame, choose a camera or guides and click the resolution to set width and height. 锁定跟随 makes navigation update the camera. Turn it off before exploring details.

![The overhead M-01 inspection shot. Check lettering inside the frame.](assets/top.jpg)

## Sampling and denoising

In 渲染属性, set viewport sampling (视口采样) and final render sampling (渲染采样) separately. Enable viewport denoising and choose a starting sample, for example 64. Set the maximum higher, hold the view still and watch the status bar.

Where supported, OIDN starts denoising previews at that threshold while sampling continues. The viewport falls back to ordinary denoising without WebGPU. Check AI 降噪 · OIDN separately for final renders.

To check a small detail such as a nameplate or reflection, enter camera view and drag a rectangle with Ctrl + B or choose 输出属性 → 渲染区域 → 框选渲染区域. Still path tracing samples just that region, with a margin for denoising when enabled.

- Enable 裁切输出 to save only the detail.
- Leave it off to keep the original dimensions and position for compositing. Enable transparent background for clear margins. Otherwise they are black.
- Before delivering a full frame, click 清除区域 or turn off 启用渲染区域 to keep the rectangle for later.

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

- 导入 HDR / EXR accepts 2∶1 equirectangular images up to 8192 × 4096 and 128 MiB. Use single-layer scanline EXR. Before importing the original, set 全景导入上限 to 1K for a lower memory footprint, 2K (default), or 4K (4096 × 2048) for distant detail. The choice only affects subsequent imports. Keep an older copy if you need to open the project in a build without 4K support.
- The brightest patch above the horizon sets the initial sun direction. 全景旋转 rotates the sun with the panorama. 背景曝光 changes only the visible sky. Environment strength affects lighting and reflections. 高度雾 softens the horizon.
- Under 海洋, align sea level with the waterline. Adjust 浪高 for height, 波长倍率 for crest spacing, and 细波强度 for fine highlights. Then set the water color, wind speed and direction. Check hull scale and wavelength if the surface looks repetitive.
- 浪花 controls whitecaps on open water. 航迹泡沫 separately controls foam around the hull and in the wake. 水线湿润 darkens the wet surface and changes its reflections without editing the maps. Set it to zero to disable it.
- Enable 船舶航迹 and choose a hull or parent mesh in 跟随船体. Align the center, heading, length and beam in local coordinates. Beam cannot exceed length. Existing unbound wakes remain in world coordinates.
- With animation toon shading on, enable 仅角色卡通着色 to restrict outlines and stepped shading to materials tagged by the MMD importer. The rest of the scene retains PBR shading.

Both realtime rendering and path tracing support sky, sun, water and height fog. Enable 使用工程布光 in 渲染预览. Path tracing works for stills and animation exports. Choose realtime animation export for toon outlines.

### Turning wakes and bow waves

In 跟随船体, select the hull mesh that crosses sea level. Animate the hull or its parent with object keyframes. Foam spreads and fades along the stern’s path over the previous 18 seconds. Seeking, reverse playback and out-of-order renders all use the same timeline history. A teleport breaks the trail. Manually placed wakes still extend along the current heading.

Bow foam follows the intersection of the hull mesh and sea level. If it looks misplaced, check the water level, local heading, length and beam. The renderer estimates the hull profile from these settings when it cannot obtain a usable section. The effect does not simulate buoyancy or full fluid dynamics.

For a path-traced animation, enable OIDN 降噪 and 保留材质细节 to guide denoising with albedo and normals. Try this on wood grain, rivets or thin lines. It uses extra GPU memory and requires opaque output and multi-target floating-point blending. On unsupported devices, turn off 保留材质细节 to use ordinary OIDN.

## Neural reconstruction by material

1. Enable 神经重建与材质细节 (Neural reconstruction and material detail) under Settings → Plugins and tools. It is off by default.
2. Open Animation → Export animation, choose GPU path tracing at native resolution, turn off motion blur and transparency, then check 神经重建.
3. Select only the materials to process. Select 海面 for the procedural ocean. Other materials keep the standard guided OIDN and temporal result. Assign separate materials to lettering or characters if they share a slot with a surface you want to enhance.
4. Check 起伏 next to a dark metal material and adjust 表面起伏 to reveal seams and weathering. With the ocean selected, increase 海浪层次 for stronger reflections and foam separation. Both effects are opt-in and independent of the detail slider.
5. Preview a still first, then a few seconds of motion. Reduce 材质细节 for halos or 时序稳定 for trails. Disable the plugin effect and keep the same denoising settings to view the baseline.

Relief adjusts existing brightness and masks bright, near-black and strongly saturated regions. It cannot identify every marking baked into a texture. For exact protection, leave relief off on any material sharing that artwork.

The plugin reuses OIDN with color, albedo and normal inputs. A Rust kernel matches motion, depth and materials across frames. A small local network learns texture detail from the selected surfaces within the shot. Camera cuts reset history. Water uses less history to retain moving reflections. The model is discarded after export. The project stays unchanged. No DLSS 5 weights, new geometry or generated textures are involved.

Requires WebGPU and floating-point multiple render targets. Allow extra memory. Upscaling, resume and multi-sample motion blur are unavailable in this mode. Protection applies before video compression, which can introduce minor color differences.

## Multilayer EXR

Choose OpenEXR in output settings and enable Multilayer EXR. Beauty keeps its selected bit depth. Extra channels use 32-bit floats and require additional GPU memory and disk space.

- `Depth.Z` stores positive camera depth. `Normal.X/Y/Z` stores world-space geometry normals.
- Select `Object.ID` and `Material.ID` by value to make masks. Zero denotes background or ground. The `arachneMasks` attribute maps IDs to names.
- `Shadow.Y` records hard occlusion toward the center of the first active light.

Select 程序海洋 to mask the procedural ocean. Depth and normals use the same waves and wake as the beauty pass. Depth of field adds eight fixed aperture samples to the auxiliary passes and increases GPU memory use and render time.

With depth of field, water or blended transparency, the file can include `Coverage.Y`. Compositing, drawing and Cryptomatte export use this foreground coverage. Cutouts retain their alpha threshold. Only one object and material pair survives per pixel, so defocused edges may differ slightly from the beauty pass. Volume fog and soft penumbrae are excluded.

## Pin and compare renders

Open Render → Render Results. Click empty slot A, select another result and click empty slot B. Click a slot to switch or focus the image and press Shift + 1 through 4. Shift-click to replace a slot and right-click to clear it.

Click the image area and press J for the next occupied slot or Alt + J (Option + J on Mac) for the previous one. Versions and slots with matching dimensions and crop retain your zoom and pan. Press Home or 0 to fit the image, or 1 to view it at actual size.

Alt-click another slot (Option-click on Mac) to compare compatible images. Drag the divider or double-click it to center it. Both dimensions and crop must match. Slots store job IDs locally per project. Clearing a slot keeps the image. Deleting the original job makes the slot unavailable.

During comparison, Download saves the entire current image shown on the right. The status bar shows its bit depth and color space. With Follow Latest selected, a new result with matching dimensions and crop updates the current image while keeping the reference on the left.

## Render view layers

Open Render → View Layers. In M-01, create a Body layer, select the body collection and choose Signal as the material override. Add a second layer for the binocular assembly and keep its original materials. Set samples independently and choose Render All Layers. Look for each layer by name in Render Results.

- With no collection selected, all visible objects render. Parent collections include their children. Hidden objects stay hidden.
- Turn off Follow Scene Lighting to select individual lights. The scene environment and sky remain active.
- A material override affects only that output. A UDIM override reads the tile under each part’s own UVs. A regular material override skips the other materials’ tile atlases.
- Each job captures the submitted revision. Later edits leave queued jobs unchanged. Multilayer EXR controls the channels within each output independently of view layers.

## Composite saved passes

Render a multilayer OpenEXR with the built-in path tracer. Select the completed job in Render Results or Render Tasks and open Compositing Nodes. Add nodes, reorder them with the arrows and preview before downloading the PNG. Exposure, saturation, glow and depth of field reuse saved passes. The preview exports as 8-bit sRGB and leaves the original EXR intact.

- For two view layers, match camera, crop, dimensions and color space. Add Depth Merge and select a second result. The nearest valid surface wins at each pixel. Use one merge per chain.
- Select an object or material from the first result before merging. Check the names when reusing a node preset with different IDs.
- Export Cryptomatte EXR preserves source channels and adds object and material mattes. Each pixel stores one hit. Overlapping transparency and motion-blurred edges cannot be separated. This export excludes subsequent compositing effects.

## 8K stills and per-frame compositing

- Still path tracing accepts up to 8192 pixels per axis. A 7680 × 4320 render uses horizontal bands with overlap for OIDN. The compositor also processes large multilayer EXRs in bands. Allow RAM for the source file, or both files for a depth merge.
- In 动画 → 导出动画 → 逐帧合成, add and reorder Grade and Glow or load a recipe containing those nodes. They run on the rendered image after motion blur and before video or PNG encoding. Nodes that require depth or IDs remain in the still compositor.
- Enable 断点续渲 and restart the same export in the same browser and project revision to reuse completed frames. Changes to nodes, camera or size require fresh frames. Temporal denoising requires a continuous render.
- For overlapping masks select Cryptomatte EXR 序列 (ZIP). Set start and end to the same frame for one still. Match motion blur, shutter and camera depth of field to the beauty pass. The files contain object and material mattes only. Up to eight transparent surfaces per ray contribute to the two strongest IDs per pixel per category. Independent raster samples approximate edges and exclude reflections, refraction and procedural water.
