# UV editing

UV coordinates map an image onto the surface. A connected patch in the flattened layout is a UV island. Start with packing if you simply need a tighter layout.

## Inspect a texture set

Open the editor-type menu and choose UV 编辑器. Select the set and channel at the top. On M-01, choose `Porcelain` to see the number, stripes and leg labels.

![Porcelain with the UV overlay. Check orientation against the M-01 lettering.](assets/uv.jpg)

In a multi-tile project, press `Home` for an overview or use 视图 → 定位瓦片 to jump to one tile. Choose 实际大小 to inspect it at its own resolution. The status bar shows the tile and zoom level. 选择 → 选择瓦片 1012 内的岛 selects only islands contained in tile 1012. Islands crossing a border stay out of the selection. Press `F` to frame the selection.

For left and right parts that share the same UVs, switch to box select with `B` and choose faces (`3`) or islands (`4`). Hold `Alt` and click repeatedly to cycle through the stack. Right-click keeps the selected surface active and lets you cycle or select every face or island under the pointer.

Hover over the UVs and press `L` to add linked elements in the current selection mode. Press `Shift + L` to remove them. Selections on other islands stay in place. Use `Ctrl + L` to expand from the current selection. Shift-click toggles one element, Shift-drag adds to the selection, and Ctrl-drag (⌘-drag on Mac) subtracts.

In the UV menu choose 导出 UV 布局 PNG for transparent line art or 导出 UV 布局 SVG for editable paths. Download one tile or a ZIP of all tiles that contain lines. Each file keeps its tile’s pixel dimensions. Edges crossing tile borders are clipped on each page.

Open the SVG sheet in Drawing or place it on an existing board. By default each UV island gets its own layer for independent color and positioning. Choose 合并为单个矢量图层 to adjust the stroke on one shared layer. Separate paths stay disconnected and their anchors remain editable. Dense sheets split into multiple layers. This choice is available for unmodified UV sheets exported by Arachne.

For a decal on one armor panel, press `4`, select its island and choose UV → 导出所选 UV → 仅轮廓 SVG. Open it in Drawing and drag anchors with the Pen tool. The outline preserves holes and its position on the sheet. You can also export outlines of selected faces. Choose 线稿 to include interior edges. In vertex mode select both ends of an edge. Selections spanning multiple tiles download as a ZIP.

To paint on a blank image, choose your material and UV channel, then choose UV → 按 UV 新建画板. For a multi-tile map, pick a tile that contains UV lines. Drawing opens a transparent board at that tile’s dimensions with an island outline overlay. One undo removes both the new board and its pixel layer. The original material stays untouched.

Select faces with `3` or islands with `4`, then choose UV → 所选 UV 转绘制选区. The menu lists only tiles covered by the selected faces or islands. If several are covered, choose a tile or use 按所选瓦片批量新建画板 to review the tile numbers and dimensions and create all boards in one undo step. Process tiles individually if a tile needs a grayscale selection. 按所选 UV 新建画板 opens a new board with the selection active. Paint inside it or press `Alt + Backspace` to fill with the foreground color. 存为已有画板选区 maps the selection to an existing board’s dimensions and appends it to 已存选区 in Drawing. Existing selections and layers stay intact. This snapshot preserves holes and does not follow later UV edits. When the outline exceeds the vector limit, you can approve a grayscale selection. On an 8K board a separate full-size 16-bit snapshot preserves detail for mask creation. Brush selections still use the 4096 editing grid. If a hairline falls between all sample points, leaving the selection empty, Arachne samples the native 8K grid and uses fractional coverage for the brush selection. To keep vector contours, cancel and select fewer faces or islands at a time.

On 8K boards you can fill or clear a one-pixel vector strip. Arrow keys move it by output pixels. Size and alignment follow its actual outline. Keep fine markings on a separate pixel layer. At half resolution a single-pixel line on that layer appears at half coverage. Zoom to native resolution to check layers that also contain complex strokes, feathering, bitmap selections or transforms.

The board travels with the project as an ordinary image. Its guide settings stay on this device. After switching machines or opening an archive copy, select the material, UV channel and tile again in the guide menu. 应用至材质 links the image to the active material’s shared paint stack on UV 1. To replace a single independent tile, export a PNG and import it in Texture Sets.

