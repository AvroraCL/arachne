# Materials and layers

Choose a texture set, then a layer and channel. On M-01, `Porcelain` controls the shell, `Signal` the orange guards and `Photon` the illuminated rings.

If a secondary material has only an occlusion map on UV1, paint color on UV0 directly. GLB export keeps the original occlusion texture on UV1 with its transform. Enabling the AO channel replaces it with the painted result.

Path tracing reads ambient occlusion from the linear red channel. White leaves lighting unchanged. Black darkens environment light and indirect reflections while preserving direct lamp light and surface emission. Switch the scene lights off and leave the environment on to check seams and grooves. If the base color already includes baked shading, adding AO can make it too dark.

Try the [material node exercise](nodes.html) to adjust highlights. [Inspect seams and markings](inspection.html) before delivery.

## Texture set resolution and UDIM

Open Window → Texture Sets and choose 512, 1K, 2K, 4K or 8K per material. Existing sets default to 4K. UV pixel units use the chosen size. Real-time previews go up to 4K. For registered GLB models, Export Texture (导出贴图) can bake an 8192 × 8192 PNG directly from the model. Legacy projection bindings or preserved surfaces may require rebinding. A larger output cannot restore detail missing from source images.

1. Choose base color, metallic, roughness, normal, height, emission, opacity or ambient occlusion.
2. Expand UDIM and type a tile number or import numbered images such as `Shell.1001.png` and `Shell.1002.png`. Starting at 1001, add one to move right or ten to move up. Each set accepts up to 100 overrides numbered 1001 through 1999.
3. Select a tile and click Paint Tile (绘制瓦片). Adjust the brush diameter and use Undo or Redo. Apply saves a separate image for that tile and channel. The original layers stay editable. Restore or Remove clears the current channel override.
4. For cross-tile painting, switch to the real-time material view, choose a channel and color, then click 视口绘制. Diameter is in screen pixels. Drag on the model and release to save the touched tiles together. Unset channels start from the shared stack. Only visible faces of the active texture set receive paint. Overlapping UVs share the same pixels.
5. A single-channel stroke can span all 100 tiles in a texture set. Multi-channel strokes support up to 128 tile and channel combinations, such as 16 tiles across 8 channels. Split large strokes if they exceed the coverage or upload limit. Undo and redo act on the whole stroke. Press Esc while dragging to cancel the stroke, or after release to exit viewport painting.
6. Inspect the result in the UV editor or real-time material viewport. Export Texture writes the selected channel to a single PNG or a ZIP of numbered PNGs, up to 512 MiB per archive. Unmodified channels use the shared layer stack.

**GLB export** packs a copy and skips empty rows and columns. When islands stay within their tiles and share no boundary vertices across tiles, the exporter can rearrange long strips to preserve detail. For example, eight tiles in a row at 4K can use 1365 pixels per tile edge instead of 512. Triangles crossing a tile edge retain continuous coordinates. The original UVs, textures and tile numbers stay unchanged.

A painted ambient occlusion or emission tile uses its own values. The other tiles keep the material’s original occlusion strength and emissive brightness. When a single 8-bit atlas combines very bright HDR emission with faint details, darker tones can show rounding differences.

After exporting, expand UDIM 图集尺寸 under 最近的导出 to check each material’s atlas size, layout and actual tile edge in pixels. The GLB export command returns the same information in `udimAtlases`.

Final path tracing reads tiles separately when each primitive of a material fits inside one tile. Two tiles can each use the full output edge. More tiles share the pixel budget of two full sheets. GPU limits may reduce this further. If a primitive spans tiles or the view layer overrides the material, the output size limit applies to the entire packed atlas. Height is converted to normal detail. The interactive path tracer uses a reduced preview with limited channel support. Use Export Texture to keep individual tiles.

Zoom out for a smaller viewport texture. Zoom in and pause to load base color detail near the pointer. The status bar reports tracked texture memory, estimated GPU texture memory and disk cache usage. Compressed previews use up to 48 MiB of RAM and 1 GiB of disk space. Clear Cache preserves projects and originals. 8K exports use additional temporary disk space for channel data and surface coordinates, released when the job ends.

Click 贴图内存 in the status bar to see the UDIM preview size per tile. Each row shows the material, tile number or count and preview dimensions. Flat fills read 纯色. Source image dimensions, tile settings and the GPU budget determine the preview size. Changing the budget leaves the original files and export settings intact.

If a tile fails to load, this panel identifies the material, tile and channel. Click 重新加载失败的瓦片 to retry. Animation export waits for all tiles before rendering the first uncached frame. If a source is still missing, restore it and resume the export.

