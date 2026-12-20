# 2D drawing

Build markings, shapes and gradients on separate layers. Keep the source layers editable when assigning the image to a material.

For a material layer, see [editing a mask copy](retouch.html).

## Canvas and color space

In Drawing (绘制), choose 新建图像. Each side supports 1–8192 pixels. For smooth gradients choose 16 in PNG 位深. Keep the gradient layer and paint on a separate layer above it. Save the project to preserve editable layers.

The preview uses up to 4096 pixels per side. Choose 16 位 PNG（工作空间） to export at full resolution in the working color space. 文件 → 打开图像 accepts PNG, JPEG, WebP and single-page TIFF.

| Use | Suggested space |
| --- | --- |
| Standard displays | sRGB |
| Wide-gamut artwork | Display P3 |
| Linear compositing | Linear sRGB or ACEScg |
| Roughness, normals and masks | Data (linear) |

数据（线性）keeps channel values unchanged, so 128 in a roughness map stays 128. Use 转换为关联副本 to preserve appearance during conversion. Changing the assigned space directly reinterprets the existing values.

## Draw an identification stripe

1. Press `U` for shapes and `Shift + U` to switch between rectangles and ellipses. Drag a narrow rectangle.
2. Change width, height, radius and fill in image properties. Select the region for the transition and press `G` to drag a gradient. Hold `Shift` for 45° increments.
3. Hide the gradient layer to verify that the shape remains. Adjust gradient endpoints or use image properties to refine the transition.

## Assign to a material

Apply the document to the desired material channel and check seams in 3D. Try an obvious color change to check the binding. For an independent experiment use 图像属性 → 复制图像. The material still references the original.

The download button saves a PNG. Before web delivery, enable 画布视图 → sRGB 色域警告. Orange marks colors at risk of clipping in sRGB.


## Edit individual RGBA channels

Open a color document and click Channels above the canvas. Select `R`, `G`, `B` or `A` for a grayscale view, then choose RGBA to return to the composite. Grayscale documents support separate alpha editing.

1. To copy red into green, choose `R` and click Copy. Choose `G` and click Paste and Replace. The workbench keeps a temporary grayscale copy.
2. To make part of the image transparent, choose `A`, set the gray value to 0, click Paint A Channel and brush over the area. A value of 255 means fully opaque. The red, green and blue values stay intact.
3. Channel strokes and replacements live on separate layers. Hide the layer to compare against the original. You can also export the selected channel as a grayscale PNG or replace it from a PNG. Transparent areas of the PNG leave existing values intact.

![Checking the red channel on a 512 × 512 test canvas made from the M-01 lettering artwork.](assets/manual-channels.jpg)

## Quick masks and transforms

1. Open an image in Drawing and press Q. Paint with 选入 to include pixels or 保护 to protect them. Red marks protected areas. Press X to switch between the two modes.
2. Press Q again to apply the selection. Test a fill on a copy to check the edges.
3. In Free Transform, unlink width and height to enter independent percentages. Link them again to preserve the aspect ratio.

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
