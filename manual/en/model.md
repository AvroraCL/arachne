# Modeling and scenes

Arrange objects in Object mode and switch to Edit mode for mesh editing. These exercises use native GLB projects.

## Viewport modeling

Select faces and press `E` to extrude or `I` to inset. Bevel selected edges or faces with `Ctrl+B`. Move the pointer or type a distance in millimeters. Click or press Enter to apply, or Esc to cancel.

In the Inset Faces dialog or `F9`, use 深度 for signed normal depth. 向外内插 takes width from adjacent faces while retaining the selected outline. Turn off individual insets first. Avoid partial open borders and reduce width if a neighbour would flip. Example CLI operation in millimetres is `{"type":"inset","node":2,"triangles":[0],"mm":0.1,"outset":true,"depth":-0.1}`.

Use `Alt+click` for a loop and add Shift to extend. Press `Ctrl+R` and hover over a quad strip. Scroll to set the number of cuts, click to slide and click again to confirm. The new edges stay selected for sliding or beveling. Scroll during `Ctrl+B` to set bevel segments. Hold Shift for fine adjustment.

## Multiple objects and modifiers

To change the finish on just one object, select it and choose 指定材质 → 独立副本. The copy keeps the layers, masks and nodes. Editing its layers leaves the original texture set instances alone. Image assets, linked drawings and library materials remain shared. To edit a drawing separately, choose 独立 for that material channel in the Drawing workspace.

Select meshes together before entering Edit mode to select, transform, extrude or inset across objects. Connected faces inset as a region by default. Enable 逐面内插 for individual faces. New side faces in a multi-material edit use the first selected slot. Smooth, proportional editing and X symmetry operate on each selected object in its own coordinate system. Each mesh is calculated separately. One undo reverses the entire operation.

Use F9 to editprimitive size and segments, disable modifiers or swap adjacent modifiers on the same object. Later geometry edits may prevent reordering. Object mode offers Boolean difference, union and intersection. After a modifier changes, later selections replay when they can be matched uniquely. Check the affected step if a selection shifted or overlaps another.

## Start with a cube

1. Choose 文件 → 新建工程 → 常规 to start with a cube. To add a separate object, switch to Object mode, press `Shift + A` and choose 网格 → 立方体.
2. `Shift` and right-click to set the 3D cursor. New objects appear there. Use `Shift + S` to return it to the world origin.

Lock individual position, rotation or scale axes in the modeling sidebar. CLI `part transform` uses these same local axes and the default XYZ Euler order. If a move or pivot rotation would change a locked value, the whole command stops. `part material --make-unique` keeps the locks and copies the material’s layers, UV history and UDIM tiles. Editing the new layers leaves the originals intact.
3. Select the object. Use `G` to move, `R` to rotate or `S` to scale. Click, press Enter or press Space to confirm. Right-click or press `Esc` to cancel. Constrain an axis with `X`, `Y` or `Z` and press `C` to release it. For example, `S X 0.5 C` halves the size along all three axes. During translation, `c` immediately after a number begins the centimeter suffix `cm`.

## Loft, subdivision and sculpting

- In Object mode, use `Shift+A` and 曲线放样. Each section has a centre relative to the cursor and two radii in millimetres. Adjust twist and caps, preview and apply. F9 reopens the sections.
- To split only the selected edges, press `2`, select edges and right-click 细分选中边. Preview 1 to 64 cuts, then confirm. Three cuts create four segments. Both sides of a seam share the new vertices but keep their own UVs. New edge segments and interior edges stay selected for follow-up edits such as marking seams. Select three sides of a quad to route cuts symmetrically through its two corners.
- Press `Ctrl+Shift+B` to bevel one or more vertices, including vertices on open boundaries. Choose 1 to 32 segments. The new vertices stay selected for further editing.
- On a closed quad mesh, make a loop cut with `Ctrl+R`, then bevel the selected loop with `Ctrl+B`. You can also bevel part of the loop. The ends are capped. A new ribbon shares UVs along its length with one cut on a closed loop. A flat loop produces a band. The new edges stay selected. Beveling a marked loop carries its seam to both sides. Extrude and inset preserve seams inside the selected region.
- Press `F9` and choose 细分选中边 or 桥接循环边 to revise the number of cuts or bridge segments. Preview and apply. If a later operation depends on the old topology and cannot be replayed safely, undo that operation first.
- 细分曲面 produces editable quads. Select edges first in Edit mode to specify crease weight. Use 面积加权法线 for area-weighted normals or 设置面角法线 for a custom local direction.
- Sculpt brushes include Flatten, Draw and Twist. 动态拓扑 splits long edges around moved vertices after each stroke on an unmasked single-material mesh. 体素重构 creates a separate copy of a closed single-material mesh with new UVs. The original keeps its textures.
- In Retopology mode, Shift-click an open edge to extend it. 贴面松弛 relaxes the interior against the visible surface. Use X 镜像 on a half mesh to complete the other side.

