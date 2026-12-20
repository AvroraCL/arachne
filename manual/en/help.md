# Troubleshooting

Check the project, editor and selection first. If saving fails, keep the window open to protect pending brush strokes.

## What if strokes are unsaved?

Click 重试保存笔触. Arachne checks the revision and saved strokes before retrying the rest. Wait for 已保存 before closing. For unsaved layouts, use 重试保存布局. Check the preview before resolving conflicting layout versions.

## Where did my object or layer go?

Clear the outliner search, reset the filter to 全部 and check collection visibility. Select the object and press `F`. For layers, check the texture set and clear layer search. R17 paint is under `Housing` and M-01 shell paint under `Porcelain`.

## Why can’t I delete a mesh?

{{deletion}}

## What if import reports missing data?

Include the BIN and images alongside a separate glTF file. If different directories contain duplicate file names, export a self-contained GLB first. Legacy .blend projects can use existing caches. Keep the original and create a new GLB project when reimporting.

## How do I report a problem?

Record platform, version, steps, expected result and actual result. Reproduce with a public example, check screenshots for private paths and visit [GitHub Issues](https://github.com/AvroraCL/arachne/issues).

## How do I find a project after clearing Recents?

Open the local project list from File and search by name. Recents only holds shortcuts. For a deleted local project, check [trash and backups](files.html#s5).

## Why does an 8K texture set show 4K?

Real-time preview tops out at 4K. Export from Texture Sets and check the pixel dimensions of the resulting image. Deliver [individual tiles](delivery.html#s1) to keep their detail.

## Why is my drawing black and white?

Check whether you opened a [mask copy](retouch.html). For a colored overlay, check Quick Mask. Press `M` in the material viewport to see the full material.

## Where are the video and CAD commands?

Check installation and enabled status in [Extensions](plugins.html). Start editing through File → New Composition. Find CAD Bridge in the 3D viewport sidebar.

## What if an agent reports a revision conflict?

Keep the window open and identify the latest change. Read the layer and revision again before deciding whether to proceed. Avoid retrying stale commands. See [read-only inspection](agent-start.html#s2).

## What do the three memory figures mean?

Click the numbers in the status bar for a texture and preview breakdown. System monitors also include meshes, application code and other allocations.

- **Texture memory** includes canvas pixels and previews held in RAM. Save unused image documents before closing them.
- **Texture VRAM** is an estimate. A dash means no reading is available. GPU usage may still be high.
- **Disk cache** holds previews that can be regenerated. Clearing it keeps project files and requires the next preview to be rebuilt. For project storage see [managing local copies](files.html#s4).
