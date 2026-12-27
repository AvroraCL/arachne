# AI agents and the CLI

Ask an agent to read the project and state which layer and channel it may change. This example edits the R17 paint color while preserving roughness, wear and lettering.

For a first color edit, use the [two ready-to-send prompts](agent-start.html).

## Install the CLI

- On Mac, move the app to Applications and run `sh install-cli.sh` from the extracted package directory.
- On Windows, run `.\Install-CLI.ps1` in PowerShell from the installation folder. Reopen your terminal.

Run `arachne --help` to check the installation. Open an [R17 copy](r17.html), save it and find its ID under 文件 → 工程详情. Replace `PROJECT_ID` and `REVISION` below with actual values. Keep the layer name in Chinese.

Use `arachne draw --help` for a quick preview and commit recipe. Run `arachne help draw` for all options and examples. The same pattern works for `project open` and `view`.

## Inspect before writing

Read the target layer. Match `project`, `revision` and `slots` in the response. Continue only if `editability.color.editable` is true and no write blocker is present.

{{inspect}}

Replace `REVISION` in the next command with the revision just read. The `--if-revision` flag prevents stale writes.

{{set}}

## Verify and undo

Inspect `before`, `after` and `changes`. Repeat the query. Only `values.color` should have changed, with `#824c32` as the new color. Skip the write if the current value already matches.

On `conflict`, stop, reread and inspect intervening work. A `driven_channel` is controlled by another input. To revert, check history, confirm that the latest operation belongs to this task and use the current revision to undo it.

{{history}}

{{undo}}

Undo and redo update the working copy. Review the result in the app before saving with `Ctrl / ⌘ + S`.

## Agent resources

