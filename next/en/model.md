# Modeling and scenes

Arrange objects in Object mode and switch to Edit mode for geometry inside one mesh. These exercises use native GLB projects.

## Start with a cube

1. Choose 文件 → 新建工程 and start with a primitive. To add a separate object, switch to Object mode, press `Shift + A` and choose 网格 → 立方体.
2. `Shift` and right-click to set the 3D cursor. New objects appear there. Use `Shift + S` to return it to the world origin.
3. Select the object. Use `G` to move, `R` to rotate or `S` to scale. Click to confirm or press `Esc` to cancel the transform.

## Extrude a face

Select the cube and press `Tab` for Edit mode. `1`, `2` and `3` select vertices, edges and faces respectively. Press `3`, select the top face and press `E`. Enter a distance, click 预览 to check the sides and normals, then 应用 to apply.

Try `I` for inset, `Ctrl + B` for bevel and `Ctrl + R` for a loop cut. Review earlier steps in 建模操作栈. Later selections may depend on the topology and prevent an earlier parameter change.

> Adding geometry in Edit mode extends the active object. Press Tab first for a separate object.

## Smooth and hard edges

Right-click a mesh in Object mode. Compare flat, smooth and auto smooth shading under the same light. To move the actual vertices, enter Edit mode and use 网格 → 平滑顶点. Check whether to preserve open boundaries.

## Delete and undo

Select editable meshes in the viewport or outliner. Press `X` for a menu, right-click or use `Delete` / `Backspace` directly. In Edit mode use `1`, `2` or `3` for vertices, edges or faces. Deleting vertices or edges removes incident faces. Add a new mesh to an empty scene or undo with `Ctrl / ⌘ + Z`.

## Import SVG outlines

Group closed solid fills under SVG groups with IDs. Convert text, strokes and instances to outlines. Choose 文件 → 新建工程 → SVG. Set thickness and bevel for each part, orbit the preview to inspect holes, then pick a material for painting.