When you create a board from UVs, this device remembers a layout fingerprint for its material, UV set and tile. After repacking, the current UV overlay warns you to check alignment, and applying the image to a material asks for confirmation. Once aligned, open the guide options and set the current UVs as the board reference. This updates only the local record. It never moves layers or saved selections. Set the reference again for older boards, project copies and other devices.

After creating a board from selected UVs, if the guide reports a change, use the guide menu to save a new selection from the original faces. Load the result from Saved Selections. This leaves your current selection, previous selections and layers intact. Undo once to remove the new entry. Original face IDs are local to this device too. Select the faces again in the UV editor if connectivity, seams or face order changed, the faces moved out of the tile or no local record exists.

In Drawing, click the grid button beside the ruler to show or hide the UV guide. Use its arrow to switch modes. The guide stays out of both the artwork and its exports.

- 原 UV 参考 shows the registered atlas with protected areas and shared UVs. It follows the texture set bound to the drawing. When several materials share the drawing, the active one takes priority. Use 纹理集 to choose another set.
- For GLB projects with editable UVs, 当前 UV 线稿 shows the mesh used by layout export. If it looks crowded, choose 当前 UV 轮廓 for island boundaries and holes, then set 参考不透明度 to 50%. Select the UV channel and tile separately when several are available.

`Shift + Z` toggles the overlay. `N` shows a floating sidebar with selection data, keeping the canvas in place. Use `G`, `R` or `S` to move, rotate or scale a selection.

While moving or scaling, press `X` or `Y` to constrain an axis. Press `C` to release the constraint and keep the number you typed. During a move, `P` switches between pixel and UV units. Confirm with left-click, Enter or Space. Cancel with right-click or `Esc`.

Select islands, vertices or edges and press `Shift + W` for alignment and distribution. Fixed gaps use texture width on U and height on V. A gap of 8 on an 8K texture remains 8 pixels after saving. Pixel snapping does not round a manually entered gap again.

When the selection sits on one UDIM page, the texture boundary reference identifies that page. Enable 图像 → 像素坐标 in the sidebar to work from its lower-left corner. The center of a 4K tile 1012 is 2048 × 2048 pixels. Turn off pixel coordinates to return to global U and V.

Vertices and edges exactly on a tile border follow the page of their UV island. If two pages share the same vertex, select one whole island to keep its artwork attached.

### Find both sides of a seam

Use 选择 → 选择全部 UV 接缝 to select pairs of split UV edges that share a single model edge. Press `2` for edge selection. Pick one seam edge and press `Alt + L` to switch to the other side. Press again to return or use `Alt + Shift + L` to select both sides. These actions only change the selection. They do not move or weld UVs.

Pairing stays within one mesh primitive. Use 选择未配对边界 to inspect boundaries left unpaired, including open edges, ambiguous non-manifold junctions, inconsistent winding and primitive boundaries.

### Stitch two islands

Press `Alt + V` to find a stitch that fits in place, then press it again for the next one. Use `Alt + Shift + V` to go back. Directions with the smallest relative texel-density change come first. The search keeps both islands in one tile, avoids overlaps and respects pins. For complex meshes, 部分结果 means only the checked subset is shown.

In edge mode, pick a seam and press `V` or choose UV → 缝合 UV 岛. The blue island stays put. The orange island rotates and scales uniformly in texture pixels to match both ends of the green edge. Check 交换固定侧 to move the other island instead. The percentage shows the moving island’s texel density relative to its original density.

Pinned islands cannot move. The editor blocks overlaps, moves outside the allowed texture range and openings within one island. To preserve patterns on the primary UV set, first enable UV → 移动 UV 时保持涂装. Press `Esc` to discard the preview. Undo restores the entire edit in one step.

## Pack islands

1. Make a working copy with 文件 → 另存为工程. Pick a camera and a recognizable detail for comparison.
2. Focus the UV canvas and press `Ctrl / ⌘ + P`, or choose UV → 自动打包.
3. Set the gap and decide whether to allow rotation. Inspect the spacing and wait for the latest preview before clicking 应用.