## Extend an open edge

In Edit mode press `2`, select one or more open edges and press `E`. Move to preview the new faces. Use X, Y or Z to constrain direction. Confirm and press `E` again to extend the new outer rim, or press Esc to cancel. Extrude away from the edge direction and leave room in the UV map for the new faces.

## Extrude a face

Select the cube and press `Tab` for Edit mode. `1`, `2` and `3` select vertices, edges and faces respectively. Press `3`, select the top face and press `E`. Enter the distance in millimetres, inspect the live preview and press Enter to confirm or Esc to cancel.

Try `I` for inset, `Ctrl + B` for bevel and `Ctrl + R` for a loop cut. Review earlier steps in 建模操作栈. Later selections may depend on the topology and prevent an earlier parameter change.

> Adding geometry in Edit mode extends the active object. Press Tab first for a separate object.

## Smooth and hard edges

Right-click a mesh in Object mode. Compare flat, smooth and auto smooth shading under the same light. To move the actual vertices, enter Edit mode and use 网格 → 平滑顶点. Check whether to preserve open boundaries.

## Delete and undo

{{deletion}}

## Import SVG outlines

Group closed solid fills under SVG groups with IDs. Convert text, strokes and instances to outlines. Choose 文件 → 导入模型 → SVG 轮廓. Set thickness and bevel for each part, orbit the preview to inspect holes, then pick a material for painting.


## Duplicate, snap and align

Start with a cube. Press `Shift + D`, then `X`, type `260cm` and press Enter. Two cubes with 2 m sides now have a 60 cm gap. Press `Esc` before confirming to cancel the entire duplication. The Add menu also offers a disc, icosphere, cone and torus.

- Toggle snapping with the magnet or `Shift + Tab`. The arrow beside it offers increments, vertices, edges, edge midpoints and faces. Set separate move, rotation and scale increments. During a `G / R / S` drag, hold `Ctrl` to invert snapping or `Shift` for finer control.
- Typed values override snapping. Enter distances in `mm`, `cm` or `m`. Rotation defaults to degrees and accepts `rad`. Scale also accepts percentages such as `125%`.
- Select several objects and use 物体 → 对齐与分布 to choose a world axis and a reference. Distribute three or more objects by centers or by edge gaps. Use 指定间距 for a fixed gap between two or more objects. 底面贴地 puts the bottom of each object on the ground plane.

![The cubes are 60 cm apart. Use the menu beside the magnet to change the translation increment.](assets/manual-snap.jpg)

To close the gap, choose 顶点吸附 (vertex snapping) and select the left cube. Press `G` then `B`. Click a top corner facing the gap to set the snap base. Move the pointer to the matching corner on the other cube. When the two corners meet, click to confirm. To constrain the move to one axis, press `X`, `Y` or `Z` after choosing the base.

![The two corners coincide. The readout at the bottom left shows a 0.6 m move along X.](assets/manual-snap-target.jpg)

## Combine and separate objects

Select the parent last and press `Ctrl / ⌘ + P`. Use `Alt + P` to clear parenting. Both preserve world transforms. `Ctrl / ⌘ + J` joins meshes into the active object and retains material slots. Weld coincident vertices separately.

Select faces in Edit mode. `Shift + D` duplicates them within the mesh. Press `P` to separate selected faces, split by material or separate loose parts.

Use 物体 → 设置原点 to move the origin to the bounds center, 3D cursor or world origin. `Ctrl / ⌘ + A` applies transforms while preserving appearance. `Alt + G / R / S` clears location, rotation or scale and changes the object in the scene.

## Selections, holes and normals

