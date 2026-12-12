# Materials and layers

Choose a texture set, then a layer and channel. On M-01, `Porcelain` controls the shell, `Signal` the orange guards and `Photon` the illuminated rings.

## Edit a fill layer

Open Material (材质), select a texture set on the right and clear the layer search. Click the fill layer’s swatch. Toggle its eye to see which surfaces it affects.

![M-01 in Material. The right column contains texture sets, layers and active layer properties.](../../assets/material.jpg)

Press `C` to cycle channels and `M` for the full material. Hold `Shift` and drag the right mouse button to rotate the environment. Watch the width of highlights. Check roughness separately after a color-only edit.

## Add edge wear

1. Add a mask to a fill layer and select the mask thumbnail. Under 蒙版效果 add 边缘磨损.
2. Choose convex edges, adjust width and softness, and `Alt`-click the mask to inspect it in grayscale.
3. Add 表面噪声 with 相减 (subtract) to break up uniform wear. Effects run from bottom to top. For final brush corrections set 手绘修正 to 在效果后.

## Control reflections with nodes

Switch an area to 材质节点编辑器. From 添加 create a noise texture (噪声纹理) and a color ramp (颜色渐变).

- Connect the noise value to the ramp value and to the Roughness input of the basic PBR shader.
- Connect the ramp color to the PBR Color input. Change noise scale for pattern density and adjust ramp stops for colors.

Color and highlights now follow the same pattern. Edit the source map or node for a driven parameter.

## Reuse a material

Right-click a layer folder and choose 保存为智能材质. Double-click it in the personal library to apply a copy. Wear and surface noise adapt to the target model. Check UV placement for 2D graphics.