Packing preserves island shapes and relative sizes and scales them together to fit. Gaps range from 1 to 128 pixels on the current texture. An 8 px margin on an 8K texture stays 8 px when exported at 8K. Rotation preserves proportions on rectangular textures. Older scripts that omit texture dimensions retain the 4096 × 4096 reference.

Full unwraps and packs enable 紧凑打包 by default. With 2 to 256 islands, the editor compares layouts and keeps the one with more room for texture detail. Plain packs also try tightening the existing layout. Uncheck the option to use the fast arrangement.

For a plain pack with a partial selection or pinned islands, the editor also tries reusing the original slots of up to 256 moving islands. Check the density table below the preview. Enable 保持原尺寸 to prevent shrinking. If no move is needed and the current layout meets the margin, no undo entry is created.

A density of 99% means a pattern uses about 1% fewer pixels along each axis. Check 保持原尺寸 to require the original scale. If the layout does not fit, reduce the margin or increase the texture resolution.

### Work on one UDIM tile

The primary material can live entirely outside 1001. Add all destination tiles in Texture Set before moving the UVs. Each face must fit within a single configured tile. Enable 移动 UV 时保持涂装, select whole islands with `4` and move them with `G` onto an empty tile of the same size. Confirm to transfer independent maps, strokes and masks. The source tile and shared paint stay in place. A populated destination requires matching channels, layer structure and pixel formats, with no overlap on stationary faces. For scripts, add `"destinationTile":1013` to an independent `uvEdit` operation.

If the layout spans tiles, choose 处理瓦片 in the packing or unwrapping dialog. Margins use the selected tile’s own dimensions. A 2K tile 1012 uses 2K spacing even with a 4K base map. Islands crossing a tile edge, islands on other tiles and protected islands stay put. Choose 集中至 1001 only to collect the moving islands on the base tile.

**Independent maps.** On UV 1, 转移独立贴图 resamples the current tile’s channels, layer sources, strokes and masks to the new layout. Original assets and other tiles remain unchanged. This supports single-frame 8-bit or 16-bit PNGs matching the tile’s dimensions. For a dedicated normal map, choose 自动打包. To preserve tangent directions, the preview temporarily disables rotation and island correction. Your choices return on other tiles without normal maps. Scripts must set `"rotate":false` and leave `correct` off.

When you repack the same faces, Arachne samples the original maps directly to preserve fine lettering and sharp mask edges. Painting on a map or replacing it resets just that map. Other channels and masks still use their originals. Moving a different set of faces starts a new baseline from the current maps. Clearing the preview cache leaves the originals intact.

**Shared paint.** Shared artwork follows UV changes only within 1001. On other tiles you must confirm that shared paint stays in place and may look misaligned. 集中至 1001 moves no artwork. Save a copy and inspect the result. One undo restores both UVs and maps.

For `uvAtlas` scripts, pass a per-tile `selection`, `tile` and pixel `size`. For example, `"tile":1012,"size":[2048,2048],"keepPaint":false,"transferTile":true` transfers only the independent tile maps, explicitly leaving shared paint at its original coordinates. To explicitly consolidate, pass `"tile":1001,"flatten":true,"keepPaint":false` and the base map size. With no tile specified, UV 1 jobs no longer pull other tiles into 1001.

### Pack selected islands together

Select at least two islands and leave at least one unselected. Open 自动打包, keep 只处理选中 on, then enable 局部互让. The packer tries to retain the selected islands’ density while leaving unselected islands and protected pins in place. Enable 校正岛比例 to reduce stretch. If space is tight the packer shrinks the selected islands together first. 逐岛利用余量, enabled by default, then uses any remaining room to grow individual islands towards their original size. Disable it to maintain relative sizes. Enable 保持原尺寸 to forbid shrinking and stop when they cannot fit.

Each row compares average and minimum texel densities in pixels per meter, peak stretch and high-stretch triangle count before and after packing. Hover over a row to highlight the island. The minimum measures the least sampled direction and can improve even if the average drops. Check thin lines and lettering in the 3D view. Choose 取消 to discard the changes.