### Repair individual tiles

- Set 当前瓦片 to override the texture set resolution for painting and export. Original layer images are kept. Select 跟随纹理集 to inherit the set size again.
- A viewport stroke or an Apply action in Paint Tile creates a layer per affected tile and channel. The first stroke captures the current background. Toggle visibility, adjust opacity or add a grayscale mask. Black hides the stroke and white reveals it. Use Restore or Remove to return to the shared material.
- In the active tile and channel, right-click a stroke or open its ⋯ menu to move it up, move it down or duplicate it. The copy starts above the original with the same mask and opacity. Each copy can then be edited independently.
- With viewport painting enabled, a ring shows the brush footprint. Hover over the 3D view and press `[` to shrink or `]` to enlarge it. Press Esc to exit and use the brackets for cameras again.
- Set 不透明度 (Opacity) from 1% to 100% for each stroke. Overlapping passes within a stroke do not multiply opacity. Lift the brush and paint again to build up color. For round brushes, Clone and Smear, press `Shift+[` or `Shift+]` to change 硬度 (Hardness) in steps of 10%. A smaller inner ring gives a softer edge. Path materials keep their stamp contours.
- Under Pen pressure, choose Size, Opacity or Size and opacity. Pen strokes follow the pressure curve and threshold in Preferences. Mouse strokes keep fixed settings. Pressure is off by default and path stamps keep their own dimensions.
- Right-click a visible stroke and choose Edit mask in viewport. Paint with Erase or Restore on the model. Only the selected stroke on this tile and channel is affected. Diameter, hardness, opacity and pen pressure still apply. Click Done or press Esc to leave. Restoring the entire mask to white removes it without changing the original stroke.
- Choose 仿制 (Clone) under 三维笔刷, enable viewport painting and Alt-click a visible surface in the current texture set. Drag over the destination. A crosshair tracks the source through orbits, zooms and viewport resizes. If the point becomes occluded, bring it back into view or pick a new source.
- 涂抹 (Smear) blends nearby pixels along the drag. Expand 同步修复通道 to include other channels.
{{release 0.4.0}}
- Clone and Smear preserve 16-bit precision on 16-bit data tiles such as height and roughness. They can sample across tiles of different sizes. The upload limit per save varies from about 1 to 2 GiB with available memory.
{{otherwise}}
- Paint, Clone and Smear preserve 16-bit samples on 16-bit tiles, including base color, normal, emission, roughness and height. Export the individual channel as PNG to retain that precision. You can sample across tiles of different sizes. An 8-bit destination stays 8-bit. The upload limit per save varies from about 1 to 2 GiB with available memory.
- To reuse an exported height map as a stroke mask, click 加蒙版 (Add mask) beside the stroke and choose the PNG. Coverage uses the red channel multiplied by alpha. An opaque gray value of 128 retains about half the stroke.
{{/release}}

## Edit a fill layer

Open Material (材质), select a texture set on the right and clear the layer search. Click the fill layer’s swatch. Toggle its eye to see which surfaces it affects.

![M-01 in Material. The right column contains texture sets, layers and active layer properties.](assets/material.jpg)

Press `C` to cycle channels and `M` for the full material. Hold `Shift` and drag the right mouse button to rotate the environment. Watch the width of highlights. Check roughness separately after a color-only edit.

### Paint only color or roughness

Select the content thumbnail of a paint layer and open Material (材质) in its properties. The first row controls which channels the whole layer contributes. The Brush Writes setting (笔刷写入) affects new strokes only. The 2D canvas and 3D viewport share these choices, saved locally for each project, texture set and layer.

- To touch up the shell, select only base color under 笔刷写入. By default the regular brush skips metallic and roughness and writes to the other enabled channels. If the layer has only metallic, roughness or both enabled, the brush writes to those channels by default.
- For a matte patch, enable roughness on the layer, check roughness under 笔刷写入 and uncheck the others. Disabled layer channels stay untouched. Painting with a sampled material writes to every enabled layer channel.
- Select a mask thumbnail to paint grayscale. Right-click the viewport and choose `#404040` in Quick Brush (快捷笔刷). The toolbar shows 灰度 25%. Switch to Mask Fill (蒙版填充) and click the model to fill with the same gray. Black hides the layer and white reveals it.

## Add edge wear

1. Add a mask to a fill layer and select the mask thumbnail. Under 蒙版效果 add 边缘磨损.
2. Choose convex edges, adjust width and softness, and `Alt`-click the mask to inspect it in grayscale.
3. Add 表面噪声 with 相减 (subtract) to break up uniform wear. Effects run from bottom to top. For final brush corrections set 手绘修正 to 在效果后.

