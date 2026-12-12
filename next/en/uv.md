# UV editing

UV coordinates map an image onto the surface. A connected patch in the flattened layout is a UV island. Start with packing if you simply need a tighter layout.

## Inspect a texture set

Open the editor-type menu and choose UV 编辑器. Select the set and channel at the top. On M-01, choose `Porcelain` to see the number, stripes and leg labels.

![Porcelain with the UV overlay. Check orientation against the M-01 lettering.](../../assets/uv.jpg)

`Shift + Z` toggles the overlay. `N` shows a floating sidebar with selection data, keeping the canvas in place. Use `G`, `R` or `S` to move, rotate or scale a selection.

## Pack islands

1. Make a working copy with 文件 → 另存为工程. Pick a camera and a recognizable detail for comparison.
2. Focus the UV canvas and press `Ctrl / ⌘ + P`, or choose UV → 自动打包.
3. Set the gap and decide whether to allow rotation. Inspect the spacing and wait for the latest preview before clicking 应用.

Packing preserves island shapes and relative sizes and scales them together to fit. Gaps range from 1 to 128 pixels on a 4096 × 4096 map.

## Unwrap

Press `U` to cut new islands. Set the split angle between 1° and 85°, then adjust padding and rotation. If the preview shows too many small fragments, try a larger angle. Choose 取消 to discard the preview.

> Both operations affect every UV in the current texture set, even when only one island is selected.

## Check alignment

Layer maps, masks and strokes follow the surface. Compare lettering, seams and thin lines from the same camera. Resampling can change individual edge pixels. If marks shift, undo and review the set and layout.