Switching with `1 / 2 / 3` keeps complete elements. Select a quad and press `2` to select its four edges. Press `3` to select the face again. Grow or shrink the selection from 选择, or follow loops and rings through regular quads. `Shift + G` selects faces sharing a material.

1. Delete one face of a cube. Press `2` and use 选择 → 选择开口边界. Check that the four edges of the hole are selected.
2. Select the edges or vertices of one or more independent rims and press `F` to cap them together. An incomplete rim cancels the entire operation. To bridge two closed rims or two separate open chains, press `Ctrl / ⌘ + E` in edge mode and choose 桥接循环边. The new faces share one UV island, a strip for open chains or a ring for closed rims.
3. Enable 面朝向 in the viewport overlays. Front faces appear blue and back faces red. Select faces and use `Alt + N` to flip them or `Shift + N` to recalculate outside.

To extend a boundary, select one or more boundary edges and press `E`. Move the pointer to preview the new sides or use X, Y or Z to constrain the direction. Avoid moving parallel to a selected edge. Confirm to select the new outer edges, or press Esc to cancel. New sides need free UV space.

Press `F` to cap a simple opening even if its rim curves slightly. Split self-intersecting or folded rims into smaller openings first. With automatic span, Grid Fill fits the grid to the opening and keeps the new faces and edges selected. Caps and bridges need free texture space. `Ctrl / ⌘ + T` triangulates selected faces. `Alt + J` joins compatible coplanar triangle pairs while preserving seams, sharp edges and discontinuous UVs.

Inset and Extrude unwrap connected new side walls together. On closed quad meshes, bevels continue the quad flow through three-way and four-way junctions. An odd segment count leaves a central triangle at a three-way junction.

> To find an action, hover over the viewport and press F3. Search in Chinese or English. The list adapts to the current mode and selection.

Mirror, Array and Solidify carry seam and sharp edge flags onto matching copies.

## Knife and dissolve

1. Select an object and press `Tab` for Edit mode. Press `K`, click a visible edge, then click another edge. Hold `Shift` to pick an exact midpoint.
2. Click another edge to continue. `Backspace` removes the last point, `Enter` commits the cut, and `Esc` or right-click cancels. By default the knife follows the visible surface between edges.
3. The new edges become selected. Press `Ctrl / ⌘ + X` to dissolve them while keeping the surface. You can also dissolve vertices in vertex mode. Discontinuous UVs stop the merge by default. To accept a texture change, choose 重新插值断开的 UV and preview. Only merged faces with discontinuous UVs receive new charts. The CLI setting for `dissolveEdges` is `"uvMode":"interpolate"`. Explicit seams and sharp edges remain protected. Loop cuts carry seam and sharp flags onto the split segments. Dissolving a loop removes redundant collinear vertices and reconnects those markings.

![Cutting the white top cover of M-01. Orange marks the placed segment and green shows the next target.](assets/manual-knife.jpg)

## Slide and proportional editing

- Select vertices or an edge chain and press `G` twice to slide along adjacent edges. Move the pointer to choose a direction or press `F` to cycle through the available edges. Hold `Shift` for fine control or enter `0.2` to travel one fifth of the way. Press `Enter` to confirm or `Esc` to cancel.
- Press `O` to include nearby vertices in a move, rotation or scale with `G`, `R` or `S`. Use the wheel during the transform to change the radius. The menu beside the circle in the viewport header offers six falloffs. Choose Connected Only to keep nearby, disconnected parts in place.

![Raising one corner of the M-01 cover. The circle shows the influence radius and the footer gives its size.](assets/manual-soft.jpg)

## Revising a model without losing paint

When revising an array or similar modifier, the workbench replays downstream selections with unique geometry matches. Changed or ambiguous selections stop the edit and identify the conflicting step. Resizing an array retains vertex offsets and UV edits on surviving copies. Removing an edited copy stops the operation.

Save a copy, apply pending modeling transforms and update the GLB from the File menu. Keep object names, hierarchy and material slots in order. If the UVs, triangle indices or vertex count changed, review the matched and unmatched face counts before confirming. Layers, masks and strokes remain editable. Cancel leaves the original untouched and you can undo an applied update. Object location, rotation and scale locks survive both direct updates and paint transfers.

If Arachne reports that the registered model or base image has changed, restore a project backup and update the model through the File menu. Overwriting GLB or PNG files inside the project can break the original projection used by earlier strokes.

