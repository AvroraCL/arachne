# 2D drawing

Build markings, shapes and gradients on separate layers. Keep the source layers editable when assigning the image to a material.

For a material layer, see [editing a mask copy](retouch.html).

## Canvas and color space

In Drawing (绘制), choose 新建图像. Each side supports 1–8192 pixels. For smooth gradients choose 16 in PNG 位深. Keep the gradient layer and paint on a separate layer above it. Save the project to preserve editable layers.

The preview uses up to 4096 pixels per side. Choose 16 位 PNG（工作空间） to export at full resolution in the working color space. 文件 → 导入图像 accepts PNG, JPEG, WebP and single-page TIFF.

| Use | Suggested space |
| --- | --- |
| Standard displays | sRGB |
| Wide-gamut artwork | Display P3 |
| Linear compositing | Linear sRGB or ACEScg |
| Roughness, normals and masks | Data (linear) |

数据（线性）keeps channel values unchanged, so 128 in a roughness map stays 128. Use 转换为关联副本 to preserve appearance during conversion. Changing the assigned space directly reinterprets the existing values.

You can open or place 8K PNGs larger than 24 MiB. Arachne checks the dimensions, channels and depth before importing. Use a 16-bit PNG for smooth transparent gradients and keep the original file and color profile.

**Non-destructive levels.** In 图像图层 (Image Layers), choose 新建调整图层 → 色阶 (New Adjustment Layer → Levels). Drag the black, gray and white handles below the histogram to preview contrast and midtones. Press Esc to cancel a drag. Choose a single channel to adjust its color. 自动色阶 (Auto Levels) estimates black and white points from the current canvas preview, ignoring transparent pixels and trimming 0.1% from each tail. Midtones and output levels are preserved.

## Draw an identification stripe

1. Press `U` for shapes and `Shift + U` to switch between rectangles and ellipses. Drag a narrow rectangle.
2. Change width, height, radius and fill in image properties. Select the region for the transition and press `G` to drag a gradient. Hold `Shift` for 45° increments.
3. Hide the gradient layer to verify that the shape remains. Adjust gradient endpoints or use image properties to refine the transition.

**Paint over editable artwork.** In the color view, select one visible, unlocked text, placed image, shape, adjustment or gradient layer. Press `B` and paint. The first stroke creates a transparent pixel layer above the artwork. Press `Esc` before releasing the pointer to cancel without leaving an empty layer. Undoing the first stroke also removes the new layer. When the mask thumbnail is selected, the brush still paints directly on the mask.

**Merge large boards.** If the long edge exceeds 4096 pixels, Merge Down, Merge Selected Layers, Rasterize Layer and Stamp Visible keep the original resolution in a 16-bit image layer. Press `B` and paint to create a pixel layer above it. Use Stamp Visible to keep the original layers hidden in the document.

**Draw a straight line.** After painting, hold `Shift` and move the pointer on the same board and layer. A dashed guide shows the line from the previous endpoint. Click to paint the line or release `Shift` to dismiss the guide.

## Assign to a material

Apply the document to the desired material channel and check seams in 3D. Try an obvious color change to check the binding. For an independent experiment use 图像属性 → 复制图像. The material still references the original.

The download button saves a PNG. Before web delivery, enable 画布视图 → sRGB 色域警告. Orange marks colors at risk of clipping in sRGB.


## Edit individual RGBA channels

Open a color document and click Channels above the canvas. Select `R`, `G`, `B` or `A` for a grayscale view, then choose RGBA to return to the composite. Grayscale documents support separate alpha editing.

1. To copy red into green, choose `R` and click Copy. Choose `G` and click Paste and Replace. The workbench keeps a temporary grayscale copy.
2. To make part of the image transparent, choose `A`, set the gray value to 0, click Paint A Channel and brush over the area. A value of 255 means fully opaque. The red, green and blue values stay intact.
3. Channel strokes and replacements live on separate layers. Hide the layer to compare against the original. You can also export the selected channel as a grayscale PNG or replace it from a PNG. Transparent areas of the PNG leave existing values intact.

![Checking the red channel on a 512 × 512 test canvas made from the M-01 lettering artwork.](assets/manual-channels.jpg)

## Arrange a set of markings

