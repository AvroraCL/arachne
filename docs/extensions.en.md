# Arachne Extension Protocol 1

[中文](extensions.zh-CN.md) · Development builds only. The 0.2.5 installers predate AEP.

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

## Distribution and trust

Install a local file, an HTTPS URL or `github:owner/repo/asset` for an asset from the latest stable release. A custom HTTPS catalog serves a JSON array with entries like `{"id":"tint","name":"Tint","version":"1.0.0","url":"https://example.org/tint.arcplugin","digest":"64 hex digits from the packer"}`. Expand the source to select a package. Resuming a download requires range requests and a strong ETag.

Use `plugin enable ID`, `disable`, `update`, `rollback` and `remove`. Updates fetch the original URL. Select a new file for local installs. Installation, update and removal requests require UI approval. Rolling back swaps the current and previous versions and locks updates. Unused packages are cleared on removal. Grants live in `.extensions` in the local data directory, outside project files.

Verify signer fingerprints independently with the author. A signature proves control of the key. **Native programs require separate trust for each version and can access files and the network as your OS account. Preview prevents host edits but cannot prevent external program side effects.**

### Recovery

Retry interrupted downloads. The workbench checks the range and expected length. To repair a damaged or missing package, select the same payload with the same signing identity. This preserves activation, version locks and trust.

If local extension records cannot be read, extensions pause and projects remain accessible. In Settings → Extensions, choose **Back up and reset extensions**. The previous directory remains under `.extensions.backup-<id>` in the local data folder. Reinstall and approve third-party extensions separately.

## Authoring

See the [isolated tint panel](../examples/plugins/tint), [Python palette reader](../examples/plugins/swatches) and [Rust validator](../workbench/console/native-paint/aep.rs). Set `api` to 1. Use three numeric version components. IDs start with a lowercase letter and may contain lowercase letters, digits and hyphens. Commands are addressed as `plugin.command`. All declared `parameters` are required. Types are `string`, `number`, `boolean`, `array` and `color`.

| Permission | Host capability |
| --- | --- |
| `material.read` | Use `inspect` to read slots and layer metadata |
| `material.write` | Propose edits to existing layers. `tint` requires read access as well |
| `texture.read` | Receive tile metadata and request temporary PNGs for a trusted process |
| `panel` | Provide a self-contained HTML `panel` for a sandboxed iframe |
| `process` | Provide an `executable` for `rpc` commands |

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

The AEP catalog in this fork includes video editing and an opt-in agent. `ARACHNE_LEAN=1` omits the packages. Restoring an official component requires a signed payload matching the build catalog digest. The core retains 3D animation, encoding and project storage. Saving a copy preserves the composition when the editing UI and compositor are absent.

The [community plugin catalog](community-plugins.zh-CN.md) exposes AEP commands under `aep.` for preview. AEP retains grants, commits and rollback. Camo registers through a separate build profile. See the [adapter](../examples/camo-translator/README.md).

Run `node --test tests/extensions.test.mjs` and `npm run verify:extensions`. With the Camo Python environment configured, run `npm run verify:extensions-camo` to check handoff. Full DDS and BLK conversion requires the external converter and `node tests/camo-live-integration.mjs`.