If a texture set is no longer paintable, check its UVs and the Unlit setting on the corresponding source material. Keep the transmission channel for glass whose transmission you edited. All existing texture sets must remain editable when the project reopens. If switching the primary material to Unlit would disable authored channels such as metallic, roughness or normal, preflight lists the affected channels. This includes content on hidden layers. A primary material with only color and alpha can still switch to Unlit.

For a parent change warning, check the indicated object in Blender. If it was a root object, use Alt+P in Object Mode and choose Clear Parent and Keep Transformation. Exclude any newly added empty parent on export while keeping original objects and meshes.

The match percentage counts triangles in the new model that participate in paint transfer. Unused original faces appear separately. A 100% match confirms correspondence for these triangles only. It does not measure painted pixel coverage. Blender previews also list the number of changed objects and up to eight examples.

If you restore every original UV corner exactly in the editor after an external update, the workbench removes the redundant transfer. This avoids resampling when the layer, mask and stroke records have stayed unchanged.

Blender may reorder objects on export. If the preview offers to restore the project order, confirm to do so on a copy. The input GLB stays untouched. This works for a single static scene with independent meshes and unique names for objects, meshes and materials. Both empties and mesh objects can be parents. Keep the same parent links and local transforms at every level. When a leaf object’s small translation difference exactly matches Blender export rounding, confirming restores the original pose. Other transform differences identify the object and report any translation offset along a local GLB axis. Preserve triangle order and per-primitive material assignments.

For bone weights or shape keys, keep triangles in the original order. You can transfer these bindings before painting the first layer. When a new export renumbers vertices or splits a seam, preflight checks corresponding corner positions and reports how many objects need binding updates. On confirmation, split vertices inherit their original weights and shape offsets. Bindings on subsequent material slots adjust as well. Blender’s automatic vertex splits can also be handled when moving vertices, provided the original UVs still uniquely identify the moved bindings. Keep edits separate if those vertices share UVs or you changed positions and UVs together. Welding a seam requires matching bone weights and shape offsets for both vertices. If preflight reports a conflict, keep the vertices separate in Blender or first make their bindings identical in the original project.

In Blender Edit Mode, moving vertices on an object preserves paint when UVs are unchanged. Editing only its UVs allows paint transfer after preflight. You can make the two kinds of edits on different objects in one update. Check the object examples in the confirmation prompt. For both edits on the same object, update in two passes. If correspondence is ambiguous or a triangle collapses or flips, inspect the indicated object and primitive. Restore the original order first for shared meshes.

When you move material slots up or down in Blender, preflight compares the geometry, UVs and material for each primitive on that object. Confirm to restore the original slot order in the project. Repeated material assignments across slots, changed face assignments or simultaneous vertex or UV edits on that object stop automatic recovery. Restore the slot order in Blender or update in separate passes.

If the original material is missing, restore its name in the source file. If it still exists, assign it to the indicated object and primitive again. Unresolved names or assignments block the update.

A slot with the same name and no base color texture retains its repeat-UV setting. An explicit opt-out or the new texture’s sampler takes priority. Updating another material’s UVs leaves untouched repeating surfaces in place. Changing a repeating layout itself still requires 0–1 UVs for paint transfer. Press C in the material viewport to check base color and metallic separately. On a surface without a source base color map, Repeat UVs tiles the painted pattern in both the viewport and the final render.

If some faces are unmatched, select a sample in 迁移涂装. Each material lists up to eight examples, prioritizing distinct objects, primitives and reasons. The preview isolates the new primitive and highlights the affected triangle in orange. Drag to rotate, scroll to zoom, use 聚焦问题面 for a close-up and 查看图元 for an overview. A small face has an orange ring. Click it to zoom in. Cancel leaves the project unchanged. If a primitive is too large or 3D preview is unavailable, open 迁移报告 for the locations and reasons.

- Shared UVs are safe when they sample the same original coordinates. If two different paint regions would land in the same place, or a destination triangle collapses to a point or line, the update stops. Use the object and face numbers to separate the islands or unwrap the affected faces again.
- On a flat surface you can undo a local subdivision, flip a diagonal or replace a four-triangle fan with two triangles. Each new triangle can span up to 64 original triangles. They must cover it completely without overlap and share one continuous affine UV mapping.
- Removing a vertex whose UV was adjusted independently or crossing an old UV seam can distort the pattern. Check the unmatched faces in the preview, including new hole walls and moved surfaces. Restore seams before updating or touch up the affected areas afterward.
- With UDIM, a copy of the updated mesh inherits the original tile coordinates. This also restores missing TEXCOORD_0 on a UDIM material when the surface correspondence is unambiguous. Ordinary single-texture transfers still require UVs on the new mesh. Triangles may cross valid tiles and touch the edge of tile 1999. They must stay out of tile 2000. Unmatched faces and vertices that merge a UV seam block the update.