1. Press V for Move. Select layers or groups and open 对齐与分布 (Align and distribute). Hover to preview or press Esc to cancel. Align one mark to the board or a selection. With multiple marks, pin the active layer or center the arrangement as a unit.
2. Select at least two items, choose 自定义间距 (Custom spacing), pick a direction and enter the gap between edges. A gap of 8.5 px leaves space. A gap of −6 px overlaps adjacent items by six pixels. The unit is based on the board's output size.
3. Pin the first, last or active item. A single locked item becomes the anchor automatically. The copy option duplicates only items that will move. Right-click the selection to lock positions or entire layers together. Undo restores the batch in one step.

## Quick masks and transforms

**Trace a selection with the pen.** Press P. If shape nodes are visible, choose 切到工作路径 (Switch to work path). Click to add anchors and drag to pull out curves. With at least two anchors, click the first anchor or press Enter to close the path. Press Enter again to turn it into a selection. Esc cancels a drag in progress or ends an open path between clicks. Choose 保存路径 (Save path) to edit it again after reopening the project.

With the pen active, Delete and Backspace only remove the selected anchor. To clear selected pixels from a pixel layer, press M to return to the selection tool, then press Delete.

**Load a selection from a layer.** Hold Ctrl (⌘ on Mac) and click a layer or mask thumbnail. Also hold Shift to add, Alt to subtract, or both to intersect. On the selection toolbar, 创建蒙版 keeps the selected area visible and 蒙版隐藏 hides it. If the layer already has a mask, 蒙版显示 or 蒙版隐藏 changes just the selected area.

On boards larger than 4K or at 16-bit depth, create a mask directly from a placed image’s transparency or an unmodified bitmap mask to preserve fine lines and soft edges. This works with rotated, mirrored or stretched images and inverted selections. When artwork extends beyond the board, only the visible area is saved as a 16-bit grayscale mask. Moving the mask later keeps the cropped pixels hidden. The original image layer stays intact.

On a native 8K board, you can select a fine line alongside a broad shape. The selection bar reports the bounds in original pixels. The outline is a preview. Creating a mask directly uses the original transparency or grayscale values.

On a native-size 8K or 16-bit board, load a selection from a placed image’s transparency or an unmodified bitmap mask. Use 已存选区 (Saved Selections) to store a separate 16-bit grayscale snapshot in the project. The selection keeps its position, grayscale values and feather radius even if you move or delete the source layer. If you resize or reposition the canvas, restore the original canvas first. Older selections retain their original precision.

**Fill fine detail.** After loading a selection, press M and open 修改选区 (Modify Selection). When available, 新建精确填充层 (New Precise Fill Layer) creates a solid shape in the foreground color and uses the original transparency or grayscale as its mask. You can then edit the color and mask separately. Regular Fill still paints on the current layer’s editing grid.

On a native 8K board, load a selection from a placed image or bitmap mask. Drag the selection or nudge it by one pixel with an arrow key. Hold Shift to move ten pixels. You can move a combined selection and then add more selections. Moving a cropped selection keeps the original off-board pixels hidden.

On a native 8K board, use the modifiers above to add, subtract or intersect selections from placed images and unmodified bitmap masks. Creating a mask or precise fill layer combines the original samples into one 16-bit grayscale mask. Undo restores the previous state in one step.

For soft edges, move or combine selections first, then set 羽化 (Feather) and create a mask or a precise fill layer. You can adjust feathering in the mask properties or set it to 0 to restore the original edge.

Warping, editing an already feathered selection or combining it with a regular selection still uses the editing grid. Layer effects, mask strokes and gradients can also require resampling. Zoom in to check fine detail.

1. Open an image in Drawing and press Q. Paint with 选入 to include pixels or 保护 to protect them. Red marks protected areas. Press X to switch between the two modes.
2. Press Q again to apply the selection. Test a fill on a copy to check the edges.
3. In Free Transform, unlink width and height to enter independent percentages. Link them again to preserve the aspect ratio.

**Create a layer mask from an image.** Right-click one layer or group and choose 从图片添加蒙版 (Add mask from image). Choose a project image. 灰度 (Grayscale) uses brightness multiplied by opacity. 透明度 (Alpha) uses only the opacity channel, which works well for logos on transparent backgrounds.

Right-click an existing mask and choose 替换蒙版底图 (Replace mask source) to keep its brush strokes, gradients and settings. 导出蒙版 PNG (Export mask PNG) saves a separate grayscale image at the board size, including density and feather, even when the mask is disabled.

