# 2D drawing

Build markings, shapes and gradients on separate layers. Keep the source layers editable when assigning the image to a material.

## Canvas and color space

In Drawing (绘制), choose 新建图像. Each side supports 1–4096 pixels with 8-bit drawing layers. 文件 → 打开图像 accepts PNG, JPEG, WebP and single-page TIFF.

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