## Unwrap

Press `U` to cut new islands. Set the split angle between 1° and 85°, then adjust padding and rotation. If the preview shows too many small fragments, try a larger angle. Choose 取消 to discard the preview.

The unwrap preview compares the number of high-stretch triangles in the affected faces before and after projection. 低拉伸预设 caps the cut angle at 48° and turns off whole-island aspect correction. Smaller angles may add seams. Compare the island and high-stretch counts, then choose 还原切分设置 to restore the previous angle and correction setting if needed.

> {{uvScope}}

## Check alignment

Layer maps, masks and strokes follow the surface. Compare lettering, seams and thin lines from the same camera. Resampling can change individual edge pixels. If marks shift, undo and review the set and layout.


## Inspect and correct stretch

Open a fresh copy of M-01 and select `Porcelain`. Choose 视图 → 检查 UV and click 拉伸. Blue indicates little stretch. Warm colors indicate higher stretch. Click a problem row to select the affected area. The inspector also shows overlap, out-of-bounds faces, degeneracy, mirrored triangles and texel density.

For UDIM sets the inspector measures each page at its own resolution. Click 跨瓦片 to find faces spanning pages. Merely touching a border does not count. Average density uses the pixel area covered on each page, while 细节 reports the weakest sampling direction across them. Click 超出贴图 to locate faces outside the configured pages. The inspector lists missing tile numbers and estimates those faces at the primary map resolution. Single maps retain the 0–1 check, so deliberate repeats can still appear outside.

Click 拉伸 ≥ 1.5 倍 to select every high-stretch face. Choose 定位最严重处 and use the arrows to visit islands in descending order of peak stretch. The center shows the current index, island count and peak ratio. Hold `Shift` while clicking an arrow to add the next group of faces to the current face selection. Choose 联合校正 to preview correction and packing on the selected islands together without moving the others. Choose 松弛此处 to preview relaxation on the flagged faces of that island before applying. If the whole island is too narrow, choose 校正整岛 to correct its proportions. Arachne searches for gaps between irregular outlines to retain as much of the original area as possible while keeping the other islands still. Packing a single island with 保持原尺寸 also tries these gaps and stops if it cannot fit the original size. Check the area change in the preview. Limited free space can cost texture detail.

1. Deselect all. Open Pack, keep an 8 px margin and rotation enabled, and check 校正岛比例 and 统一纹素密度.
2. Review the stretch count and spacing before applying. Switch between the three stages below.

{{stretch}}

Across 78 islands in this example, the number of triangles with stretch of at least 1.5× fell from 4,263 to 588. Overlap, out-of-bounds and degenerate counts stayed at zero. The 352 mirrored triangles kept their orientation. Mirroring may be intentional. Curved areas may still need new seams.

## Adjust selected islands

- Unwrap and Pack use whole islands. Partial packing reserves space for untouched islands. If space runs out, reduce the margin or turn off 保持原尺寸. To guide an unwrap, select edges in the 3D viewport and use `Ctrl / ⌘ + E` to mark or clear seams.
- Use `Shift + W` to align or distribute. Arrow keys nudge by 1 pixel. Hold `Shift` for 10 pixels. During a move, press `P` to switch between UV and pixel units. Constrain an axis with `X / Y` or `U / V`.
- For manual edits, enable 移动 UV 时保持涂装 in the UV menu. The default is off, so moving UVs changes where the model samples the image. When enabled, move, scale, stitch or relax UV 1 within one tile. Tile 1001 transfers shared paint and its independent maps, layers and masks.
- On any other tile only its independent maps, layers and masks follow. Confirm before the first change. Shared paint stays in place and may no longer line up. The arrow keys nudge by one pixel at that tile’s actual resolution. Hold Shift for ten pixels. Press Ctrl / ⌘ + Z to undo UV and map changes together.
- Edits that would overwrite an unmoved face’s map are blocked. With independent normal maps, translate or uniformly scale entire islands. For scripted `uvEdit` or `uvRelax` on 1001 pass `"keepPaint":true`. For other tiles explicitly pass the tile and actual resolution, for example `"tile":1012,"size":[4096,4096],"transferTile":true,"keepPaint":false`.