The smart masks 浮雕磨损 and 凹槽积灰 combine mesh edges with underlying relief. To isolate surface detail, paint rivets with height or normal detail on a lower layer. Add 微表面曲率 (Micro curvature) to the upper mask. Use convex edges for worn paint and concave edges for dust. Radius controls sample spacing. The two weights control the contribution of height and normals. The mask follows edits to the layers below.

## Control reflections with nodes

Switch an area to 材质节点编辑器. From 添加 create a noise texture (噪声纹理) and a color ramp (颜色渐变).

- Connect the noise value to the ramp value and to the Roughness input of the basic PBR shader.
- Connect the ramp color to the PBR Color input. Change noise scale for pattern density and adjust ramp stops for colors.

Color and highlights now follow the same pattern. Edit the source map or node for a driven parameter.

### Inspect and reuse nodes

{{release 0.4.0}}
- In an initialized project material, **Ctrl + Shift + left click** previews an output in the viewport. Repeat to cycle outputs. **Esc** restores the material without changing links or saving a revision.
{{otherwise}}
- In an initialized project material, **Ctrl + Shift + left click** previews an output in the viewport. Repeat to cycle outputs. **Esc** restores the material without changing links or saving a revision.
- For normal or packed maps, set the Image Texture color space to 数据（线性） or 非彩色 (Non-Color). Its thumbnail shows the RGB values even where alpha is zero. Click the thumbnail to see the original image with transparency.
- Press `Delete` to remove nodes and their wires. To keep downstream connections, press `Ctrl+Delete` or right-click and choose 删除并重连 (Delete and Reconnect). Each branch needs one matching input. If any branch has none or several, the entire selection and its links stay in place.
- Press `Shift+D` or `Ctrl+Shift+D` to duplicate the selection with its incoming and internal links. Downstream nodes still use the original outputs.
- Moving a connected node keeps its wiring. To insert a disconnected node, drag it over a compatible wire and release when the wire highlights. Hold `Alt` to move without inserting, or press `Esc` to cancel.
{{/release}}
- **M** bypasses a node through a compatible input, **H** collapses its controls, and **F2** edits the label and header color. Right-click the canvas to arrange nodes.
- **Ctrl + G** groups selected nodes. Select one member and right-click 公开参数 to keep its controls visible when collapsing the group with **Tab**. Click the group header, copy and paste into another material for an independent copy. **Ctrl + Alt + G** or **Alt + G** ungroups. With a mixed selection, Tab and ungroup apply to the active node’s group. **Ctrl + J** creates a frame.
- To link two materials, right-click a group member, choose 共享到材质 and pick a material. Changes to group parameters, internal links and the group name propagate to the other material. To regroup or frame nodes in just one material, first right-click a member and choose 转为独立节点组.
- Click the group header and press **F2**. Editing only 分组名称 preserves individual node labels. Switching back to a recent material in the same editor restores its node selection. Undoing Delete or Cut reselects the restored nodes.

### Add grain to the M-01 shell

In Porcelain, feed the Voronoi value to both Map Range and Bump height. Remap to 0.14–0.56 for roughness. Route the original layered normal through Bump, then connect it to the shader. Try a scale of 32 and a bump strength of 0.001. The Principled BSDF optical controls include coat, sheen and transmission.

Switch to 世界环境 to import an HDR or EXR panorama. The fixed environment chain controls rotation, physical sky mix and background exposure. The viewport and path tracer share this environment. Base color textures exclude lighting and background.

**Bake limits**　Subsurface scattering uses neighboring texels. Fresnel uses a supplied incidence cosine. Shader mixing combines material channels. With textured factors, coat, sheen and transmission still use material-wide weights. Check that external GLB viewers support the corresponding material extensions.

## Reuse a material

Right-click a layer folder and choose 保存为智能材质. Double-click it in the personal library to apply a copy. Wear and surface noise adapt to the target model. Check UV placement for 2D graphics.


## Edit effects in the layer stack

**Limit coverage to parts**　In a GLB project, select a layer or folder and open Geometry Mask (几何蒙版). Click parts in the viewport or check them in the list. Choose whether to include or exclude the selection. On M-01, try selecting 陶瓷白上盖 in Porcelain. Removing this restriction leaves the grayscale mask and its strokes intact.

**Protect separate pieces inside an object**　Select a layer or folder and open Geometry Mask → Component Protection (连通块保护). Click to add or remove orange highlights. Select Similar (选相似) compares triangle count, surface area and edge lengths within the same object or, optionally, the current texture set. Review the matches, choose Exclude Selected or Include Only, then apply. Press Esc to cancel.

