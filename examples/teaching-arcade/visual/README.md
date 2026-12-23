# Native Arachne arcade follow-along film

A downstream example, not a second authoring language or an Arachne-core modification.
Consumes the native arcade build's `trajectory.json`, .arcd and exact stage GLBs.
All displayed command names/parameters are taken from actual native CLI success
receipts. Archived snapshots are checked against their SHA-256, native part
counts, and selection names before rendering. Text logs and the resulting
frame-level receipts record which stage supplied every output frame.

The optional independent GUI proof directory permits *exact recorded transform
samples* for the body: the recorded object matrix paths must refer to the exact
seed GLB, successful GUI receipts must connect three sequential revisions,
and the verified CLI terminal geometry must match. GUI physical key sequences
are displayed only for this role. Other stages are committed native snapshots,
never inferred Blender operations. The visual time axis is condensed and isn't
a claim of literal wall-clock timing. A stage transition with topology changes
is shown as a cut, not invented interpolation.

## Reproduce

Use the PR #42 checkout and its installed console npm dependencies. Browser path
must identify a local Chrome headless shell. Run:

```sh
export ARACHNE_BROWSER=/path/to/chrome-headless-shell
# optional: exact GUI proof directory containing comparison and recorded paths
export ARACHNE_GUI_PROOF_DIR=/path/to/gui-proof
node render.mjs /path/to/arachne/workbench/console /path/to/trajectory.json new-output-dir
```

`--samples` as a final argument only renders sample PNGs and proof (no movie).
Do not choose an existing output directory. There is no Blender invocation;
the existing native Arachne standalone viewport draws stage models and its own
WebCodecs encoder writes WebM. A transparent viewport is composited with SVG
UI using the existing console's Sharp dependency. Final hero retains source
materials; temporary mint/lilac working-display colors do not modify saved ARCD.

Files:
- `plan.mjs`: exact input validation and presentation timing (not geometry DSL).
- `stage.mjs`: native viewport, exact selected mesh names and visible anchors.
- `ui.mjs`: title, CLI/key cue distinction, sparse diagnostics, progress stars.
- `render.mjs`: fixed logical frames, native render reuse and proof with hashes.
- `proof.json` in output: real camera, active/source names and image SHA256.

### Independent duplicate follow-along card

After rendering, if the separate GUI duplicate proof is present:

```sh
node duplicate-card.mjs /path/to/arachne/workbench/console /path/to/trajectory.json output-dir /path/to/gui-proof
```

The card shows actual before/after snapshot crops and two independently executed
`Shift+D X 0.093 Enter` GUI transactions which produce the exact CLI target
geometry. UI Flow recorded only six click/view entries and omitted those
duplicate commits, despite no warnings. The card deliberately makes no claim of
automatic duplicate-history reconstitution. The movie itself labels the
original native batch `part add`, not copy.

V2 early-stage camera uses the actual source/target box and extra low-elevation
margin for the measured scale path. The two operation views share one camera;
no arbitrary scaling is applied to model geometry, only framing. The original
hero/final shots remain unchanged.
