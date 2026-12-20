# Retouch a marking mask

Try adding a short white stroke beside the M-01 marking. Work independently first and decide later whether to use the image in a material.

## Find the source and make a copy

Open [M-01](m01.html), go to Material and choose `Porcelain`. Right-click `机身 · M-01 丝印与腿号` in the layer stack and choose Edit Copy in Drawing (在绘制工作区编辑副本).

![Edit Copy in Drawing near the top of the context menu copies the available image source for this layer.](assets/guide-copy.jpg)

## Why is the canvas black and white?

This design comes from a mask. White reveals the coating, black hides it, and gray lets some through. Seeing `M-01`, `RF` and `LF` against black confirms the source. Narrow lettering in the flat image can look correct on the surface.

![Use the transparent pixel layer at upper right. Keep the source below. The document is still unbound in the lower right.](assets/guide-retouch.jpg)

## Constrain the stroke and compare

1. Select the upper pixel layer. Press `Q` for Quick Mask and use Include beneath the number. Red is protected. Press `X` to switch between protection and inclusion.
2. Press `Q` again. Set white, press `B` and paint a stroke. Deselect with `Ctrl / ⌘ + D`. Hide the upper layer to verify the original image is intact.
3. To stretch just the stroke, select its layer, press `Ctrl / ⌘ + T`, unlink the dimensions and try 120% width and 100% height. Inspect the edges after applying, or cancel with `Esc`.

## Clone or heal?

Try a textured image next. Press `S`, select a source slot and Alt/Option-click a clean area. Paint short strokes along a scratch. Enable Aligned to keep the offset across strokes. Alternate between up to five sources to avoid repeating a pattern.

Try `J` for a spot or `Shift + J` for sampled healing. Prefer cloning near crisp lettering. If a blank layer yields no sample, include the underlying layers in the sampling scope.

## Return the result to the right destination

- **Image only** — Export a PNG. Keep the layered document for future changes.
- **Mask** — Duplicate the material layer first. Use its mask image control to load the edited black-and-white image. Compare the marking with only the test layer visible.
- **Color or roughness** — Check the channel and destination fill at the top before applying. An existing map triggers a replacement label. Binding the mask as base color gives the model a black-and-white pattern.
