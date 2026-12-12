# Troubleshooting

Check the project, editor and selection first. If saving fails, keep the window open to protect pending brush strokes.

## What if strokes are unsaved?

Click 重试保存笔触. Arachne checks the revision and saved strokes before retrying the rest. Wait for 已保存 before closing. For unsaved layouts, use 重试保存布局. Check the preview before resolving conflicting layout versions.

## Where did my object or layer go?

Clear the outliner search, reset the filter to 全部 and check collection visibility. Select the object and press `F`. For layers, check the texture set and clear layer search. R17 paint is under `Housing` and M-01 shell paint under `Porcelain`.

## Why can’t I delete a mesh?

0.1.0 does not support direct deletion of mesh objects, vertices, edges or faces. Undo a recent addition with `Ctrl / ⌘ + Z`. Use the outliner eye for temporary visibility.

## What if import reports missing data?

Include the BIN and images alongside a separate glTF file. If different directories contain duplicate file names, export a self-contained GLB first. Legacy .blend projects can use existing caches. Keep the original and create a new GLB project when reimporting.

## How do I report a problem?

Record platform, version, steps, expected result and actual result. Reproduce with a public example, check screenshots for private paths and visit [GitHub Issues](https://github.com/AvroraCL/arachne/issues).