After a UV revision you can replace individual fill channels. For example, keep the original metallic map and assign a newly baked roughness map to the same layer. Metallic follows the original surface, while roughness samples the current UVs. Making a linked drawing independent preserves its placement. Older projects record existing sources on the first replacement. Earlier source changes cannot be inferred from old history.

## Add thickness to a sheet

Select a static mesh and choose 实体化. Enter the thickness in local millimeters and choose inward, outward or both. Enable 封边 to connect open edges. Use F9 for the last operation or edit the existing modifier. Check tight bends for intersecting inner walls.


## Inspect and reshape a mesh

- Select one object and choose 物体 → 拓扑检查. Duplicate detection compares all three corner positions. Open edges are common on sheets. Click 定位 next to a count to enter Edit mode, select the affected elements and frame them. Inspection and selection leave geometry untouched. 批量清理 removes unused vertices, degenerate triangles and duplicate triangles with matching winding, material and corner attributes. It keeps open edges and supports Undo.
- Cap, bridge and grid fill can span material slots on one object. New faces use the first selected slot. Existing faces retain their UVs and materials. Extra UV and color channels must be compatible.
- After editing UVs or dragging vertices, press F9 to adjust array spacing, an unclipped mirror plane or a bend angle. When vertex correspondence is stable, the new shape retains the UV edits and drag offsets. Changing copy counts, topology or stack order may require resolving a conflict first.
- In 物体 → 形变与简化, bevel by angle, simplify, shrinkwrap to a second mesh or bend along an arc or spline. Protected borders, sharp edges and UV seams can prevent simplification from reaching the target ratio. In Mirror, 裁切与合并 keeps one side and joins the centerline. Press `F9` to edit or disable a modifier.
- Select faces and press `Alt + E` to extrude a region, follow vertex normals or extrude individual faces. Select vertices and press `Ctrl / ⌘ + Shift + B` to bevel them. For an open loop with an even number of edges, right-click and choose 栅格填充 to adjust span and offset.
- With Knife active, press `C` for 45° increments and `Z` to cut through. Start outside the mesh and cross entire faces. One operation can cut several visible material slots on the same object.
- In Retopology mode, use 顶点吸附 for vertex snapping. Shift-drag outward from a boundary to lay a strip of quads. Undo removes the strip in one step. Use 自动贴合 to project the draft onto the visible surface.
- 桥接循环边 accepts two loops or two open chains with different edge counts. Add intermediate rings with 桥接段数. Choose linear spacing or denser ends. Closed loops also support a signed start offset in vertices. Reduce it if the preview folds.
- Enable 封口并合并壳体 for Boolean difference, union or intersection to orient faces, seal planar openings and union intersecting solid shells. Leave it off for nested cavities. For exact surface preservation, fix branching edges and self-intersections within a single shell first.
- A modifier dialog or F9 controls object viewport, render, edit and cage visibility. Normal selection uses the registered mesh. Match display settings before edits that depend on vertex IDs.
- Under 物体 → 细分曲面, set viewport subdivision to 0–3 and render subdivision to 1–3. Level 0 shows the input mesh. Saved geometry uses the render level. Older projects use the same level for both until you set a viewport level.
- In 0.4.0, with subdivision last on a single-material mesh, set the viewport level and keep render, edit and cage enabled. In Edit mode, hold `Alt` and drag a gold handle. Release to rebuild the surface or press `Esc` to cancel. Separate levels also work on meshes with multiple materials.
- For shared-material arrays and unclipped mirrors, click 预览 before adjusting spacing or offset continuously. Preview again after changing axis, copy count or material mode. Click 应用 to commit.
- On macOS 14 and later with a high-refresh display, orbiting, aligning the view and adjusting mirrors or arrays can use the display clock. It stops automatically when idle. Low Power Mode and the web version use browser timing. Export frame rates are unchanged.
- Orbiting or panning in Object mode can temporarily simplify dense static indexed meshes. Mirrors and arrays show the full mesh on first preview and can simplify it temporarily while you adjust offset or spacing. More copies can mean a sparser preview wireframe. Full detail returns about 0.1 seconds after the last input. Picking, snapping, captures and exports never use the temporary geometry.
- Choose sculpt levels 0 through 3 on a single or multi-material mesh. Material seams share displacement. 清空当前级笔触 clears only this level. 清空更高级笔触 retains this level and all lower levels. Adjust the silhouette at a lower level and return to higher detail. Keep this step last and turn off dynamic topology. 结束分级 commits the current level for subsequent operations.
- Select faces and use 网格 → 局部四边面重划 to rebuild a patch and split adjacent edges consistently. In Object mode, 自动四边面副本 creates a separate mesh to the right. In 0.4.0 both work on single-material meshes and pair compatible triangles first. Check joint flow and polygon counts on the result.
- For 自动四边面副本, set a target face count (0 for automatic). Higher curvature weight favours bends. X symmetry uses the positive local half and assigns separate UV regions to both halves. Feature protection and complete loops can take precedence over the target.
- Select cutters first and the target last. 使用选中集合 combines the cutters before difference, union or intersection. Try 封口并合并壳体 for holes. For self-intersections or non-manifold input, optional voxel repair approximates geometry and rebuilds UVs. It may lose thin features and cannot rebuild a multi-material target.
- In Object mode, 平面剖切 adds a cut along a local axis at an offset in millimetres, retaining both sides. 轮廓投影切割 projects another object's silhouette through the mesh along a local axis. The projector stays intact. Neither operation separates or caps the mesh.
- Open 物体 → 修改器堆栈. Drag to reorder and click a name to edit. 复制 makes an independent copy. 共享到 links parameters across objects with independent visibility. 取消共享 retains the current values. 应用至此 bakes this object's stack up to the selected entry. Use project undo to reverse it. References to other objects, unique materials, cage edits and topology dependencies can restrict reordering and linking.