## Sync selection with the 3D viewport

Enable the chain icon in the UV header. In Object mode the two views follow the same objects. To locate a small face, select the object in 3D and press `Tab` for Edit mode.

- Use `1`, `2` or `3` in 3D to select vertices, edges or faces. Click the mesh to highlight the matching UVs. The UV editor follows the material of the selected face when needed.
- Select UV vertices, edges, faces or islands to highlight the corresponding geometry in 3D. {{uvOwners}}
- Turn off the chain icon to keep selections independent.

![Selecting a face on the M-01 head shell while checking the Porcelain texture set on the right.](assets/manual-uv-link.jpg)

## Edit separate UV sets

Use the UV menu to switch sets or choose 复制为新 UV 通道 to duplicate the current set. Paint uses the first set. Move, unwrap or pack the second independently. GLB export retains source textures such as ambient occlusion on the second set. Up to eight shared sets are shown per material. In 0.4.0, finish modeling first, then edit additional sets on a GLB copy without modifier history.

## Pin a marking and relax the surrounding mesh

Select the four corners, then choose UV → 固定所选顶点. Select the surrounding area and choose 松弛 UV. An empty selection relaxes all interiors. Island boundaries and pins stay in place.

Adaptive step size is on by default. For each interior vertex it tries up to five distances along the relaxation direction. If highly stretched faces do not improve, it tries a second direction based on the local stretch gradient. A move must reduce the mean stretch of neighboring triangles without flipping them, raising the peak within a connected patch or increasing the number at or above 1.5×. Clear this option to compare the original step. Check the affected triangle count, which can differ between methods.

Relax previews the original UVs in gray and the proposed layout in orange. The table compares only affected triangles. Stretch closer to 1× is better. Review the result and opt in before applying if the average does not clearly improve, more triangles reach 1.5× or some cannot be measured. Preview again if the project or its pins change.

Use `P` to pin selected vertices, `Alt + P` to unpin them and `Shift + P` to select all pins. Pins are stored locally per project, material and UV set in the current browser or app. Reopen the same project to restore them. The project archive does not include these pins. If a mesh or seam change makes the mapping uncertain, the editor skips those pins.

Auto Unwrap and Pack keep entire islands with pins in place by default. A shared pinned vertex holds every island that touches it. Gray islands stay put and orange islands move. If all target islands have pins, unpin some vertices or clear the option to keep pinned islands in the dialog for this operation only.

## UV editing with modifiers and full atlases

Copy, edit and pack additional sets with modifiers such as Array in the stack. An upstream change stops if edited corners can no longer be matched.

Extrusion checks narrow gaps if the first pass finds no space. If the atlas is still full, new faces get a separate material. Existing UVs stay in place. Older edit histories retain their original mapping. Check for overlaps if you see a temporary UV warning.

Each UV editor remembers the last channel viewed for each texture set. For example, copy and pack UV 2 for `Signal` on M-01, switch to `Porcelain`, then reopen the project. Switching back to `Signal` restores UV 2.

Parametric graphics use the paint channel, UV 1. Select an island in a secondary channel and choose UV → 从所选 UV 创建参数化图形（涂装 UV 1）. The editor locates the graphic using the corresponding mesh corners. If different seams prevent a one-to-one match, switch to UV 1 and reselect the region. The entire selection must fit on tile 1001 in UV 1. For wireframes spanning several tiles, use UV → 导出所选 UV to save each tile separately.

In 参数化图形, choose 对侧 to pair opposite panels. Selecting just one panel again keeps its mirror settings. Islands with identical bounds in UV 1 share one graphic and receive the same color where they overlap. To paint the two sides independently, first separate those islands in UV 1.

With islands selected on tiles of different resolutions, the arrow keys and numeric pixel input during `G` use each tile’s own resolution. Press Right once to move islands on both 512 and 4K tiles one pixel to the right. Hold `Shift` for ten pixels. If one island or a shared vertex would need two different offsets, select the islands separately or press `G` and use `P` to switch to UV units. With 移动 UV 时保持涂装 enabled, work on one tile at a time.
