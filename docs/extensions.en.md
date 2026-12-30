# Arachne Extension Protocol 1

[中文](extensions.zh-CN.md) · Available in Arachne 0.3.0 and later.

## Try the sample

Build the native tools and start the local workbench from `workbench/console`. Open a copy of [M-01](../examples/m01/M-01.arcd). Use the CLI for the same data directory.

```sh
npm run plugin:pack -- ../../examples/plugins/tint tint.arcplugin
arachne plugin install tint.arcplugin
```

Review the package and permissions in **Settings → Extensions**. After approval, open **Window → 批量调色**. Select two fill layers, preview the colors and apply. Undo restores both layers together. For the same workflow in the CLI, use the project ID and replace `N` with the preview revision.

```sh
arachne plugin list --json
arachne plugin inspect tint --json
arachne plugin run tint.layers --project ID --json
arachne plugin run tint.apply --project ID --from args.json --preview --json
arachne plugin run tint.apply --project ID --from args.json --if-revision N --json
```

Use `{"slot":"Porcelain","layers":["LAYER_ID"],"color":"#3274b6"}` for `args.json`. Substitute actual IDs from the same slot, choosing editable fills with a base color and no color map. Review `changes` and repeat the preview if the revision changes. A `committed` result updates the workbench. Save your project separately.

## Optional CAD export (0.4.0)

[CAD Bridge](../examples/plugins/cad-bridge/) requires an updated host and CLI. The `design.read` permission provides a trusted local process with verified part recipes in meters, assembly transforms, supported operations and preflight issues. With `file.output`, a process can write `result.step` or `result.iges` in its job directory and return the matching lowercase `outputFormat`. Preview produces no download. The workbench uses a single-use link that expires after ten minutes. The CLI streams the file with `plugin run … --output PATH` and refuses to overwrite existing files.

## New in 0.3.4

