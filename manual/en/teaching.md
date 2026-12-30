# AI teaching mode

An agent guide for live demonstrations, video production and reproduction of UI actions. Use the matching 0.5.0 workbench and CLI. Release 0.1.0 lacks these commands. [Markdown](https://avroracl.github.io/arachne/en/teaching.md) · [Agent JSON](https://avroracl.github.io/arachne/en/teaching.json)

## Choose an execution mode

- **Live collaboration.** Run `ui run --teach` in a dedicated workbench tab. The pointer, click rings, parameter transitions and captions accompany real actions. These can change the project.
- **Video or tests.** Restore a project archive in the isolated runner. Add `--video` to capture the workbench. Omit it to check the same script at full speed. Never replay on a production project just to capture footage.
- **Delivering artwork.** Use direct material, drawing or modeling commands. Follow Agent displays committed changes. Ordinary tabs do not accept UI scripts.

Read this chapter offline with `arachne ui guide --lang en --json`. The response contains `guide` and an executable `example` object. Use the [command index](operations.json) for preconditions and verification fields.

## Start one session

1. Start the local workbench. Verify the target with `arachne project list --json` and replace `PROJECT_ID` below. In a local development build, pass the running service's `--data-dir` with project commands. Prefer a copy for demos.
2. Run `arachne ui connect --project PROJECT_ID --json`. Open the returned `url` in a new local tab, keep it in front and wait for “AI 已连接” in the status bar. This single-use link expires after 120 seconds. Issuing a new one revokes the previous one. Keep links out of reports and scripts.
3. Run `arachne ui query --project PROJECT_ID --json`. Check `project`, `workspace`, `revision` and `controls` against your authorization. Only one agent tab can connect to a project. Verify ownership of any existing session.
4. Substitute the observed revision for `REVISION` and run the script below. Finish with `arachne ui disconnect --project PROJECT_ID --json`. Reloading, closing the tab or switching projects also disconnects it. Other tabs stay separate.

## First executable script

Download [demo.json](demo.json) or save the CLI’s `example` object as UTF-8 JSON using that filename. With the default M-01 layout it shows the right view, finds the UDIM brush and adjusts its diameter. This changes the workspace, view and tool setting without editing project data.

```json
{
  "version": 1,
  "steps": [
    {"op":"click","target":"workspace.material","caption":"Switch to Materials"},
    {"op":"wait","path":"viewportReady","equals":true,"timeout":30000},
    {"op":"view","value":"right","caption":"Inspect the right side"},
    {"op":"reveal","target":"texture.diameter"},
    {"op":"set","target":"texture.diameter","value":48,"writes":0,"caption":"Set the brush diameter to 48 pixels"},
    {"op":"assert","target":"texture.diameter","path":"value","equals":48},
    {"op":"checkpoint","name":"brush"}
  ]
}
```

```sh
arachne ui run --project PROJECT_ID --from demo.json --if-revision REVISION --teach --speed 1.25 --json
```

Require `passed:true`, seven steps in `trace`, brush in `checkpoints[0].name` and an unchanged `final.revision`. Live checkpoints record state. The isolated runner also captures screenshots.

## Plan shots and actions

The demo works with 0.4.0. Wait for `viewportReady` when you only need to move the camera. Use `{"op":"wait","path":"viewport.previewReady","equals":true,"timeout":40000}` for step two before brush controls or screenshots. This waits until the view stops moving and the visible material and individual texture slots finish their preview requests. Path tracing may still be sampling.

For split views, use `{"op":"checkpoint","name":"split","timeout":60000}`. Capture waits for the current frame in each visible viewport. Camera controls and `viewport.previewReady` still require a single ready viewport.

Choose one observable result per shot and the shortest sequence that shows it. Use `caption` on the relevant step. Skip narration of routine clicks. Teaching speed accepts `--speed` from 0.1 to 8 and defaults to 1. Omit `--teach` to run identical actions and assertions without the presentation.

|Goal|Script contract|
|---|---|
|Locate|Filter with `ui query --prefix texture.`. Only visible controls are returned. Use `reveal` to open a panel, then query again. Use the returned `id`. Never guess coordinates, layer IDs or option values.|
|Navigate or adjust|Use `click` for buttons, `set` with a typed `value` for fields, and `options` for choice values. Use `view` for right, front, fit or another camera pose.|
|Synchronize and check|`wait` waits until `path` matches `equals`. Supply `timeout` in milliseconds. `assert` checks immediately. Include target to read a control, omit it to read workspace or project state. Check the relevant `paint` fields after writes.|
|Hold and capture|Give each `checkpoint` a unique name. Reserve `pause` with ms for pacing. Use state waits for loading. `writes` checks a revision delta of 0 or 1 after execution.|
|Reproduce gestures|Reuse recorded `stroke` and `drag` data. Match the initial model, layers, texture set and channel. Keep `bind` for new material layers. Never invent pressure, transforms or projection data.|

## Batch viewport controls

Use Object mode in the connected Modeling workspace. Run `arachne viewport status --project ID` to get the area, revision and model fingerprint. Specify `--area` when several viewports are visible. Supply the same project ID for each command.

- `viewport list` returns node IDs, display and source names, collections, materials and visibility. Use `--name` for exact matches. Combine `--match`, `--material`, `--collection`, `--visible` and `--selected` as needed. Pass `nextOffset` to `--offset` for the next page.
- `viewport select --ids 0,4,8` replaces the selection. Other actions include `add`, `remove`, `toggle`, `all`, `invert` and `clear`. Check targets with `--dry-run` and guard changes with `--if-revision` and `--if-model`. Invalid IDs, ambiguous names and attempts to select locked objects reject the entire batch.
- `viewport isolate` frames the selection in local view. Use `exit-local` to restore the camera and retain earlier hides. Use `frame` to focus, `hide` or `hide-unselected` to hide, `show --ids 4` to exit local view and reveal a node, and `show-all` to reset temporary visibility.
- `viewport select --from selection.json` accepts an array of node IDs or names, or a successful selection receipt from the same project and model. It reads the receipt's `selection`. Mesh indices can differ from node IDs.

Scripts can use `{"op":"objects","value":{"action":"isolate","ids":[0,4]}}`. In a single viewport, assert `viewport.local`, `viewport.counts.visible` or `viewport.selection.length`. These commands leave project history unchanged.

## Collect gestures and export video

With the operator's consent, run `arachne ui record --project PROJECT_ID --json` in the dedicated session. The status bar indicates recording. Once changes are saved, run `arachne ui stop --project PROJECT_ID --output take.json --json`. Review `warnings` before replaying from the same initial state. Esc discards the capture. The script contains actions only.

Supported gestures include image, material and UDIM strokes, object transforms, moving image layers, single-layer reordering, numeric adjustments and timeline drags. External file drops, multi-layer reordering and vertex drags are incomplete. See the [recorded M-01 example](https://github.com/AvroraCL/arachne/blob/main/examples/ui/m01-gestures.json).

From `workbench/console` in the source tree, use Node 24, built native tools and Playwright Chromium. Each run restores an independent copy of M-01.

```sh
npm run ui:run -- --from demo.json --out test-data/check
npm run ui:run -- --from demo.json --video --speed 1.25 --out test-data/lesson
```

Use `--archive` to select another archive. Review `report.json` and checkpoint PNGs, then inspect captions, stroke placement and the final frame in `lesson.webm`. A successful run alone cannot establish visual quality.

## Stop on failure

Stop on `passed:false`, a nonzero exit, a revision conflict or user takeover. Keep `step`, `error` and any `observed` value. Query actual state first. Use `arachne ui resume --project PROJECT_ID --json` only when `canResume:true`, the cause is resolved and the session, revision and workspace are unchanged.

Esc or `arachne ui cancel --project PROJECT_ID --json` stops playback. Committed changes remain. Checkpoints do not roll them back. Never repeat an uncertain write after a disconnect. Report actual changes, checks and remaining failures.

## Batch strokes and session recovery

Check availability with `arachne image --help`. For unattended drawing use `image layers`, `image stroke` and `image export` as described in [drawing and delivery](https://avroracl.github.io/arachne/en/cli.md). Use UI playback to show the actual interface.

Set `texture.tool` to `paint`, `clone`, `smear` or `path`. For the last three tools use boolean controls such as `texture.sync.roughness` to synchronize channels. For paths, choose `texture.pattern.shape` and set `spacing`, `angle`, `smooth`, `seed` and `tint` under the same prefix. Particle shapes also support `spread` and `gravity`. Select the tool before querying the available options.

A viewport tile stroke uses `op:stroke`, `target:texture.brush` and `writes:1`. Keep the recorded camera, canvas dimensions and `scale`. Clone stores the donor offset from the start of the stroke in pixels in `offset`. Smear follows the drag direction. Path material stores the shape, seed and links in `pattern`. The active channel comes first in `channels`, followed by the synchronized maps. One undo reverts all affected tiles and channels. Match the model, base maps, UVs and channel before replaying on a project copy.

Set `texture.pressure` to `none`, `size`, `opacity` or `both`. Only pen strokes with an active pressure axis store `value.pressure` (`size`, `opacity` or `both`). Each `path` row then contains `[ms, u, v, calibrated pressure]` with pressure from 0 to 1. Replay uses these samples directly, without applying local pressure settings again. Mouse and fixed strokes keep three columns. `texture.opacity` accepts 1 to 100, and `texture.hardness` accepts 0 to 100. Path stamps accept neither pressure nor hardness.

Keep the recorded `maskTarget` when editing a stroke mask with `texture.brush`. Its `number` identifies the tile and `index` counts strokes in this channel from the bottom, starting at zero. `asset` identifies the original stroke image. Set `reveal` to `false` to erase or `true` to restore. Playback stops if the stroke was replaced or hidden. A drag that leaves the mask unchanged creates no revision or script step.

A recorded 2D stroke uses `op:stroke`, `target:image.brush` and `writes:1`. Keep the recorded value fields document, layer, plane (material or mask), duration in milliseconds and brush. Keep uv true, radius, opacity, hardness, stamps and breaks. Recorded coordinates use the internal 4096 grid. Canvas-relative points and pixel radii require conversion.

Use `arachne ui status --project PROJECT_ID --json`. An unacknowledged cancellation disconnects after five seconds. Disconnect also requests cancellation. Verify the current revision before reconnecting.