This tool supports static meshes with UVs in the 0–1 range. Both modes mask out pixels shared with unselected pieces and ask for confirmation when there is overlap. The project stores the result as a mask effect. Apply it to a folder to cover its children and keep it last in the mask processing order. After editing UVs, remove the old effect and recreate the selection.

**Channel levels**　Right-click a layer and choose 添加图层效果 → 色阶. Choose a channel such as roughness, set the input black and white points, adjust gamma and set the output range. Add separate effects for individual RGB components. Masks use grayscale levels. The histogram samples eligible UV texels in a 256 px isolated preview before the effect. Normal vectors are excluded.

**Color adjustments and directional blur**　Right-click a color layer and choose 添加图层效果 for HSL, gradient mapping or color replacement. Map shadows, midtones and highlights separately. For replacement, set tolerance and feather the transition. Directional blur also works on masks. A 0° angle blurs horizontally, 90° vertically. Radius scales with texture resolution.

**Select multiple IDs**　Bake object IDs under 蒙版 → 网格贴图 and select 分色 · 颜色 ID. Click the source to add up to 32 colors. Click a swatch to remove it. Tolerance sets the maximum difference per RGB component from 0 (exact) to 255. White in the right preview marks selected pixels. Transparent pixels are excluded. By default, 应用 ID 效果 keeps the colors and tolerance editable. Uncheck 保留可编辑的 ID 选色 to replace the grayscale map while keeping existing effects.

**Texture fill and channel comparison**　Add 纹理填充 to a mask for an image, stripes, checks or dots. Each effect has its own UV or planar (XY, XZ, YZ) projection, scale, rotation and offset. 通道比较 compares a channel from the composite below with a constant, the current mask or another channel. For example, select roughness greater than 0.6 and soften the edge.

**Reuse a mask**　Right-click a layer and choose 保存为智能蒙版. The personal library saves the effect stack and its images, excluding the base grayscale map and base strokes. Remove anchor references before saving. Applying a preset appends its effects to the selected layer and preserves the existing mask.

**Rebake one map**　Select a single map in 网格贴图. Existing references stay intact unless you select an old image under 替换引用 for the current texture set. In addition to AO, curvature and ID, you can bake position, world-space face normals and thickness. Thickness measures distance inward along the face normal. Rays that miss on open surfaces give black pixels.

**Compare masks**　Choose 蒙版对比 in mask properties, pick a channel and drag the divider. The left side shows the composite with the mask disabled and the right side shows it enabled. Previewing leaves the project unchanged.

**Fill and paint**　Add a fill or paint effect to the color or mask stack. Fill sets a solid color or gray value. Click 视口绘制 to paint directly on the model. The eraser only removes strokes from this effect. Color effects operate within existing color coverage. Finish the UV layout first as effect strokes use the current UVs.

Choose a channel above the stack and hover over a thumbnail for a larger preview. A dash indicates a disabled channel. All channels shows the first enabled channel on each layer. Switch between the layer and its mask in the inspector header.

Click the count beside a thumbnail to expand or collapse effects. This preference stays on this device. Color effects show 颜色, while mask effects show a blend mode. Click a name to edit parameters. Delete removes the selected effect only.

- Drag a layer name or content thumbnail to reorder layers. Drag a mask to move it or hold Alt to copy it.
- Within one layer and effect type, drag an effect name or inspector grip to reorder, or hold Alt to copy. You can drag between these views. Effects run from bottom to top.

## Share a finish across texture sets

Right-click a fill layer or folder and instance it into one or all other texture sets. For example, create a camouflage fill in Porcelain and link it to Signal and Graphite on M-01. Editing color, maps, roughness, blending, opacity, color effects or projection on any instance updates the others.

Individual fill instances start without a mask. Folders include the current children, local copies of their grayscale masks and remapped internal anchor links. Select geometry again in the target texture set. Names, visibility, masks, brush strokes and subsequent hierarchy changes stay local.

Open 实例关系 to jump to a peer or detach it while preserving its appearance. Detaching a folder also disconnects the corresponding descendants. Ordinary duplicates remain independent.

## Adjust fill projection

With triplanar, cylindrical, spherical or warp mapping, click 视口调整投影 and drag the move, rotate or scale handles. Warp also offers four corner handles and a bend control. Apply commits the entire adjustment as one action. Esc discards it.