## Multi-material cages and retopology

Keep subdivision last and enable render, edit and cage. In Edit mode, hold `Alt` and drag a gold handle. Adjacent materials share handles. Changes remain visible at viewport level 0.

Select faces across materials for local quad remeshing. Triangles pair within each slot. The automatic quad copy can separate touching shells when their boundaries are unambiguous. Multi-material copies share materials with the original, so editing a material affects both.

## Profile modifiers

Select an object and choose Object → Modifier Stack → Analyze Performance. Each row shows the time to recompute that modifier with viewport settings. Full replay includes mesh preparation and other objects.

Cache sizes estimate serialized geometry retained for preview. A shared checkpoint counts once against the last step that produced it. A row with 0 B has no separate cached result. These estimates exclude GPU memory and process overhead.

## Keep local edits when reordering arrays

In Object → Modifier Stack, drag one array past another or increase the copy count. Vertex and UV edits follow the same copy. For example, a UV correction in the second column of the first row stays with that instance after you swap the horizontal and vertical arrays.

The workbench keeps the original mesh if a shorter array would remove an edited copy or if cuts, merges or other changes prevent a reliable vertex match.

## Arrange and scatter geometry

Select a mesh and open Object → Deform and Simplify → Geometry Nodes. Follow the green links from Group Input to Group Output. Select the Linear Array header and press Shift+A to insert Join Geometry. Drag the green socket on Group Input to Geometry B to include the original with the array. Insert a Transform after the array to move its first copy away from the original.

- Surface Transfer interpolates normals, UVs, vertex colors or named attributes from a scene object or a connected geometry branch.
- Group connected nodes with Ctrl+G and choose Repeat or Simulation. Zero iterations pass the input through. Each simulation step carries geometry and named attributes forward. Advancing the frame may reuse the previous result. Rewinding or changing an input recomputes it.
- Connect Zone Input before grouping to read iteration, frame, step duration or elapsed seconds. You can check, rename and remove named attributes. Set the target frame in the group manually. Timeline playback is independent.