**Move a mask.** Select its thumbnail, press V and drag on the canvas. The chain links the mask and artwork so they move together. Click it to unlink and move just the mask. The transform box follows the bitmap bounds. Masks with strokes, gradients or warps use the board bounds. Shift-click the thumbnail to toggle the mask. A red cross indicates a disabled mask. Alt-click to view it on its own.

**Move a mask between layers.** Drag its thumbnail onto another layer on the same board. Hold Alt (Option on Mac) to copy it. You can also right-click to choose 复制蒙版 (Copy mask), then right-click the destination and choose 粘贴蒙版 (Paste mask). Copy again if the source mask changes. Locked layers can only serve as copy sources. Overwriting an existing mask requires confirmation and can be undone.

**Apply a mask.** Right-click an enabled mask and choose 应用图层蒙版 (Apply layer mask) to write coverage into transparency and remove the separate mask. Layer styles, blending and clipping remain editable. 应用到副本 (Apply to copy) hides the editable original so the copies do not overlap. Either change is one undo step.

Unlock the layer and its transparency first. For text, shapes, gradients, linked content or artwork extending outside the editing grid, use a copy to retain the source. Pixel layers remain paintable. On boards exceeding 4096 pixels on either side, pixel layers can only be applied to a copy, placed as a high-resolution image. Use 盖印可见图层 (Stamp visible) for groups, adjustments and single-channel layers.

For command-line export, replace `ID`, `BOARD` and `LAYER` with the project, board and layer IDs.

```sh
arachne image export --project ID --document BOARD --mask-layer LAYER --output mask.png
```

## Compare design variations

Open 图层复合 (Layer Comps), choose visibility, position or appearance, then name and save a variation. After making adjustments, switch back to compare. Comps restore only the selected properties. Save a project copy before overwriting pixels.

Shift+Tab toggles the right dock. To retouch a material layer separately, right-click it and choose 在绘制工作区编辑副本. Apply the copy back to the material when ready.

## Crop and straighten a scan

1. Open a project and import the scan with File → Import Image. Press `C` to crop. Choose a free aspect ratio or keep the original ratio.
2. Choose Straighten and drag a long line along a row of text or a vertical paper edge. Longer lines reduce the effect of small endpoint errors.
3. Review the corners, dimensions and angle. Reset if the guide was off. Applying a rotated crop creates a linked copy. Switch to the original to inspect the excluded edges.

## Restore hidden tools

Use the overflow button on the left to customize the toolbar. Drag tools or move them with the arrows, toggle the eye and apply. Hidden tools keep their shortcuts. Clear the grouping option to display adjacent tools separately.

The layout is stored locally. After restoring defaults, click Apply. If both Layers and Properties are missing on the right, press `Shift + Tab` in Drawing.

{{development}}

## Copy or link artwork across boards

**Inspect the canvas.** Drag with the middle mouse button to pan. Scroll to zoom around the pointer, even while dragging. Press `Esc` before releasing the button to restore the previous position and zoom.

Open 画板总览 (Board overview) beside the image name. Click a thumbnail to switch boards. You can also create, duplicate or rename a board here. For landscape and portrait posters, decide which elements should stay in sync.

- For independent headlines, select the layers or group, right-click and choose 复制到画板 (Copy to board), then pick the destination. Include the base of any clipping stack. Copies remain editable. Existing linked instances in a copied group still point to their originals.
- For a shared logo, open the destination poster first. In the overview, click the chain under the logo board. Double-click the linked layer thumbnail to edit the original and update every poster that uses it. Circular references are blocked. Copying or linking between color and linear data boards is also blocked.

## Link a rendered background

In Render Result, click 送至绘制 (Send to Drawing) to keep a snapshot. For automatic updates, use the arrow beside it. Choose 新建关联画板 (New linked board) or 关联到已有画板 (Link to an existing board) and select a poster. Add a new layer or replace a regular image layer of the same aspect ratio to keep its position, transform and mask. Keep titles and logos on separate layers.

After the built-in renderer produces a multilayer EXR, choose 分通道送至绘制 (Send passes to Drawing) in the same menu. 全部通道 (All passes) keeps the beauty image visible and adds five hidden data layers. You can also place or link a single pass for world normals, depth, key-light occlusion, object IDs or material IDs. Drawing uses 16-bit derived images. Save 通道 EXR separately to keep the original floating-point data.