Choose a textured or node-based fill. Under Fill Projection, use cylindrical mapping for wrapped bands or spherical mapping for rounded parts. Rotate to move the seam and offset the center. Warp adjusts the X and Y offsets of four corners on a projection plane plus a bend control. Reset restores the defaults for the current mode.

## Browse materials

Move the pointer over a material sphere to inspect reflections. Star project materials, assign categories and filter the shelf. Drop a material on a texture set name to add a fill at the top, or drop into the layer list to choose a position. Personal materials are copied into the project. The sphere is a fast approximation. Check complex node graphs on the model.

## Link weathering to a marking

1. Right-click the fill, decal or paint layer carrying the marking and add an anchor. Keep the source color channel enabled.
2. Add a fill above it in the same folder. Set the exposed metal color and roughness. Add an anchor reference to its mask and sample the marking’s color coverage. Use luminance if the effect should vary with brightness.
3. Extract the outline with a mask filter, then multiply it by the chipping generator. Hold `Alt` and click the mask to inspect it. Edits to the original marking update the wear.

Anchor references can also sample mask gray, metallic, roughness, height, opacity or ambient occlusion. Enable the sampled material channel on the source. Open 锚点引用 to jump between sources and consumers. The reference inspector also provides a direct link to the source.

Right-click a layer to add blur, sharpen, dilate or erode. Drag filters to reorder them, adjust strength or disable them. Use 滤镜通道 to target color, metallic, roughness, height, opacity or ambient occlusion. Set that channel’s blend mode to 穿透 to filter the composite below. A radius of 1 at 1K spans 4 pixels at 4K.

Chipping favors convex edges and rust favors recesses. Adjust streaks for oil and surface direction for dust. Lower the threshold for more coverage or change the seed for a different pattern.

## Assign a material to one face

In the modeling viewport, select a cube, press `Tab` and `3`, then click a face. Press `F3` and search for “Assign Material”. Choose an existing material or create a solid color. Only the selected faces change.

Object duplicates share materials by default. To recolor just the copy, select it, choose 物体 → 指定材质 → 独立副本 and choose which slots to copy. Add a fill layer in the corresponding texture set.

The copy retains references to the original tile images. When the moved faces, their order within the original object’s mesh and their starting UVs still match, subsequent UV edits resample unchanged maps directly from those originals.