If you use the 0.3.2 binaries, use the [matching Studio sample](https://github.com/AvroraCL/arachne/tree/v0.3.2/examples/plugins/studio).

These features require 0.3.4 or later. Check `host.capabilities` in `plugin capabilities --json` to distinguish builds with the same version number.

### Packaging and invocation

Run these commands at the repository root. The CLI detects the manifest format. Validation does not execute plugin code. Existing signing scripts and approval steps still apply.

```sh
arachne plugin pack examples/plugins/studio --output studio.arcplugin
arachne plugin validate studio.arcplugin
arachne plugin pack examples/plugins/project-summary --output summary.zip
arachne plugin validate summary.zip
arachne plugin capabilities --json
```

- Run either format with `plugin run COMMAND --input request.json --key UNIQUE_KEY --wait`. This combines planning and execution with the same input as `plugin plan`. Reuse a key for a retry. AEP jobs on this path only produce previews.
- Direct AEP calls take raw parameters in `--from args.json`. Both `studio.array` and `aep.studio.array` work. Use `--if-revision N` for writes and render submissions, including tint and native layer edits.
- Preview with `--preview`, then replace that flag with `--if-revision N --if-preview TOKEN` using the response fields `revision` and `previewToken`. Preview again after changes to the project, package, arguments or proposed edits. Trusted programs can still perform external operations during a preview.
- Older scripts can continue direct submissions with the revision alone. For direct CLI previews the running host remembers the latest matching project, command and revision in a cache of up to 512 entries. Pass an explicit token for concurrent use, restarts and scheduled plans.

### Optional requirements and fields

Add `requires` at the top level of either manifest. All three fields are optional. Use an OS name or OS and architecture. Cross-platform packaging is supported. Installation and validation check the current host. Capability requests never grant permissions.

```json
{
  "requires": {
    "minVersion": "0.3.2",
    "platforms": ["darwin", "win32-x64", "linux"],
    "capabilities": ["animation.clips", "parameters.selectors"]
  }
}
```

Mix type strings and detailed fields in an AEP command's `parameters`. Bounds are inclusive. Enum values must match the declared type. Scalars with defaults may be omitted. Forms and CLI calls share the Rust validator.

```json
{
  "node": {"type":"number","selector":"object"},
  "axis": {"type":"string","enum":["X","Y","Z"],"default":"X"},
  "count": {"type":"number","minimum":2,"maximum":128,"default":2},
  "mm": "number"
}
```

The `object` selector requires `model.read` and returns a numeric node index or a string name. Other selectors return strings. Use `bone` with `animation.read`, `slot` or `document` with `paint.read`, and `brush` or `image` with `brush.read`.

### Animation and mesh pages

- `studio.timeline` includes `clips` and `bones`. Pass `{"clips":[{"name":"Idle","start":1,"end":24}]}` to `studio.clips` (`animation.clips`) to replace all named ranges. An empty array removes ranges and keeps keys.
- `studio.keys` supports `{"track":"bone","target":"root","keys":[{"frame":4,"values":[0,0,0,0,0,15],"interpolation":"linear"}]}`. Use an existing bone ID. Values are XYZ translation followed by rotation in degrees. Both edits require animation read and write permissions.
- The [layered character example](../examples/face-keys/README.md) converts head angles, blinks and jaw opening into reviewable `studio.keys` requests using Rust. It includes an editable project and a contact sheet.
- With `mesh.read`, start `studio.page` (`mesh.page`) with `{"node":0,"primitive":0,"offset":0,"limit":4096}`. Keep the revision fixed and use the returned `next` offset until null. Vertex and triangle rows start at the same offset and may end separately. Triangle indices stay global. Available memory limits page size. Trusted programs can supply the same four arguments to read a page in `params.mesh`.
- With additional `mesh.write`, pass `{"node":0,"primitive":0,"offset":100,"positions":[[1,2,3],[4,5,6]]}` to `studio.patch` (`mesh.patch`) to set local absolute positions for rows 100 and 101. Preview, apply and undo each chunk separately. Read the new revision and target vertices after each write. Keep using `mesh.move` for sparse edits and `mesh.replace` for whole topology replacement. Native policy requests are limited to 8 MiB.

## Distribution and trust

Install a local file, an HTTPS URL or `github:owner/repo/asset` for an asset from the latest stable release. A custom HTTPS catalog serves a JSON array with entries like `{"id":"tint","name":"Tint","version":"1.0.0","url":"https://example.org/tint.arcplugin","digest":"64 hex digits from the packer"}`. Expand the source to select a package. Resuming a download requires range requests and a strong ETag.

Use `plugin enable ID`, `disable`, `update`, `rollback` and `remove`. Updates fetch the original URL. Select a new file for local installs. Installation, update and removal requests require UI approval. Rolling back swaps the current and previous versions and locks updates. Unused packages are cleared on removal. Grants live in `.extensions` in the local data directory, outside project files.

Verify signer fingerprints independently with the author. A signature proves control of the key. **Native programs require separate trust for each version and can access files and the network as your OS account. Preview prevents host edits but cannot prevent external program side effects.**

### Recovery

Retry interrupted downloads. The workbench checks the range and expected length. To repair a damaged or missing package, select the same payload with the same signing identity. This preserves activation, version locks and trust.

If local extension records cannot be read, extensions pause and projects remain accessible. In Settings → Extensions, choose **Back up and reset extensions**. The previous directory remains under `.extensions.backup-<id>` in the local data folder. Reinstall and approve third-party extensions separately.

## Modeling, painting, animation and rendering

The [studio example](../examples/plugins/studio/manifest.json) exposes 24 commands without an executable. Build the current native tools, start the workbench and run these commands in `workbench/console`.

```sh
npm run plugin:pack -- ../../examples/plugins/studio studio.arcplugin
arachne plugin install studio.arcplugin
```

Approve the package in Settings. Open the example under Window or try the CLI on a project copy. Put `{"node":0,"axis":"X","mm":25,"count":2}` in `args.json`, replacing 0 with a node from the first command. Replace ID with the project ID and N with the preview revision.

```sh
arachne plugin run studio.objects --project ID --json
arachne plugin run studio.array --project ID --from args.json --preview --json
arachne plugin run studio.array --project ID --from args.json --if-revision N --json
```

All new mutations and render submissions require the current revision. A preview returns a summary and never queues a render. Read and preview again after conflicts. Each edit is one undo step. Manage renders in the job queue. Copy only the command schemas you need. Require the first permission for queries and both for changes.

| Permissions | Command kinds and scope |
| --- | --- |
| `model.read`, `model.write` | `model.list` returns node indices and names. Native GLB meshes support `model.array`, `model.mirror`, `model.inset` and `model.extrude`. Use local X/Y/Z and millimeters. Face tools require a primitive index and triangle indices. The query omits raw geometry. |
| `paint.read`, `paint.write` | `paint.list` lists targets. `paint.layer` adds a paint layer to an existing slot and returns `data.created`. Use `paint.stroke` for base color, `paint.mask` for mask values and `paint.image` for existing pixel layers. Pass 1–1024 normalized `[u,v,pressure]` stamps per stroke with optional pressure. Radius ranges from 1/4096 to 1/8. |
| `animation.read`, `animation.write` | `animation.list` reads the main timeline. `animation.insert` adds 1–128 full keys to one unlocked track. Occupied frames and out-of-range keys are rejected. Interpolation supports linear, smooth, step, in and out. |
| `render.read`, `render.run` | `render.info` reports limits. `render.submit` accepts width, height, samples and device (auto, cpu or gpu), using the saved camera when present. Pass `data.id` as `job` to `render.status` to get the local PNG URL and SHA-256 on completion. Queueing leaves the project unchanged, so `committed` stays false. |

Use `opacity` with a primary layer ID and one value, `object` with a unique name or `*` and XYZ translation, rotation in degrees and scale, or `camera` with target `view` and eye, target, up, FOV, orthographic height and a 0/1 orthographic flag.

Trusted programs receive scoped summaries in `params.model`, `params.paint`, `params.animation` and `params.render` according to grants. A JSON-RPC result may propose one `aepAction` per call, mutually exclusive with `edits`. Replace the layer ID in this example result.

```json
{"aepAction":{"kind":"animation.insert","args":{"track":"opacity","target":"LAYER_ID","keys":[{"frame":1,"values":[0.5],"interpolation":"linear"}]}}}
```

## Authoring

### Mesh buffers and project brushes

These six commands are included in studio. Use a copy. Older builds may not replay the new geometry steps.

- `mesh.read` enables `mesh.get` for one static GLB triangle primitive. Pass zero-based `node` and `primitive` to obtain local positions, UVs, normals, triangle indices, world matrix and groups. Trusted RPC calls with both arguments receive `params.mesh`. Use mesh.page for large primitives on current main.
- Add `mesh.write` for `mesh.move`, e.g. `{"node":0,"primitive":0,"moves":[[2,[0.1,0.2,0.3]]]}`. Absolute local positions move shared seam vertices together and preserve UVs. For `mesh.replace`, pass the same address plus `positions`, per-vertex `uv` and `triangles`. Replacement rebuilds normals and clears seam and sharp flags on that primitive. Textures are not reprojected.
- `brush.read` exposes presets and tip image IDs through `brush.list` and RPC `params.brushes`. Add `brush.write` for `brush.create`, e.g. `{"id":"chalk","name":"Chalk","settings":[["roundness",35],["grain",25],["pressureSize",true]]}`. Use existing image IDs for `tipAsset` and `textureAsset`.
- `brush.stroke` needs `brush.read`, `paint.read` and `paint.write`. Pass `brush,document,layer,color,points,seed` for an existing 2D pixel layer. Use normalized stamps as in `paint.image`. Resolved settings and an unsigned 32-bit seed allow replay without the plugin.

### Local render engines

The [clay renderer](../examples/plugins/clay) projects static triangles using the supplied camera and its own lighting. It uses Python 3 with no extra packages. Set `ARACHNE_PLUGIN_PYTHON` to the interpreter's absolute path before starting the workbench on Windows. Review the executable before granting local user privileges. Declare `process`, `mesh.read`, `texture.read`, `render.read`, `render.run` and `render.external`.

```sh
npm run plugin:pack -- ../../examples/plugins/clay clay.arcplugin
arachne plugin install clay.arcplugin
```

Approve and trust the package in the extension center. Save `{"width":480,"height":360}` as `size.json`.

```sh
arachne plugin run clay.render --project ID --from size.json --preview --json
arachne plugin run clay.render --project ID --from size.json --if-revision N --json
```

Declare `render.external` directly. Preview never launches it. The queued job supplies a textured GLB from the frozen revision in a temporary directory. JSON-RPC parameters are `project,revision,width,height,camera,lighting,visibility,scene,output`. Camera can be null. The scene may contain hidden objects. Apply visibility in the renderer. Read `scene.glb`, write a single sRGB RGB8 or RGBA8 PNG to `frame.png` at the exact dimensions (128–4096 per axis, up to 80 MiB), and return `{"rendered":true}` as the result. Query `clay.status` with `{"job":"JOB_ID"}`. Resubmit interrupted renders from the plugin. Saved jobs cannot launch an executable.


### Manifest and permissions

See the [isolated tint panel](../examples/plugins/tint), [Python palette reader](../examples/plugins/swatches) and [Rust validator](../workbench/console/native-paint/aep.rs). Set `api` to 1. Use three numeric version components. IDs start with a lowercase letter and may contain lowercase letters, digits and hyphens. Commands are addressed as `plugin.command`. Parameters without defaults are required. Types are `string`, `number`, `boolean`, `array` and `color`.

| Permission | Host capability |
| --- | --- |
| `material.read` | Use `inspect` to read slots and layer metadata |
| `material.write` | Propose edits to existing layers. `tint` requires read access as well |
| `texture.read` | Receive tile metadata and request temporary PNGs for a trusted process |
| `panel` | Provide a self-contained HTML `panel` for a sandboxed iframe |
| `process` | Provide an `executable` for `rpc` or `render.external` commands |

The host provides a Window menu entry and forms. Set `toolbar` or `texture` for extra entry points. A `shortcut` like `Mod+Alt+Shift+T` opens the panel. Custom panels receive a private `event.ports[0]` and post `{command,args,preview,revision}` using a local command ID. The `host` kind is reserved for verified first-party components.

### Process interface

Ship a standalone program for the target OS, using `.exe` on Windows. For Python set `ARACHNE_PLUGIN_PYTHON` to an absolute interpreter path before launching the workbench. Each invocation reads one JSON-RPC 2.0 request on stdin and returns a single matching response on stdout. The limits are 120 seconds and 4 MiB of output.

```jsonl
{"jsonrpc":"2.0","id":"123","method":"swatches.count","params":{"project":"ID","revision":7,"args":{},"preview":true,"slots":[]}}
{"jsonrpc":"2.0","id":"123","result":{"colors":{"#3274b6":2}}}
```

Return up to 128 `result.edits` entries such as `{"slot":"Porcelain","id":"LAYER_ID","visible":true,"roughness":0.42}`. Combine changes to the same layer in a slot into one entry. Allowed properties are `color`, `roughness`, `metallic`, `opacity` and `visible`. Rust validates the batch for a single preview or undoable commit. For PNGs declare a `tiles` array parameter and pass `[{"slot":"Porcelain","tile":1001,"channel":"color"}]`. Chromium renders the requested maps. Each `params.tiles[].file` is relative to the temporary working directory. Files are removed after the invocation. The limit is 32 PNGs totaling 512 MiB.

### Packaging and checks

Optionally append the path to an Ed25519 private key to the pack command. Keep the key outside the package. The UTF-8 JSON envelope contains a `payload` string encoding `manifest` and `files` (flat filenames to Base64), and `digest`, the SHA-256 of that exact UTF-8 string. Signed packages include a PEM public `key` and a Base64 `signature` over the same bytes. Maximum package size is 32 MiB.

The 0.4.0 AEP catalog includes marking OCR, MMD import, neural reconstruction, video editing, the opt-in agent, War Thunder skin export, original texture protection, blind comparisons and photo studio tools. `ARACHNE_LEAN=1` omits the packages. Restoring an official component requires a signed payload matching the build catalog digest. The core retains 3D animation, encoding and project storage. Saving a copy preserves the composition when the editing UI and compositor are absent.

The [community plugin catalog](community-plugins.zh-CN.md) exposes AEP commands under `aep.` for preview. AEP retains grants, commits and rollback. Camo registers through a separate build profile. See the [adapter](../examples/camo-translator/README.md).

Run `node --test tests/extensions.test.mjs` and `npm run verify:extensions`. With the Camo Python environment configured, run `npm run verify:extensions-camo` to check handoff. Full DDS and BLK conversion requires the external converter and `node tests/camo-live-integration.mjs`.

## Paint inspection presets

Choose Paint Proof in the viewport shading settings to move the light without moving the camera. You can also enable the [grazing light example](../examples/plugins/grazing/) and open it from the same settings. Switch back to material preview to compare. This leaves the project, textures and final render lighting unchanged.

Declare `material.read` and `panel`, supply a panel and reserve the AEP 1 inspect command `viewport-preset`. When opened from shading settings, the isolated panel receives `viewport` with the project `revision`, the `total` number of named material slots, up to 128 `slots` and a catalog of `adapters`. Each slot describes the first material's channels by source, size, color space and texture version. Missing maps only have `source: 'missing'`. File paths, pixels and GPU handles stay in the host.

Use the private MessagePort to select a registered adapter and settings. Follow its advertised `fields`. Omitted fields use their defaults.

~~~js
port.postMessage({type: 'viewport.preset', adapter: 'arachne.paint-proof',
  settings: {azimuth: 270, elevation: 12, intensity: 4, invertY: false}})
~~~

Invalid settings return `error`. Success closes the panel. A different project, a stale revision or disabling the plugin invalidates pending requests. This port accepts presets only. It cannot run project commands, scripts or shaders.

## Viewport base color mip preview

A panel with `panel` and `material.read` can declare `{"id":"viewport-mips","kind":"inspect","label":"Inspect slots"}`. This reserved command ID opts into the shading toolbar. Normal window launches and inspect commands still work. Choose between multiple providers in shading settings.

A viewport launch adds `mips: {slots, maxSize, maxBytes}` to the initial panel message. Slots are material names in the current view. The panel selects and decodes files and uses its private MessagePort to submit one temporary override. This port does not execute project commands.

~~~js
// Tightly packed sRGB RGBA8 ArrayBuffer, first row at the UV origin.
const levels = [{width, height, rgba}]
port.postMessage({type: 'viewport.mips', chains: [{slot, levels}]}, [rgba])
~~~

Use up to 128 unique slots. Halve each dimension with floor rounding down to a minimum of one. Short chains are valid. Dimensions are capped at 8192 and the device limit. Each viewport accepts up to 128 MiB of pixel data plus GPU storage. Share one levels array between slots to reuse a texture and transfer each buffer only once. Errors return `{error}`. Success closes the panel. Only interactive frames see the override. Minification stops at the last supplied level. Leaving the mode, replacing the model or disabling the provider frees the textures.

## File arguments and animation batches

Native RPC commands require `process` and `file.input`. Declare `"parameters":{"pose":"file"}` to receive e.g. `{"pose":{"name":"pose.vpd","data":"YWJj"}}` after selection. A file contains a basename and standard Base64, up to 4 MiB decoded. This limits host input only. Trusted executables still have OS access. The bundled MMD importer streams large uploads separately.

Grant `animation.read` and `animation.write`. Get IDs from `animation.list`. Both `animation.insert` and `animation.batch` accept `shape` weights from 0 to 1. A batch takes up to 16,384 complete keys across distinct track/target pairs with one preview, commit and undo. Missing or locked targets, frame conflicts and out-of-range keys reject the entire batch.

```json
{"aepAction":{"kind":"animation.batch","args":{"tracks":[{"track":"shape","target":"FACE_ID","keys":[{"frame":15,"values":[0.7],"interpolation":"linear"}]}]}}}
```

## Shared field evaluation (development builds)

A trusted native `rpc` command can request `process` and `gpu.compute` to evaluate geometry field instructions on numeric samples. Reading project mesh data still requires `mesh.read`.

Return only the compute request on the first invocation. This JSON-RPC `result` doubles the X coordinate.

```json
{"gpuCompute":{"rows":[[3,0,0,0,0,1,0,0,0]],"field":[{"type":"attribute","column":0},{"type":"value","value":2},{"type":"math","operation":"multiply","a":0,"b":1}]}}
```

The host runs the same command again in a fresh directory with the original parameters and `params.gpuResult`. The example yields `{"backend":"cpu","values":[6]}`. Avoid side effects in the first invocation. Return the final result or proposed edit on the second. Only one round is allowed. A compute request cannot include exports or edits.

- Each row contains nine finite numbers in order, position XYZ, normal XYZ, UV and index. Columns and instructions are zero-based. The host returns the first component of the last node for each row in input order.
- Supply 1 to 131,072 rows. The graph is limited to 64 KiB and 128 instructions. The whole reply must fit in 4 MiB.
- Batches of at least 65,536 rows and up to 32 supported instructions can use single-precision GPU arithmetic. Operations include values, columns, basic arithmetic, min/max, remapping, vectors, components and noise. Small batches, conditions, named attributes and unavailable devices use the double-precision Rust evaluator. Use CPU for precision-sensitive decisions. Custom shaders are not accepted.