To recolor a housing, click the arrow beside 送至绘制 (Send to Drawing) and choose 按物体或材质着色 (Color an object or material). Choose the object or material channel, search by name or ID, then set a color and destination board. Click 创建着色层 (Create color layer). A new board keeps the beauty image underneath. Hide the color layer to compare, or edit 图层样式 → 颜色叠加 (Layer Styles → Color Overlay).

To select several targets, choose a target and color, click 加入批量 (Add to batch), then add more objects or materials. Click a swatch to edit it or × to remove a target. Only the listed targets are included. Each gets a separate layer with later additions above earlier ones. Undo once to remove the batch.

The mask uses the frontmost ID at each pixel and retains the beauty image’s edge transparency. Enable 跟随重新渲染 (Follow new renders) to refit the mask after a camera move. Use a unique name and keep rendering multilayer EXRs. For duplicate names, select a numeric ID and leave linking off. Numbers can change between frames.

Only a successful, full-frame single still updates linked backgrounds. Retried jobs, region renders, separate view layers and camera batches do not trigger updates. The previous image stays in place if the layer or a parent group is locked, the aspect ratio changes, or someone edits the project during rendering. To keep the current frame, right-click its layer and choose 取消关联渲染底图 (Unlink rendered background). The image remains on the board.

## Edit and export SVG

Open the SVG as a new board or drag it onto an existing one. Select a regular shape layer and press P to show its anchors. Hold Alt to move one handle independently. If you are editing a work path, click 编辑形状节点 (Edit shape nodes) to return to the shape.

Single-line, solid-color `<text>` imports as editable type. Double-click the layer thumbnail to change the wording. The start, middle or end anchor stays on its original baseline. Use the bundled Source Han Sans SC and IBM Plex Mono faces or add a project font before import. A missing font, weight or glyph cancels the entire import. Outline multiline, path, styled-run and stroked text first. SVG export keeps these labels and their font names. Recipients need the same fonts installed.

An embedded static PNG imports as an image layer. Move, rotate or resize each copy independently. SVG export embeds a repeated image only once. Keep the SVG within 24 MiB and each PNG within 8192 pixels on either axis. Embed the files in the source editor. Arachne will not fetch local or remote links.

When placing an SVG on a larger board, the SVG 画框 (SVG frame) group mask hides artwork beyond the original frame. Disable the mask to reframe the artwork. Use `clipPathUnits="objectBoundingBox"` for an image or a group of images and paths. For browser compatibility use fractions from 0 to 1, such as `0.25` for one quarter. Use absolute clipping coordinates for groups containing text.

**Check the full image before sharing.** An SVG includes the original PNG file. Recipients can recover pixels outside a crop or behind a mask. Remove sensitive pixels permanently first or share only a reviewed, flattened PNG.

Within one SVG, `<use>` can reuse shapes in `<defs>` and symbols defined with `<symbol>`. Each instance becomes independently editable. You can recolor it, move it or edit its nodes. A simple `<clipPath>` becomes a group mask with editable paths inside. Undo once to remove the entire imported sheet.

The importer reads embedded `<style>` rules for tags, classes, IDs, descendants and direct children. For example, if several shapes share the fill from `.st0`, you can recolor just one after import. Export writes each layer’s appearance without the original stylesheet or instance links. Gradients are limited to two opaque stops on a linear ramp. For external references, dynamic styles or complex clips, expand the appearance in the source editor and save a static SVG.

Select two closed shapes in the same group and right-click 路径布尔 (Path boolean). For example, place a circle above a shield and choose 下层减上层 (Subtract upper from lower) to cut a hole. The originals are hidden. Use the arrow beside Export PNG to choose 矢量画板 SVG (Vector board) or 选中路径 SVG (Selected paths). Use PNG for a composite with brush strokes, bitmap masks or layer effects.

## Deliver boards and layer comps in a batch

Check the comp badges before exporting. 已修改 (Modified) means the recorded properties differ from the current board. Update the comp only if you want to overwrite it. Preview the result if you see 图层缺失 (Missing layers) or 含新图层 (New layers).