![Two versions of the cube. Both retain the orange face. Only the duplicate's gray surface has turned blue.](assets/manual-material.jpg)

Layers and nodes can be edited independently. Image assets and library references remain shared. Press `Shift + G` in Object mode to select objects using the same active material.

## Draw a constant-width frame on M-01

For a fill layer with a single solid rectangular UV mask, right-click the layer and choose 转换为参数化图形 (Convert to Parametric Shape). Confirm with 替换并转换. The inspector now shows 编辑参数化图形 (Edit Parametric Shape). The conversion command lives in the context menu.

1. Use a copy with the original UVs. Select `Porcelain` and add 参数化图形 in the Material workspace. Click the side panel on the model or choose island 9 from the list. The printable surface should measure 220 × 79 mm.
2. Choose 边框 and 毫米. Set width to 206, height to 67, corner cut to 6, line width to 2, and color to `#00777F`. Check physical proportions in 正视 and pixel placement in UV 贴图.
3. Set the mirror axis to X and click 对侧. Confirm island 12 and create the two markings. Each side gets an independent layer. Automatic pairing requires a unique matching plane.

{{marks}}

Millimeters and percentages use the measured plane when available. Pixel units use the 4096 × 4096 atlas. If a reliable plane cannot be measured, use pixels or select a smaller area. A marking that has followed a UV repack keeps its appearance. Rebuild it on the new UVs to change its contour.

## Paint on different texture sets

Select a texture set in the upper right of the Material workspace. The layer list follows your choice. Switching sets leaves the project and undo history untouched.

1. In M-01, choose `Signal` for the orange leg panels. Add a paint layer and brush over a panel, or add a decal.
2. Add a mask to the layer or group several layers. Switch to `Porcelain` and inspect the separate layer stack for the white body.
3. Return to `Signal` to continue painting. Select the decal layer there to adjust its placement.

![The Signal texture set on M-01 with the reflective strip and paint layers on the right.](assets/manual-signal.jpg)

### Preserve a second UV set in a GLB

Painting uses the first UV set (`TEXCOORD_0`). If base color uses a second set, turn off **Base Color** and **Opacity** on the fill layer and enable only **Roughness** or **Metallic** to adjust reflections. If the packed metallic and roughness map uses the second set, turn both channels off when recoloring.

For a layer stack without UDIM tiles, unedited maps on the second UV set keep their original coordinates and texture transforms. Check the viewport after switching sets, or inspect the exported GLB. To paint those maps directly, first bake them onto the first UV set in an external tool. Separate paint PNGs use the first set. Use GLB to transfer both coordinate sets.

Import a GLB with textures and edit a different texture set. The viewport and exported GLB keep the primary material’s original images, rotation, scale and normal strength while its imported layer, model, color space and texture layout stay unchanged. Hiding or editing the imported layer switches to the painted result. Undo restores the source material. Hiding a new emission layer also restores the original HDR glow.

Path tracing supports UV0 and one additional UV set per mesh. Each mesh may use a different additional set. If maps on the same mesh reference a third set, bake them onto one of the first two before rendering.

For cutouts such as wire mesh, compare the image with the object ID pass in a multilayer EXR. Base color and opacity maps can use different UVs and transforms. IDs sample the pixel center and use a 50% threshold on blended surfaces, so antialiased edges can differ slightly.

An unlit GLB material (`KHR_materials_unlit`) shows its base color, texture and vertex colors even in a dark scene. To make lighting affect it, disable unlit shading in the source model. Painting opacity solid white still preserves vertex opacity and the material’s original cutoff in the exported GLB.

## Align decals and draw across UV seams

Open 表面工具 (Surface Tools) above the 3D viewport in the Material workspace. To try this on M-01, select `Porcelain` and drop a PNG onto the body to create a projected decal.

Select the decal and open 投影 (Projection) in Material Properties. The viewport previews changes to the receiving surfaces.

- **Split depth**　Reduce 向外深度 toward the projector to exclude protrusions or 向内深度 into the model to exclude recesses. Turning off the split uses the inward value on both sides.
- **Maximum angle**　Limit the angle between the surface normal and the projection plane normal. New viewport decals start at 60° with 16% of the decal size on each side (minimum 0.005). On a steeper front-facing surface, the new decal aligns with the hit face. Existing decals retain their depth and the original limit of about 81.37°.
- **Occlusion**　整个模型 (Entire Model) lets foreground parts block the decal even when they cannot receive it. 仅投影范围内 (Within Projection) ignores blockers beyond the outward limit, allowing the design to continue behind a protruding part. Use Component Protection to exclude separate parts on the same plane.

**Checking coverage**　On a static GLB, open 投影预检 under Projection for a spatial decal, or 覆盖预检 under Geometry Mask for the current fill mask. A quick preview appears first. Component selection becomes available after a 4K sampling pass. This does not resize the texture. The tool supports one 0–1 UV tile in the active texture set.

Green shows coverage and red marks protected UVs and pending exclusions. Blue marks shared UVs reached by a fill mask. The shared count includes each affected connected component. Bulk selection skips these components. Orange flags small parts for review, and violet lines mark ink crossing inward folds. Yellow flags stretch of 2× or greater, or a line that spans fewer than two pixels along the weakest axis. Hover to read density and component coverage. The estimate assumes metre units and cannot detect blur in the original artwork. When the War Thunder assistant recognizes an embedded source, it estimates density at the default color export size. Custom export sizes may differ.

Use 只看风险 to hide green. Click individual components or select the suggested parts and deselect exceptions. Folds are warnings only. Clicking a folded surface selects the entire connected component. 排除所选 adds an undoable mask, with a second confirmation for shared UVs. Escape discards the selection.

- Select the decal and choose 自由变换贴花 or press `Ctrl + T`. Drag on the model or UV map, use the corners to scale and the round handle to rotate. Hold `Ctrl` to bypass snapping. Hold `Alt` while dragging one decal to copy it. Select multiple projected decals or a group containing only projected decals to transform them together.
- Choose 替换高清原稿 and select a higher-resolution PNG with the same aspect ratio. Position, size and rotation stay intact.
- Choose 跨缝钢笔. Place anchors on the model or UV map and drag handles to adjust curves. Paths split at seams between neighbouring faces on separate islands. Close a path to enable fill. Press `Enter` to apply or `Esc` to cancel.
- Choose 检查贴图 and click a result to locate a colour mismatch, edge bleed or potential back projection. The check samples visible surfaces of the current material using a 512-pixel preview. Inspect fine lines at full resolution.

Use the menu if your browser reserves the shortcut for opening a tab. Zoom the UV map with the wheel and pan with the middle mouse button.

### Optional surface tools

Enable each tool in Settings under Extensions. Open 表面工具 above the 3D viewport in the Material workspace. These tools start disabled. War Thunder export, Blind review and Photo studio are adapted from [Chromove by HAREKAZE-467](https://github.com/HAREKAZE-467/Chromove).

- **战雷涂装助手 (War Thunder assistant)**. Masks and projections skip separate fasteners, hinges and catches by default. Check the blue protected areas before placing a design. Alt-click a candidate in the preview to allow or protect that piece. Changing the selection, pattern or protection mode clears exceptions. Original texture protection and shared UV checks still apply. Bolts joined to the armour mesh may be missed. Older presets keep automatic protection off.
  - In 部件蒙版 (part mask), expand 同色紧固件 (matching fasteners). Hover to locate a group, then check it or Alt-click one member to fill the entire group with the part colour. Members must belong to one object and cover exactly the same set of at least four texels, with no outside overlap. Leave global UV reuse off. Toggling 仅可见面 (visible faces only) clears part-mask exceptions and enabling it disables group fills. Artwork projections never inherit these exceptions.
  - 三视图排版 (three-view layout) creates 2D proofs. Load a portrait and mark both eyes and the mouth, or reuse the artwork and box from 板面贴合. Enter a title and optionally a subtitle, identifier, barrel word and accent colour. Generate the sheets, switch between left, right and top, and toggle 显示落点 to see placement boxes. Click a sheet for full size or use 换一组落点 to try another arrangement. Export individual transparent PNGs before closing. Drafts are temporary and do not change the project.
  - The planner checks visible geometry on the original +X forward WT model. Side views use landscape orientation. The top view uses portrait orientation with the nose up and artwork and text upright. Verify wheel, barrel and fitting classifications visually. Barrel lettering appears on the sides only. Grey reserved areas are placeholders. Check missing items and alignment warnings. The sheets do not verify shared UVs, seam continuity or in-game appearance.
  - In 板面贴合 (panel projection), load artwork and choose 框选五官. Draw one box around both eyes and the mouth. The assistant suggests up to three areas based on the box proportions and rotation. After selecting a panel, hover over a numbered option next to 五官移入 to preview its location. Click to place the marked area at its current size, shrinking only as needed. Mark a new box when replacing the image.
  - For a continuous design across panels, enable 跨部件连续投射 and confirm the target panels before placing the face. The cyan outline appears only in the preview. Seams, occlusion, shared UVs or clipping inside the box block writing. Hair and clothing outside the box can cross seams. Review stroke warnings separately. 保护精细图案 adds a check of the entire design. The analysis uses the original model from the current direction, so inspect the final result before exporting.
- **战雷涂装导出 (War Thunder export)**. Select texture sets, enter the game texture names and optionally paste a BLK template. The default outputs are colour (`_c`) and material (`_n`). Material RGBA stores smoothness, normal X, metallic and normal Y. Review the mappings. Unmatched entries block export unless explicitly excluded. The ZIP contains a BLK and uncompressed DDS files with complete mip chains. Use a single tile per texture set, up to 4096 pixels. File and reference checks do not verify in-game appearance.
- **AI 候选盲选 (Blind review)**. Select two project images or local PNGs. Score each of the five criteria for both randomly ordered options and choose A or B to reveal their sources. Reviews are stored locally and can be exported as JSON. Confirm to add the winning image as a UV decal on the current material. This tool does not call a generation service.
- **摄影棚与海报 (Photo studio and posters)**. On M-01, drag the preview to orbit and scroll to change distance. Choose a studio shot, poster or two-view layout. Adjust lighting, background and captions. Export PNG or choose 保存到绘制 to create an editable layered document. The subject and shadow are snapshots. Shoot again after editing the model. UDIM models use the same per-tile color and material channels as the viewport. The studio picks a texture resolution based on available GPU memory and shows it below the preview. You can select 512 px through 4K manually without changing the frame or output size. Tiles in one material share a preview atlas up to 4096 px across, so larger sets may show less detail per tile. Source maps stay intact.

## Isolate neighboring parts in normal baking

Name matching objects in both models, for example `Door_low` and `Door_high`. Select the high mesh and enable 按物体名配对. To control projection origins locally, move vertices outward on a copy of the low mesh and load it as 投射外壳. Keep node, vertex and triangle order intact in the cage GLB. Check coverage at low resolution first.

Select the high mesh and cage, then expand the preview and drag to inspect the blue wireframe. Disable layer creation for test bakes. Red marks misses and green marks hits. Set the radius and strength, click trouble spots and bake again to steer local rays toward the low mesh face normals. Closing the dialog or changing models clears the correction points. For widespread misses, check alignment, cage and ray distances first.

## Paint along a path

Expand UDIM in Texture Sets and choose Path Material (路径材质) under 3D Brush. Select a tile color, diameter and stamp. Spacing is a percentage of the diameter and angle is relative to the tangent. Turn smoothing off for sharp corners. Choose rivets, stitching, welds or warning stripes.

Brush nodes connect random, wave, ramp or alternating signals to rotation, size, tint, height or roughness. For two alternating colors, connect Alternating to Tint at 100% gain and set a secondary color. Reusing the same seed and path produces the same variation. Enable additional channels before dragging in Viewport Paint. Releasing the pointer rasterizes the path into separate tile and channel layers, with a single undo step. Path controls are not editable after painting.

## Add depth to a mask

Right-click a layer and choose 蒙版立体边缘. Pick the mask or base color coverage. Thickness and rim affect height, negative values carve grooves and contact shadow affects ambient occlusion. Zero omits that layer. Generated layers use ordinary editable effects linked to the source anchor. Include the anchor in the same folder when saving a smart material.

## Publish smart material controls

Right-click a folder and choose 智能材质参数. Name child properties to expose them. Give multiple colors the same name to edit them together. Keep color and scalar names distinct. You can link independent fill constants, opacity and the distribution thresholds of rust and chipping generators. Clear a name to unbind. Apply, then save the folder to your personal library.

## Custom texture output

Choose 模板 in Texture Sets. Assign each RGBA lane to a component or constant, with optional inversion. ORM packs occlusion, roughness and metallic in RGB. All PNG settings are lossless. DDS offers uncompressed or lossy BC3, both with mipmaps. No game plugin is required.

Names support `{project}`, `{set}`, `{name}`, `{size}` and `{udim}`. Extensions are automatic. Include the tile number for multiple tiles. Saving replaces the same local preset name. Export JSON to share, then import and save it on the other device.

## Rain, splashes and drips

Expand UDIM in Texture Sets, choose the path material brush, and pick rain, mud or liquid from the particle stamps. Start with an 18 px diameter, activate viewport painting and drag across a visible surface. Spread controls scattering. Gravity controls fall distance. At 0° particles fall down the screen. Reuse the same brush node seed and path for repeatable marks. These are projected marks stored on the tile. They do not continue to flow after the stroke.

In the shader editor, open Textures and try ridged noise for rocky edges, turbulence for mottled dirt or warped noise for irregular swirls. Connect Value to roughness, or use a color ramp before base color.

## Review materials and replace maps

Select a material in Texture Sets.

- **Material sphere** uses the stack's base color, metalness, roughness and normal maps. Drag horizontally to rotate all four lighting previews together. The lighting is approximate and leaves scene lights untouched.
- **PBR check** counts visible, nontransparent texels inside UV coverage. Start at 512 and verify at 4K. Toggle rules and hover for UV coordinates. A display cell can contain multiple warnings. Counts refer to source texels. Intermediate metalness can indicate a valid blend. Checks never change the material.
- **Map manager** lists references under each filename. Choose replacements individually or match by name. Confirm up to 16 PNG, JPEG, WebP or TGA files in one undoable edit. Original files are retained. Resolve duplicate filenames manually. Locked layers and painted tile composites are protected. Keep UDIM dimensions unchanged.

## Check custom mip levels

Install and enable a [compatible preview plugin](https://github.com/bfftp0502/arachne-mipmap-preview). Open a model with UVs, then click the stacked layers icon next to Material Preview. Choose a DDS file and a material slot. Zoom out to inspect the mip levels. Click again to restore the original material. The preview leaves the project and exports unchanged. Each viewport accepts up to 128 MiB of mip pixel data.

## Check highlights and normals without moving the camera

In Material Preview or Render Preview, open the arrow beside the shading icons and choose 预览后端 → 漆面校对. Lower the sun and drag 太阳方位 to watch highlights move across seams, rivets and painted panels.

If a groove looks raised, toggle 反转法线 Y to compare the green channel direction of tangent-space normal maps. This leaves geometry, textures and the saved project untouched. It has no effect on a height map alone.

Enable 左右对照 to compare the real-time material on the left with proof lighting on the right. Both sides share the current camera. Drag the divider over a highlight or double-click to center it. With the divider focused, arrow keys move it by 2%. Hold Shift to move by 10%.

To compare reflections and shadows, enable 左侧使用路径追踪. The left view follows viewport sampling and 使用工程布光 (project lighting). Moving the proof light on the right keeps accumulated samples on the left. While tracing is paused, compiling or unavailable, the left side temporarily shows the real-time material. Hover over the divider to see which view is active on each side.

Switch back to 实时材质 (real-time material) or 路径追踪 (path tracing) to exit. The proof light only affects this viewport. Final renders and animation exports keep their own settings.