The [operation reference](operations.json) lists arguments, preconditions, commands, checks and failure handling. The [plain-text index](llms.txt) links to Markdown for the selected version. See the [modeling CLI reference](https://github.com/AvroraCL/arachne/blob/main/docs/cli-modeling.md) for more examples.

## Offline drawing and inspection

Use the 0.4.0 CLI for these commands. Open a working copy of M-01 and replace `PROJECT_ID` with its ID. Use `--brief` for short receipts or `--json` for full results.

{{summary}}

Save the following as `shapes.json`. Coordinates run from 0 to 1, right and down from the top left. Boxes use left, top, right, bottom order. With `region`, coordinates are relative to that box and stripe width is a fraction of its shorter side.

```json
[
  {"name":"Base","rect":[0.64,0.25,0.75,0.38],"color":"#19202b","roughness":0.8},
  {"name":"Band","region":[0.64,0.25,0.75,0.38],"stripe":[[0.1,0.5],[0.9,0.5]],"width":0.05,"color":"#60D9C5"}
]
```

{{uvDraw}}

For a 2048 px delivery, specify `region` on every item and add `--region-grid 2048` to align each box inward to whole pixels before downsampling.

Each shape adds a separate fill layer with a UV mask. Undo the entire batch in one step. Check the remaining layer count for each slot with `material slots`. Omitted channels stay unchanged. See `arachne help draw` for polygon and path examples.

Use `--fit` to center editable text in a box while preserving its aspect ratio. The primary slot is the default.

{{fitText}}

On registered GLB models, new UV text and explicit refits with `text set --layer-id LAYER_ID --fit left,top,right,bottom` compensate for UV stretch at the center of the label. Opening older projects or editing content alone preserves the stored proportions. For matching labels, use the same font, weight, tracking and physical box size. Check strongly skewed UVs and overlapping islands with conflicting scales by eye.

Crop a 4K texture and check the left, right and three-quarter views below. Use new output filenames. Model proofs use fixed lighting and 512-pixel color maps. Unpainted slots appear gray. Check final lighting and reflections in the workbench.

{{crop}}

{{proof}}

## Find text and check delivery maps

Use UV regions to distinguish identically named labels. Combine `--kind text`, a layer name substring with `--contains`, an intersecting box with `--region`, and selected fields with `--fields`. The same options work with `material inspect`. The layer `bounds` include transparent padding. A region filter skips layers with unknown bounds.

{{findText}}

Use `text set --layer-id LAYER_ID --text V53` to change a code. For unrotated single-line UV text with the same font and weight, the CLI keeps the visible left edge and baseline and shrinks longer lines. Add `--fit left,top,right,bottom` to recenter and resize. You can also refit without changing the text. Existing labels remain editable at the layer limit.

Open a second, unpainted M-01 copy and substitute its ID for `BASE_ID`. Save this as `regions.json` to check the single stripe and A12 example above.

```json
{"material":"Porcelain","regions":{"panel":[0.63,0.24,0.76,0.39]}}
```

{{checkPaint}}

The command downsamples a 4K map to 2K by default. Use `--size 4096` for full resolution. Changes are allowed in all listed regions unless restricted with `--only panel`. Color and material channels outside the regions and emission everywhere allow one level of difference. Patch counts use eight-connected pixels within two levels of the supplied color, ignoring groups smaller than four pixels.

`--text` checks one upright editable layer and visible pixels close to its text color. Use solid, high-contrast labels. When a baseline label exists, the left edge, bottom and height must stay within two pixels at 2K or four at 4K. Failed checks still print a report and return exit code 6.

## UV guides and batch drawing

Run `arachne -h` for common commands or `arachne guide` for the offline painting workflow. Path tracing with `render` requires a running workbench. Offline `view` supports 128–1024 pixels per view. Add `--regions` to mark texture directions on the model without editing it.

Open two unpainted copies of M-01 for `PROJECT_ID` and `BASE_ID`. Reuse the `regions.json` above.

{{regionGuide}}

Red points right on the texture and green points down. The `axes` report lists both screen angles in view order. Right is 0° and down is 90°. Small or occluded markers can be omitted.

Save the following as `layers.json`. Named regions use local coordinates and snap inward to a 2048-pixel grid by default. Use `--region-grid` to change it. Each label fits proportionally inside its `fit` box or the whole region if omitted.

```json
[
  {"region":"panel","name":"Base","rect":[0,0,1,1],"color":"#142333","roughness":0.8},
  {"region":"panel","name":"Band","rect":[0.1,0.7,0.9,0.9],"color":"#60d9c5"},
  {"region":"panel","text":"A12","fit":[0.1,0.1,0.9,0.6],"font":"plexMono","weight":700,"tracking":4,"color":"#ffffff"}
]
```

{{mixedDraw}}

This example targets the primary slot. Edit layers individually or undo the batch in one step. Invalid parameters prevent submission. Checks run after submission. A failed check returns exit code 6 and keeps the draft for review or undo. Use `--size both` to check 2K and 4K from the same image. With checks enabled, `--brief` reports the number of added layers and expands failures. Use `--json` for all layer IDs.

Use `material layers --fields id,content,color,editable` to check whether label text or fill color is editable. Reposition and adjust spacing with `text set --layer-id LAYER_ID --regions regions.json --region panel --fit 0.1,0.1,0.9,0.6 --tracking -4`. Tracking accepts -64 through 256.

## Preview a batch before committing

Use the previous section’s `regions.json` and `layers.json` on a fresh working copy. Reuse the project ID if the file is already open.

{{agentGuide}}

Check orientation with a direction guide. List the full stack in one file from bottom to top. This example uses the primary material of a registered GLB project.

{{trialDraw}}

Inspect `draft.png`. The receipt says `committed: false`. The revision, layers and undo history stay unchanged. Choose angles with `--views left,right,hero` and set the pixel size of each tile with `--tile 768`. The sheet uses a 512 px color map to check layout and orientation.

Edit the layer file. Pick a new filename or explicitly replace the previous preview. A failed trial leaves the earlier image intact.

{{replaceTrial}}

Replace `TOKEN` with the latest receipt’s `confirm` value. Use the same drawing inputs and commit once.

{{confirmTrial}}

- `--check` compares the new batch with the state immediately before the commit. To check against the original project, use `--baseline BASE_ID` instead.
- Exit 4 reports a conflict or an existing output. If the confirmation code no longer matches, check the project, revision and drawing inputs, then preview again.
- Exit 6 means the batch was committed and failed a check. Review the failures and history before undoing the entire batch in one step.
- Use `project save` after confirming. Trial sheets require no save or undo.

## Draw paired markings to scale

Use a fresh M-01 copy. Save the following read-only command's JSON output as a new UTF-8 file named `islands.json`. The output includes both region coordinates and measurements.

{{panelLayout}}

Find `Flank_L-009` in `panels`. Confirm that `mm` is `[220, 79]`. Island numbers may change after topology or layout edits. If the measurement is null, use pixels or select a different plane. Save the following array as `frame.json`.

```json
[
  {"name":"Frame","region":"Flank_L-009","pair":"x","color":"#00777F",
   "mark":{"kind":"frame","unit":"mm","size":[206,67],"cut":6,"line":2}}
]
```

{{panelPair}}

`pair` finds a unique matching plane across the specified axis. This command creates two independently editable layers in one undo step. In the query below, `layers` contains the matching items and `layerCount` is the total for the texture set.

{{panelRead}}

To edit one side, include its `layerId` and the changed `mark` fields in the drawing array, for example `{"layerId":"REPLACE_WITH_ID","mark":{"line":3}}`. Omit `pair` when editing existing layers. To replace a single plain UV mask with a marking, specify `convert:true` and a complete shape.

## Follow the agent

1. Open a project and click 跟随智能体 in the upper right. The button turns blue and reads 跟随中. The agent should use the matching CLI build, data folder and open project ID.
2. Material and drawing commands reveal the affected texture set and layer. A 2D text edit opens the corresponding canvas. Moving a part or duplicating a mesh selects and frames the visible objects. Check the footer for the latest action.
3. Click the canvas, scroll, press `Esc` or switch workspaces to take over. Click 继续跟随 to return to the latest applicable edit. Click the blue 跟随中 button to turn following off. Opening another project or reloading the page starts with following off.

![After a CLI duplication, the viewport selects and frames the new white cover in a copy of M-01.](assets/manual-agent-follow.jpg)

Following controls the view in this tab. Pausing it still lets the CLI write to the project and the changes still sync. Ask the agent to stop before working on the same area. Changing follow mode adds no undo steps.

The view tracks committed changes. A drawing batch reveals its last layer. Rapid commands follow the latest revision. Queries, previews, failed commands and edits in other projects leave this view in place.

## AI teaching mode

Read [AI teaching mode](teaching.html) or have the agent load the guide and executable example offline.

{{uiGuide}}

{{uiConnect}}

Open the one-time URL in a new local tab and keep it in front.

{{uiQuery}}

Verify the project and revision, save example as demo.json and run on an M-01 copy.

{{uiTeach}}

Check the result and disconnect.

{{uiDisconnect}}

## Unattended drawing and delivery

Use the matching CLI and local workbench service. No foreground tab or UI ticket is required. Create a canvas or inspect an existing project.

{{imageCreate}}

{{imageLayers}}

Use an existing pixel layer or add one. Supply `--document ID` for multiple documents. Use the resulting layer ID and latest revision below.

{{imageAdd}}

Save this array as `strokes.json`. Coordinates run from top left [0,0] to bottom right [1,1]. Each stroke takes 1–2048 points with optional pressure as a third value in 0–1. Radius uses horizontal canvas pixels, 1–512 at the default scale. Optional settings include opacity and hardness in 0–1, flow in 0.01–1, spacing in 0.05–2 and `erase:true`.

```json
[{"points":[[0.1,0.2],[0.8,0.5]],"radius":12,"color":"#227799"}]
```

{{imageStroke}}

Each batch of up to 64 strokes is one undo step. Retry with the identical file, layer and **original revision**. Check `skipped` for confirmed strokes. Only 64 recent receipts are retained. Keep files within 4096 strokes and stop on a conflict or expired receipt.

{{imagePng}}

PNG is flattened. Use `arachne project save --project PROJECT_ID --output canvas.arcd` for editable layers. Compressed strokes may be embedded directly in the archive.

## Export a painted GLB

Use a 3D paint project ID and its revision. The CLI generates and confirms the frozen preview and verifies the local file.

{{glb}}

Choose 512, 1024, 2048 or 4096 (default) for newly baked maps. Uniform channels can become material factors. Local markings still require textures. Source assets remain intact. Check `reusedTextureSets` for cached slots. Use `--replace` to overwrite an existing output.

## Check a live session

{{uiStatus}}

The status is `waiting`, `connected`, `busy`, `cancelling` or `disconnected`.

**Project capacity**

Check the 11 recommendations under Settings → System → Project limits. For example, a 24 GiB machine defaults to 768 MiB and six million triangles per import, with 768 layers per material slot. Override any field or clear it to restore automatic sizing. Saved changes apply to future operations in this local workbench. Projects and exported settings presets do not carry these overrides.

Run `arachne limits` for the recommendation, effective limit and supported maximum for each field. Use `triangles` for the imported scene, `faces` for editing one mesh and `modelMiB` for import size. Exceeding recommendations may cause freezes, crashes or loss of unsaved changes. Save a copy first and use `--accept-risk` only if you accept that risk.

```sh
arachne limits --set triangles=12000000 --set faces=2000000 --accept-risk
arachne limits --set faces=0
arachne limits --reset
```

The commands above change two limits, restore automatic face budgeting and reset all limits, respectively. Raising a limit cannot add memory. File format, disk space and runtime allocation constraints still apply.

Run `arachne studio schema plan --json` for the local layer budget and `material slots --brief` for remaining layers. Each `draw` request still accepts up to 128 shapes. On a smaller machine you can retain, edit or remove existing layers above the local budget. Project archives have a 3 GiB ceiling and opening one requires free disk space. Keep a copy before sharing with older versions.

Use `--size 8192` for GLB export. The default is 4096. The 8K bake samples the registered GLB surface and requires at least 1 GiB of free temporary space. Rebind legacy projections first. Use `--timeout` to increase the CLI wait in seconds. The path tracer stops after 30 minutes without progress.

## Product modeling and studio rendering

Keep the workbench running. Start with the built-in guide and save its example as `plan.json`. The guide itself works offline.

{{studioGuide}}

Save the following command’s output as `plan.json` for a two-material example. Run `arachne studio schema` offline for the workflow. Append `parts`, `draw`, `camera`, `lighting`, `render` or `mesh` for field names, units and ranges.

{{studioSchema}}

A `cyclorama` has its origin at floor center and a back wall towards negative Z. Use `radius` for the curved transition or the bore of a `ring`. A `knob` has a fluted grip. Models and cameras use Y up. Light rigs use Z up and scale with the scene bounds, so check lighting after resizing a backdrop.

**New scene**　Include a `parts` array. Use `--new Product` in place of `--project` and `--if-revision` in the commit command. Boxes and circular cylinders support a physical fillet, e.g. `"bevel":0.002` for 2 mm. Select `"lighting":"metal"` for four editable area lights. Import and editing are separate steps. If editing fails, continue with the returned project ID.

**Existing scene**　Inspect node IDs, slots, camera and revision. Existing projects ignore `parts`.

{{studioInspect}}

Read `bounds.subject.size` for XYZ dimensions in meters and `bounds.scene` for the entire set. Subject bounds exclude objects named Cyclorama, Sweep, 无缝背景 or 弧形背景. Check `excluded` for matches. Rotate each custom light with the rig, then use `lightOrigin + [x,z,-y] × lightRadius` for its world position. Full JSON also includes per-object bounds.

**Revise individual layers**　Submit only changed layers. This example replaces Band in Shell with 21 ticks, preserving its ID, stack position and parent. Preview first and commit against the returned revision. Layers without `replace` are appended.

```json
{"slot":"Shell","layers":[{"replace":{"name":"Band"},"name":"Band","color":"#EAE6DC","width":0.005,"ticks":{"from":[0.1,0.3],"to":[0.9,0.3],"count":21,"length":0.08}}]}
```

For duplicate names use `"replace":{"id":"LAYER_ID"}`. Supply the full new layer definition. Replacement supports standalone fills, simple UV shapes and UV text of the same kind. Locked layers, instances and complex masks are protected. Run `studio schema draw` for arrays, straight and radial ticks, grids and sine waves. Each pattern creates a single masked layer. Keep the recipe to adjust its parameters later. Explicit `align` positions text in its fit box. Omit it to keep centered placement.

**Dial orientation**　Run `layout --islands --slot Dial --project ID --brief` and identify the front disk by `world.normal` in Y-up camera coordinates. Disk dimensions in `mm` are diameters. Corners are outside the surface. Pass the disk's region to the layer and its `clock` object to `ticks.clock`. Set `count` to 1 and both `start` and `end` to 90 for a three o'clock pointer. Inspect with `view --project ID --focus Dial --views front --output dial.png`.

Use `studio run` to keep editing a draft. For one fill, run `arachne material set --project ID --slot Shell --layer-id LAYER_ID --color "#92552f" --draft --if-revision N`. Replace N with the current revision. This creates one undo step and leaves the saved checkpoint untouched. Without `--draft`, the command writes the checkpoint directly, so save any pending draft first. For linked fills, edit the instances together in the material panel or detach the target layer first.

For multiple materials use `slots`, each with a unique `slot`, a `layers` array and optional local `regions`. Use `fill.edgeWidth` for edge wear. Older single-slot recipes still work. A batch can append up to 512 layers and 128 scene operations. Capacity per slot depends on the host memory budget. Preview validates without writing or rendering. Use `--brief` for counts by slot or `--json` for layer IDs.

{{studioPreview}}

Review `warnings` for overlapping text. Layer indices start at zero. Temporarily replace an existing parameter with `--set /camera/fov=30`. Repeat the same overrides on commit. Use the preview revision. One undo reverts the batch.

{{studioCommit}}

**Recovery**　Reinspect after a revision conflict. If a job ID exists, check or download it with `render status`. When the scene is already committed and a fresh render is needed, skip all edits.

{{studioResume}}

## Run extensions from the CLI

Start the local workbench and open a project. Use `arachne plugin list --json` to discover extensions and `arachne plugin inspect tint --json` to inspect permissions and parameters.

1. Stage a package with `arachne plugin install tint.arcplugin` and approve it in Settings → Extensions. Only trust verified native programs. They can access files and the network as your OS account.
2. Run `arachne plugin run tint.layers --project ID --json`. Put the actual slot and layer IDs into `args.json`, for example `{"slot":"Porcelain","layers":["LAYER_ID"],"color":"#3274b6"}`.
3. Run `arachne plugin run tint.apply --project ID --from args.json --preview --json`. Check the proposed changes and replace `--preview` with `--if-revision N` using the returned revision. Undo restores the entire batch.

**0.4.0** supports `plugin pack` and `plugin validate` for ZIP and AEP packages. Check `host.capabilities` in `plugin capabilities --json`. When the preview returns a `previewToken`, include `--if-preview TOKEN` with the revision to verify the plugin version, inputs and proposed edits.

[Sample code and packaging instructions](https://github.com/AvroraCL/arachne/blob/main/docs/extensions.en.md)

## Painting and revising multiple material slots

Version 0.4.0 supports trials, decals and editable text on secondary slots of registered GLB projects. Replace `Latch` with your slot name and prefix each command with `arachne --project PROJECT_ID`.

- Try `draw --slot Latch --from layers.json --preview draft.png`. Replace `--preview draft.png` with `--confirm TOKEN` to commit shapes and text in one undo step.
- Add a decal with `asset import --slot Latch --file logo.png --placement-json place.json`. A minimal placement file contains `{"x":0.5,"y":0.3}`.
- For a full UV map, use `asset import --slot Shell --slot Shell_2 --file color.png --placement-json '{"x":0.5,"y":0.5,"scale":1}'`. List each target slot explicitly. One undo restores all slots. The default scale is 0.25.
- Find IDs with `material layers --slot Latch --brief`. Edit a label with `text set --slot Latch --layer-id ID --text B14`.
- Adjust a UV decal in place with `material layer --slot Latch --layer-id ID --x 0.4 --scale 0.25 --rotation 15`. Replace the transform options with `--hide`, `--show` or `--delete` to change visibility or remove a layer. Deleting a group removes its children.
- For older projects, make a backup and run `material layer --slot Latch --layer-id ID --restore-maps` on the secondary source layer. This undoable operation recovers missing normal, ambient occlusion and emission maps from the original GLB. It skips configured channels.
- Use `material preview --slot NAME` to preview an unpainted GLB material, including its color, opacity and embedded maps. This temporary read adds no layers or undo steps. `--size original` reads the first eligible embedded map and uses the same sizing rules as import. It falls back to 512×512 if the dimensions are unavailable.
- Export existing texture sets with `material preview --all-slots --channel all --size original --output maps`. Each slot uses its first mapped fill, preferring base color, with a 4096-pixel long edge limit. Missing dimensions fall back to 512×512 and set `sizeFallback` in the receipt. Explicit sizes include `1024`, `2048` and `2048x1024`.

Version 0.4.0 allows 128 to 1,024 layers per material slot depending on memory. Check `remainingLayers` with `material slots`. Keep a copy before exceeding 64 layers if you need to reopen the project in 0.2.5.

## Assembly and shape checks

Source parts use meters, degrees and a Y-up world. For `rotation: [90,0,90]`, apply right-handed rotations about fixed world axes X, Y and Z in that order. The equivalent moving-axis order is local Z, Y, X. Local +X, +Y and +Z now point along world +Y, +Z and +X, respectively. A cylinder originally aligned with +Y points along +Z.

Save the tabletop and supports as separate part arrays and add them to the same source file. For a cutaway, build a fresh source from just the parts you want to keep. Give each part a unique name. Shared material names require identical color, metallic and roughness values.

Save the following arrays as `top.json` and `legs.json`, respectively.

```json
[{"name":"Top","shape":"cube","position":[0,0.76,0],"size":[1.2,0.04,0.68]}]
```

```json
[{"name":"Rail","shape":"cylinder","rotation":[90,0,90],"position":[0,0.71,0],"size":[0.04,0.6,0.04]}]
```

```sh
arachne project create --file desk.json --name Desk
arachne part add --file desk.json --from top.json
arachne part add --file desk.json --from legs.json
arachne project save --file desk.json --output desk.arcd
arachne project open desk.arcd --json
```

Replace `ID` with the returned project ID. For each row of views the next command renders clay above material using the same orthographic camera, framing and warm light. Add `--focus NAME` to isolate a part.

```sh
arachne view --project ID --views front,hero --compare-materials --output pair.png
```

The quick proof uses base color, metallic and roughness. Unpainted slots use GLB material factors. Check glass transmission, normal detail and scene lighting in a path-traced render.

For a GLB assembled outside the workbench, run `arachne part check-materials --glb room.glb --json` before import. Broken references return a nonzero exit code and list zero-based node, mesh, primitive and slot indices in `details.issues`. The report lists slots unused by any mesh primitive in `unusedSlots` and counts primitives using the default material in `defaultMaterialPrimitives`. Both are informational. The check never removes slots or rewrites indices.

## Local animation edits and rendering

Use matching workbench and CLI builds. When the frame and desired value are known, agents should use one `animation edit`. It reads the original key and revision, commits once with that revision and reads back from the workbench. Supply `--if-revision N` to require a specific prior revision. Replace ID with the project ID.

```bash
arachne animation edit --project ID --camera view --frame 80 --fov 50
```

A single edit returns the old and new values and revision. When both `verified` and `othersUnchanged` are true, skip additional queries. Checks cover every value and interpolation field in the key, other tracks and project document fields, excluding revision, update time and external file contents. Inspect current state on conflict. If verification fails after commit, check the project before retrying.

For multiple existing channels use `arachne animation edit --project ID --from edits.json` or `--from -` for standard input. The following edits share one commit and one undo step. See `animation edit -h` for names and indices. Specify each channel only once per key.

```json
[{"kind":"camera","target":"view","frame":80,"field":"fov","value":50},
 {"kind":"camera","target":"view","frame":80,"field":"eyeX","value":2}]
```

Across several operations, run `arachne project snapshot --project ID --output before.json` first, then `arachne project diff --project ID --from before.json` to list added, removed and changed sections and tracks. Choose a new filename. Fingerprints cannot restore a project.

For a read-only query use `animation key`. Omit the channel to read one raw key. For the separate steps below, replace N with the revision you read.

```bash
arachne animation key --project ID --kind camera --target view --frame 301 --channel 9 --brief
arachne animation key --project ID --kind camera --target view --frame 301 --channel 9 --set 42 --if-revision N --brief
arachne animation inspect --project ID --brief
arachne animation schema
```

Channel indices start at zero. Use `animation patch --from keys.json --if-revision N` for multiple keys and `environment patch --from world.json --if-revision N` for partial lighting changes. Include `--project ID` in each call. Object fields merge, arrays replace, and null clears optional fields. Each edit creates one undo step. A locked track or stale revision aborts the edit. Use `environment inspect` to read parameters without the panorama. An HDR or EXR file can replace world.json.

**Edit the sea**　Set and verify only the listed parameters in one command. Add `--if-revision N` for concurrent work. Omit `--hdr` and `--hdr-width` to reuse the panorama. Configure a ship wake in the editor before adjusting its foam.

```bash
arachne environment inspect --project ID --ocean --brief
arachne environment edit --project ID --hdr sky.hdr --hdr-width 4096 --height 1.36 --swell 1.33 --water-color '#123947' --detail 1.06 --wetness 0.89 --foam 0.46 --wake-foam 0.75 --fog 0.048 --brief
```

Use `--brief` for a short receipt. For opaque path-traced animation, use `--denoise oidn-detail` to retain fine material detail.

Path-traced exports reuse the same sample sequence per pixel. Continuous MP4 and WebM exports with OIDN enable temporal filtering by default. Use `--temporal off` if fast motion leaves trails. With `--resume` or more than 8,388,608 pixels, OIDN runs per frame only. Explicit `--temporal on` requires a continuous video export within this pixel limit.

Animation export defaults to `--upscale native`. Temporal filtering on continuous opaque path-traced video uses motion and depth to match visible surfaces, clears history at camera cuts and limits reuse on water. Multi-sample motion blur uses the previous temporal filter.

For faster previews, add `--upscale quality` (75% of output width and height) or `--upscale balanced` (two thirds, e.g. 720p to 1080p). Macs with unified memory and MetalFX support on macOS 13 or newer can also use `--upscale metalfx` at two thirds. These modes enable temporal processing, require sides of at least 16 pixels and at most 8,388,608 output pixels in total, and exclude resume, multi-sample motion blur and `--temporal off`. Fine lines and text may soften. Compare against native before delivery.

Enable the optional neural plugin with `arachne aep enable neural-render` or in the plugin center. Add `--neural-material "Flight deck" --neural-water` to `animation render` to process the named material and ocean. Use up to 32 distinct case-sensitive material names by repeating the material option, or specify water alone. Adjust `--neural-detail 35 --neural-stability 65` (defaults shown, range 0 to 100). This activates guided OIDN and requires native opaque path tracing within the same size limits as temporal reconstruction, without resume. Each PNG sheet cell starts a new history. The receipt counts eligible pixels across frames under `neural.affectedPixels`. The first frame counts as a reset.

To bring out panel seams and breaking waves, add the options below using your own material name. Repeat `--neural-relief` only for materials already selected. Both strengths accept 0 to 100. Relief defaults to 70 on opted-in materials. Wave contrast defaults to zero. Existing commands keep their previous appearance.

```sh
--neural-material "Hull enamel" --neural-relief "Hull enamel" --neural-relief-strength 85 --neural-water --neural-waves 80
```

Animation and still renders share the same hardware acceleration settings, with Metal preferred on macOS. Use `--json` to compare times in milliseconds. `drawMs` measures cumulative frame drawing, `elapsedMs` runs through file creation, and `totalMs` includes command setup and renderer shutdown. These times overlap. With `--brief`, `totalMs` appears only when the extra wait reaches one second.

Render a test sheet before starting a movie. The renderer uses the workbench graphics runtime. Select `--realtime` for rasterization. Videos mix audible tracks stored in the project for the selected range. The receipt reports the number of skipped browser-only tracks in `audio.skippedLocal`. Use `--audio on` to require sound and reject missing tracks before delivery. Collect cached files in the audio panel first. Use `--audio off` for silent output.

```bash
arachne animation render --project ID --frames 281,335,341,430 --resolution 640x360 --output views.png
arachne animation render --project ID --frames 281:430 --resolution 1920x1080 --samples 8 --denoise oidn --resume --output film.mp4
```

Use `--frame 301` for one PNG, `--shots shots.json` for an ordered list of frame and camera overrides, or `--compare views.png` to place a previous sheet on the left. MP4 and WebM support a frame range including both endpoints. With resume enabled, run the same command again to reuse verified PNG frames. Allow sufficient disk space. Changing the revision or render parameters starts a new cache. Completed jobs clear their frames.

**Prepare model maps**　With color alone, `arachne asset derive --file deck.png --output maps --wrap` estimates relief from brightness. Use `--wrap` only for tiling images. Supply separate grayscale maps and physical dimensions to keep painted markings out of the relief.

```bash
arachne asset derive --file deck.png --height-map height.png --roughness-map rough.png --metallic-map metal.png --ao-map ao.png --size-m 244x26 --relief-mm 34 --sobel --output maps --brief
arachne asset bind-pbr --file ship.glb --from bindings.json --output ship-pbr.glb --brief
```

The first command writes normal.png and orm.png. ORM stores ambient occlusion, roughness and metallic in red, green and blue. Red defaults to white if no occlusion map is supplied. The second command uses bindings.json to write a separate GLB. Paths are relative to the manifest. Choose materials by unique name or zero-based index.

```json
[{"material":"Flight deck","color":"deck.png","normal":"maps/normal.png","orm":"maps/orm.png","normalScale":0.93,"occlusionStrength":0.82}]
```

Use `material-batch --project ID --from slots.json --if-revision N` for editable GLB source materials already in the project. The primary material and active texture sets use layers.

## Animation imports and batch sampling

**Concurrent edits**　Before reading the animation, get the `revision` from `arachne project history --project ID --json`. For revision 2, add `--if-revision 2` to the import. If the project has changed, the command returns `conflict` and the current revision without writing or adding an undo entry. Read the latest animation and merge your changes before retrying. Omitting the flag keeps the original full replacement behavior.

{{animationImport}}

**Batch sampling**　The command reads the project once. Use `--frames START:END[:STEP]` with a default step of 1. The example returns frames 1, 3, 5 and so on through 239. It includes the end frame only if the stride lands on it.

{{animationFrames}}

The response contains the project `revision`, `fps` and an ordered `frames` array. Each row gives the requested `frame`, its timeline `sourceFrame` and the same `pose` as single-frame sampling. With `--clip Walk`, local frames start at zero. For a clip starting at frame 25, `--clip Walk --frames 0:2` samples timeline frames 25 through 27.

Each call accepts up to 4096 frames and 131072 track poses in total. Split larger jobs into batches and check that all revisions match before combining results.

## Open a vehicle model

Choose File → Open Project File or drop an OBJ, GLB or glTF into the workbench. An OBJ alone retains objects and material slots. Select the MTL and images with it to load their contents. An OBJ with no mapped faces gets a new packed UV atlas without source images. Existing UVs stay in place.

{{openModel}}

Replace the filename with your model. Add each companion file explicitly, for example `--attachment car.mtl --attachment hull.png`. Include external BIN files and images for glTF. Use `--no-textures` if images are missing. OBJ defaults to Y up. Use `--up z` for Z up.

Read `project` and `import.material` from the response. Check `import.generatedUV` for automatic unwrapping. Reuse the ID for edits. Each open creates a new copy. Automatic selection skips unpaintable slots and retains their objects. Use `--material Graphite` to select a material by its exact source name. For GLB and glTF this survives slot reordering. Duplicate names stop the import and the error lists paintable indices. Choose one with `--material 2` (zero-based). Use `--material-name 2` or `--material-name default` to match those literal names.

Enable 超界 UV 平铺 or add `--repeat-uv` only when slots without base color images should repeat the same pattern outside 0–1. This preserves coordinates. Existing base color images follow their samplers. Leave it off for UDIM tiles with distinct contents.

{{modelProof}}

Compare geometry and materials under fixed lighting before trying artwork with `draw --preview`. For more than four unpainted slots, `view --brief` returns a count. Use `--json` to list every name.

## Project checks and delivery presets

With the workbench running, enable the War Thunder skin exporter. In Material → Surface Tools → War Thunder Skin Export, check the source names, materials and normal convention. Save the preset with **保存交付预设**. Choose **按预设交付** and select that JSON file to download the skin ZIP, proof sheet and report. Use the DDS and BLK inside `skin.zip` for the game. The proof sheet uses fixed lighting and 512 px previews. Unpainted slots appear gray.

The preset includes resolved BLK mappings and selected original-texture protection rules. It excludes models, textures and extra DDS files. Use the regular export action when supplemental DDS files are required. Protection requires the original model and the protection extension. Review and save the preset again if collection membership or local protection changes.

For the primary material without browser protection rules, replace `m01` with the game texture stem. Omit `--skin m01` for a generic delivery without the game extension. Add `--glb-size 2048` to include a GLB.

{{deliveryInit}}

Keep the local workbench running for preflight and delivery. For War Thunder skins, enable War Thunder Skin Export. The CLI streams texture rows, encodes DDS files and verifies the ZIP locally without launching a browser.

CLI runs use only protection rules explicitly saved in the preset. Name the file `vehicle.delivery.json`. Preflight checks the UV fingerprint, material mappings, protection and configured acceptance rules without encoding DDS or writing files.

{{deliveryCheck}}

{{deliveryRun}}

Choose a new output directory each time. Delivery checks the revision, reads encoded DDS files back and verifies BLK references and ZIP contents before publishing. The report includes byte sizes and SHA-256 hashes. Check failures return `passed=false` with exit code 6. Inspect `failedStep` and `acceptance`. Check actual appearance in the game separately.

### Automatic model inspection

In War Thunder Skin Export, select **检查全模型** without opening a preset. Switch materials and hover over a green box to see its matching parts and estimated surface box aspect. **保存检查结果** saves the map, report and seam coordinates. The CLI works without the skin extension.

{{deliveryScan}}

Omit `--output` for results only. Replace `--brief` with `--json` to list each material’s `labels` and example color differences. Preflight and delivery also scan automatically. A regular delivery includes `inspection.png`. The complete `seams.json` is saved only by a standalone scan.

- Cyan marks UV splits within an object. Purple marks material boundaries. Counts refer to individual mesh edges with two valid adjacent faces. Open edges and non-manifold edges are counted separately.
- Orange marks at least three consecutive sample pairs with an RGB channel difference greater than 48. Short edges and narrow faces get a second pass that pairs interior texel centers along the seam. Material boundaries, UVs outside the base tile and independent UDIM tiles are excluded from color checks.
- Compare `sampled` with `seamEdges` for coverage. The sampled count includes both recovered edges (`supplemental`) and edges with fewer than three pairs where both texels changed (`sparse`). These counts can overlap. Check sparse results at higher magnification even when no difference was flagged. If 2K pairing fails, affected materials may need a native 4K preview. The `fineSampled` count includes only edges recovered at 4K. For registered GLB models, the scanner bakes only the native 8K rows needed for any finer pairs. See `sampled8k` for the number of additional edges recovered. The project resolution stays unchanged.
- Recovered edges store `pixelPairs` instead of lines. Use zero-based row-major indices from the top left with a stride of `sampleResolution` for each edge, falling back to `inspection.resolution` for older scans. See `skipped` for reasons such as missing interior texels (`noInteriorPair`), unmatched positions (`unaligned`), missing surface colors (`noCoverage8k`) or unavailable baking (`unavailable8k`).
- Green boxes mark editable text or groups of glyphs on 2K base textures. Hover for the reading, part and estimated surface aspect ratio. The estimate uses the center of the box. Editable text bounds may include transparent margins.
- Offline recognition supports rotated uppercase Latin letters, digits and hyphens. Reference shapes cover stencils, IBM Plex Mono, Source Han Sans, Liberation Sans, Sans Narrow, Serif, Mono, Noto Sans, Noto Serif, Caladea and Carlito, including bold and selected italic styles. No font installation is needed. The estimated `rotation` angle is clockwise in degrees from the positive horizontal axis. Boxes remain axis-aligned. See `recognized` for the count, `readings` for up to 12 distinct strings and `slots[].labels[]` for details. When `source` is `raster`, treat `content` as a suggestion. The weakest glyph match determines `similarity`, which is not a probability.
- The scanner retries lightly cropped print, thin joins and tight spacing. If one character remains unreadable, the label’s `partial` string marks it with □, as in □-05. The `inspection.partial` count is separate. Partial results are excluded from `recognized` and `readings`. Small or heavily clipped text, cursive and similar shapes can still be missed or misread.
- Yellow highlights two risks. `sparseContrast` marks contrast above 48 with fewer than three independent pairs. `filteredRisk` marks mean CIEDE2000 of at least 6 and peak of at least 10 across corresponding UV edges. `filtered2k` uses bilinear filtering in linear light at 2K. These counts can overlap each other and the orange count.
- Select a seam and click **定位双面** to see the paired orange and blue faces in 3D and UV. The panel lists up to 256 segments per material, putting orange findings first. The first 32 strong candidates are considered for repair. Check for intentional color breaks before using **生成修复层**. This adds a cropped color decal you can hide or undo. Where both sides share a flat base color, the tool checks the same inset paths at 2K and native 4K, proposes a 4K correction and checks the 2K preview. Textured regions can still use the 2K fit. The 4K maximum is the largest absolute RGB channel difference along those paths. Filtered edge differences are measured separately. Sparse samples, lettering, ambiguous ownership and protected maps can prevent repair. Scan again to measure the composited result.
- During export, `skin.mipChecks` lists the decoded mip levels of generated DDS files. For GLB color maps, `risk` counts affected segments and `new` compares to the preceding level. Unprotected DXT5 color maps also compare to their uncompressed source. The first level has `null` for new risks without a reference. Packed normals are excluded from perceptual comparisons.
- Optional **编号 OCR** is off by default. Enable it together with War Thunder Skin Export, scan the model, then download the [Ocrs recognition model](https://ocrs-models.s3-accelerate.amazonaws.com/text-recognition.onnx) and choose **导入 OCR 模型**. Click a green box for automatic deskew or set a clockwise angle and drag around one line. Recognition runs locally. Import the model again after closing the tab. When readings disagree, the plugin can retry with two different margins. For a clipped initial before a hyphen, it shows an inferred candidate alongside the raw reading only when the surviving strokes and neighbouring characters agree across several font samples. Check against the source. OCR leaves the project and CLI scan results unchanged.

Automatic findings are advisory. For enforced checks, review `labels[].bounds` and same-material `samples` in `seams.json` before copying the regions and paired lines into the following rules.

### Optional lettering, seam and protected region checks

Regional acceptance is off by default. Add a top-level `checks` array to the preset. This example shows one array element. Use a separate registered baseline with the same UVs, and adjust the coordinates and tolerances to your texture.

```json
{"baseline":"BASELINE_ID","area":{"material":"Porcelain","regions":{"code":[0.35,0.35,0.65,0.65]}},"rules":{"size":"2048","text":["code=23"],"aspect":{"code":[1.3,1.8]},"seams":{"edge":{"a":[0.55,0.71,0.59,0.71],"b":[0.55,0.715,0.59,0.715],"maxDelta":10}}}}
```

Coordinates start at the top left and run from 0 to 1. Checks compare color and material channels outside permitted regions and emission everywhere. Choose `2048`, `4096` or `both` for `size`. Each `text` region requires one upright editable text layer. The `aspect` range applies to estimated width divided by height on the model, using the ink bounds and UV stretch at the label center. Unmeasurable labels fail the check. For `seams`, specify corresponding segments just inside each island in the same direction. The maximum RGB channel difference along those sample lines must stay within `maxDelta`. Other seams are not scanned.

## Manage local projects

Run `arachne project list --json` to find the project ID, revision and total file size in bytes (`sizeBytes`, omitted when unavailable). Close the project in every window first. Both commands require an explicit ID. Pass `--if-revision` to guard against concurrent changes.

- Rename with `arachne project rename --project PROJECT_ID --name NewName --if-revision REVISION --json`.
- After user confirmation, move the project to the system trash with `arachne project delete --project PROJECT_ID --if-revision REVISION --json`. If recycling is unavailable the operation fails and leaves the files in place.

{{development}}

## Boards, vectors and batch delivery

Check board and layer IDs and the project revision first. Each example stands alone. Replace the uppercase placeholders and query again after each write for the latest `revision`.

{{imageLayers}}

Import a local SVG as a new board with editable paths, single-line solid-color text and embedded static PNG layers. Add `--document DOCUMENT_ID` to target an existing board.

{{imageBoardImport}}

Copy layers or a group to a different board. Separate multiple layer IDs with commas. To link the entire source board, use `place` and omit `--layer`.

{{imageBoardCopy}}

Create a linked board from a completed render job. Omit `--link` to keep a snapshot.

{{imageBoardRender}}

After rendering a multilayer EXR with the built-in path tracer, create a board with the beauty image and a blank paint layer visible. World normals, depth, key-light occlusion, object IDs and material IDs start hidden.

{{imageBoardRenderPasses}}

- Use `--passes normal,depth` to create a 16-bit linear data board with only those two passes. Other choices are `beauty`, `shadow`, `object` and `material`. Use `--document DOCUMENT_ID` to place layers on an existing board. Add `--layer LAYER_ID` to replace one image layer with a single pass.
- With `--link`, later full single-frame renders refresh the linked layers. Unavailable passes keep their previous images. Check `document` and `passes` in the receipt. Depth runs from near white to far black within that frame’s `depthRange`. ID maps use distinct solid colors. Keep the EXR for the original floating-point values.

Export a layer as SVG. Omit `--layer` for the whole board. Embedded PNGs include all original pixels, even those hidden by a crop or mask.

{{imageBoardSvg}}

Package all boards and their layer comps in a ZIP. Limit boards with `--document A,B` or omit `--comps` for current views only. Check the `files` count in the receipt. Existing files are protected by default.

{{imageBoardBatch}}

### Recolor a rendered object

List the object and material IDs for the frame, then place an independent color layer on a transparent background above the beauty image.

{{imageBoardRenderIds}}

{{imageBoardTint}}

Repeat `--object` and `--material` for up to 64 targets in a single EXR scan. Supply one shared `--color` or one per target, objects first and then materials. Missing, duplicate or fully hidden targets stop the whole edit. Undo once to remove the batch.

{{imageBoardTintBatch}}

Use `--object 3` to select an object by frame ID or `--object name:123` for an object named 123. Linking tracks unique names. For duplicate names, use a numeric ID and omit `--link`. Check `selection.pixels` in the color layer entry under `passes` for the selected pixel count. The original beauty image stays intact and the overlay color remains editable.

### Exchange layers with Photoshop and Krita

Import an 8- or 16-bit RGB PSD or an OpenRaster file with 8- or 16-bit still PNG layers as a new board. The input limit is 512 MiB. Check `warnings`, then use the returned `documentId` and new `revision` for the next step.

{{imageBoardImportLayered}}

The output extension selects the format. Change `poster.ora` to `poster.psd` for Photoshop. Existing files are protected by default. Use `--replace` only after confirming an overwrite.

{{imageBoardExportLayered}}

By default, placed images are cropped to the board. To leave room for reframing, add `--keep-placed` only when the recipient may see off-board pixels. Check `keptPlaced` for the number of native-size, pixel-aligned images retained. If none qualify, the command stops without replacing the output.

The layered copy uses the board depth and defaults to sRGB. For a wide-gamut RGB board, add `--color-space document` to embed its profile. Check `colorSpace` in the receipt. The copy retains groups and common blend modes. Text, shapes and effects are rasterized per layer. Keep the original project for further editing. Use PNG or EXR for linear data boards.

Choose PSD to retain clipping and separate bitmap masks. If an adjustment or conditional blend blocks export, merge the affected layers on a duplicate board or export a flattened PNG.