Open 批量导出 (Batch export) in Board overview. Select individual comps, current boards or both. Keep the source bit depth or choose 8-bit or 16-bit PNG, then click 导出 ZIP (Export ZIP). Duplicate names get unique suffixes. You can cancel during export. Restart the export if the project changes. See the [board CLI examples](cli.html#s24) for automation.

## Exchange layered copies with PSD or OpenRaster

On an sRGB board, external PSD and ORA layers blend in sRGB by default. If the source uses linear light, select the layer and set 图像属性 → 混合空间 (Image properties → Blend space) to 线性光 (Linear light). For white at 50% opacity over black, the sRGB result is about 128 and the linear result is about 188. Switching affects only that layer and can be undone.

Arachne records each layer’s blend space in a layered copy. Other editors may ignore or remove this information. Compare the file to a flattened PNG in the receiving application, especially around translucent edges, overlapping colors and shadows.

1. Choose 文件 → 导入图像 (File → Import image), click 打开图像 (Open image) in an empty Drawing area, or drop a `.psd` or `.ora` file onto the editor. Each import opens a new board. Undo once to remove that import.
2. Expand groups in 图像图层 (Image layers) to check stacking order, visibility, offsets, opacity and blending. Retain the source file. Each import is limited to 512 MiB. Boards and individual layer images support up to 8192 pixels per side. Save PSD files as 8-bit or 16-bit RGB. Large Document Format (PSB) is unsupported. OpenRaster accepts 8-bit and 16-bit still PNG layers. The highest layer precision determines the board depth.
3. Click the arrow beside 导出 PNG (Export PNG) and choose 分层 PSD (Layered PSD) or 分层 OpenRaster (Layered OpenRaster). Both copies use the board depth and retain groups, hidden layers and common blend modes. Text, shapes and effects are rasterized per layer. Save the Arachne project to keep text and paths editable.

**Deliver wide-gamut artwork.** The default sRGB copy may clip colors outside sRGB. On a Display P3 board, for example, choose 颜色空间 → 保留 Display P3（嵌入 ICC） to keep the board profile. PSD embeds the ICC profile in the file. OpenRaster embeds it in the individual layer PNGs and the merged image. Open the copy in an ICC-aware application. For a round trip, import into a project with the same working space.

**Allow room for reframing.** Placed images normally stop at the board edges. When the recipient needs to move them, choose 画板外像素 → 保留原尺寸置入图层. This shares source pixels beyond the visible crop for pixel-aligned images at native size. Transformed or styled layers still use the board bounds, as do OpenRaster layers with active masks. With matching color profiles and bit depths, RGBA layers can retain colors in fully transparent pixels. Check hidden colors and off-board content before sharing.

**Reopen for edits.** Both formats carry layer and group locks, position locks and color tags between Arachne projects. PSD maps edit and position locks to native protection flags. A placed image cannot take a separate pixel or alpha lock. Arachne stores precise opacity, mask background and density settings in PSD XMP metadata. If those hints are missing or the standard values were changed in another editor, Arachne reads the PSD values. After editing in another application check the locks and tags before moving layers.

**Single-channel painting.** A layer that writes only R, G, B or A uses the image below. Export a composite PNG to deliver its appearance and keep the project for editing. If a PSD restricts which channels participate in blending, use its embedded composite when available.

**Choose PSD to keep bitmap masks editable.** Click the mask thumbnail on a layer or group. Paint black to hide pixels and white to reveal them, or adjust density and feather in Properties. Shift-click the thumbnail to toggle the mask. Alt-click to view it on its own. Export combines mask strokes and gradients into a grayscale bitmap that remains separate from the color layer. When you reopen a PSD in Arachne, an unlinked mask can still move independently. If another editor strips the XMP metadata, check the link before moving the layer. PSD vector masks are unsupported.

OpenRaster applies a layer mask directly to its pixels and cannot preserve group masks or clipping relationships. If a blend mode or adjustment layer blocks export, duplicate the board and merge the affected layers in the copy. For a flattened result, choose 导出 PNG.

**Open artwork with unsupported effects.** For PSD layers with active Blend If sliders or other unsupported effects, check whether the file contains a full-resolution composite. If it does, choose 打开合成副本 (Open composite copy) to view the saved appearance on a new single-layer board. Cancel leaves the project unchanged. To keep other layers editable, save a duplicate in the original application and rasterize just the unsupported layers.

The CLI keeps layers by default. Add `--composite` to `image import-layered` only if a single layer is acceptable. This leaves the source file untouched and requires the saved composite at its original resolution.
