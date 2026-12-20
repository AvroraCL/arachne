# Your first render

Download the [M-01 project](assets/M-01.arcd). Change the white shell to a cool blue gray, then save a PNG and a project you can edit again. This exercise needs no plugins or terminal.

## Open the example and find your bearings

1. Choose **Open Project File** (打开工程文件) on the welcome screen or in File. Select `M-01.arcd`. If you get a list of local projects, close it and choose the file command.
2. Switch to Modeling. The center shows the model, the outliner at upper right lists parts, and the nodes below describe the surface. Leave the nodes alone for now.
3. Drag the middle mouse button over the viewport to orbit. If the model disappears, select a body part in the outliner and press `F` over the viewport.

![The M-01 modeling workspace. Shortcuts act in the editor under the pointer, such as the viewport or node editor.](assets/guide-model.jpg)

## Recolor just the white paint

1. Switch to Material and choose `Porcelain` in the texture set list at upper right. The layers below now belong to this set.
2. Search the layer stack for `陶瓷面漆`. Toggle the eye next to `暖白 · 陶瓷面漆` off and back on. The light shell should change.
3. Select the layer’s content thumbnail. In Material Properties, open the color swatch and try `#72869A`. Leave roughness and metallic unchanged.

![Choose the set, layer and parameters from top to bottom. The dust layer may be active on entry, so check the name first.](assets/guide-material.jpg)

## Check what stayed intact

Clear the filter and press `M` over the viewport to see the full material. Look for a blue-gray shell, orange guards and intact markings and scratches.

Drag the divider across the side panel and knees. Both views use the same angle. The hex values are the paint inputs.

{{shellCompare}}

- A grayscale image usually means a mask or a single channel is on display.
- If the guards changed, undo the last step and check the set. The guards use `Signal`.
- If the marking layer seems missing, clear the layer search. Compare colors from the original camera.

## Save both deliverables

1. Return to Modeling, search the outliner for `摄像机` and double-click `逐野 · 三分之四正面`. Use the camera frame to set output dimensions.
2. Use Render → Path Tracing to produce a PNG. Review a small test image before increasing samples.
3. Save locally, then use File → Export Project File to write `M01-blue.arcd`. Open the new archive and check that the color swatch is editable.

Next, [retouch the markings](retouch.html) or [animate the camera](motion.html).