- Drag headers to move nodes or drag empty space to box select. Pan with the middle mouse button, zoom with the wheel and press Home to frame all nodes. Right-click a socket to disconnect. Ctrl+Z undoes an edit. Green circles carry geometry and gray diamonds carry numeric fields.
- Connect Normal Z from Read Attribute and a Value of 0.9 to inputs A and B of Math. Choose Greater Than and feed the result to Selection on Extrude Faces to affect upward faces. Fields can also control vertex offsets or instance scale. Boolean takes a cutter from another branch or a scene object. Inspect narrow extruded faces before subdividing.
- Connect Surface Scatter between the input and output. Choose a different visible mesh. Count controls the number of area-weighted candidates. Density and minimum spacing can reduce the final count. Connect Normal Z to Density to favor upward surfaces. Enable Align to Normal and keep the seed fixed for repeatable layouts.
- Click the circle on a node header to preview intermediate geometry. Inspect samples of vertices, faces and UVs on the first instance. Timings include the fields each node uses. Apply always writes Group Output. You can preview an upstream node before finishing the graph.

- Select a connected chain with one geometry input and one output. Press Ctrl+G to group it and choose Expose Parameters to show selected controls. Groups can nest. Ctrl+Alt+G ungroups them. Export a group as JSON, then select a geometry node with a single outgoing link in another project and use Load to insert the group after it. Materials match by name.
- Select Group Input and add Array Along Curve. Enter path points in millimetres separated by semicolons, for example 0,0,0;100,0,50;200,0,50;300,0,0. Change the point count on Resample Curve to control spacing. To make tubing, start from a single-material mesh without extra attributes and add Curve to Mesh with an elliptical or rectangular profile.
- Choose Position on Vector and connect it through 3D Noise and Map Range to the offset weight. Use Separate Vector to extract a component, then drive a Switch with a comparison.
- Connect the normal comparison above to Store Named Attribute on the face domain. Feed Read Named Attribute with the same name into the selection of Set Material. Faces with positive values receive the selected material. Named attributes store scalars on vertices, faces or corners. Reads use the fallback for missing values. Generate UV replaces the primary UVs using box or planar projection or direct U and V fields. Existing textures stay in place.
- Live previews can reuse unchanged upstream nodes marked as cached. Apply recomputes the graph. Uniform material changes can keep shared instances, while per-face assignments and topology edits realize the mesh.

Reopen the graph from Object → Modifier Stack. Save and Load exchange JSON graphs and accept earlier node chains. Choose a new target when changing projects. Shared instances use one static mesh until edited separately. Disable sharing for a single editable mesh or an object with children. Keep the count unchanged if later operations reference the copies.

Changing array count and spacing remaps selections by source and copy order. If a copy disappears, review the reported step and material slot. For a partially recoverable inset or extrusion, choose to replay only surviving faces and preview before applying. Fully missing or ambiguous selections require a fresh selection.

## Preview physics on a model

Enable Physics in the plugin center. In a real-time material viewport, enter Object mode and open Object → Physics. Choose cloth pinned at two corners, particles or shallow waves. Set the resolution and frame count, then bake. A resolution of 24 produces 576 points. Pause playback, scrub or export a ZIP file.

- Opening the panel captures up to one million visible triangles. The longest model span is one unit. A top-down collision height field fills the space under overhangs. Water uses a two-dimensional height field.
- Closing the panel clears the cache. Reopen it after changing geometry. Export first to keep the initial OBJ, matching MDD point cache and JSON settings. Particles use point vertices. Preserve vertex order and frame rate when importing elsewhere.
- Choose Add to Timeline, save, and switch to Animation to scrub, play or export with real-time materials or path tracing. Reopen Physics to update or remove the single simulation. Existing keys and frame rate are preserved. The end frame extends if necessary.
- Playback reuses a cache rebuilt on reopen from the visible static mesh and seed. Geometry edits can change the result. Colliders do not follow moving objects. Keep Physics enabled for export and save the ZIP separately to retain an exact bake.

## Editing a rigged GLB

Edit the bind pose. Operations that preserve vertex correspondence, including extrusion and subdivision, carry skin indices, weights and morph deltas forward. One set of four influences is supported. Interpolation keeps and normalizes the strongest four weights. Check animation and seams after export. Boolean cuts and dynamic sculpting interpolate skin and morph data. A rigged voxel copy keeps the original bind space and may cover its source. Hide the original to inspect weights on cut faces and thin walls. Some operations such as curve deformation still require a static copy. Preserving GLB animation data does not create workbench timeline tracks.
