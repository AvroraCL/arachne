# Material nodes and layers

Vary highlights on the M-01 shell while keeping its markings and color. Work on a copy so you can reconnect the original inputs at any time.

## Trace the output upstream

In Modeling select `Porcelain` in the material node editor below the viewport. Use the editor selector at the upper left of an area if the editor is missing. Note the original connections to Roughness and Normal.

| Find | Role | For this exercise |
| --- | --- | --- |
| Layer composite | Reads the layer stack | Keep color and normal sources |
| Basic PBR | Combines surface properties | Change roughness first |
| Material output | Selects the final surface | Leave it connected |

## Break up the highlights

1. Use Add in the node editor to create Voronoi and Map Range. Start with a scale of 32 and feed the scalar output into Map Range.
2. Set the output range to 0.14–0.56 and connect it to Basic PBR roughness. This replaces the existing roughness connection, so the layer stack no longer drives that input.
3. In Material Preview drag with Shift and the right mouse button to rotate the lighting. Watch the highlight edge. For a subtler effect narrow the range to 0.28–0.40.

## Preserve the original normal

Add Bump. Branch the Voronoi value to Height, route the original normal to the Normal input on Bump, then connect its output to Basic PBR Normal. Start with strength 0.001. Compare seams and lettering edges from one camera.

Skip Bump if you only need roughness. For colors driven by the pattern, see [noise and color ramps](materials.html#s4). Replacing the color input bypasses lettering in the layer stack.

## Diagnose a missing effect

- Ctrl+Shift-click a node to isolate its output. Click again to cycle and press Esc to exit. If a pattern is visible, trace the links to the active material output.
- In the node editor `M` mutes the selected node. To restore the original roughness, reconnect roughness from the layer composite.
- Compare the layer color, exported base color and a render from the same camera separately. Lighting, skies and highlights are absent from the base color map. [Check the export](delivery.html#s3)

{{development}}

## Share a group across materials

Group processing nodes with `Ctrl + G`. Keep the layer stack and output outside the group. Right-click a member and choose Share to material, then choose another edited texture set. Connect the new group in the destination graph.

Parameter and internal wire edits propagate on save. Each instance keeps its placement and external wires. Choose Make independent before editing only one instance.
