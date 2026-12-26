# Why the CLI video is not yet a complete follow-along lesson

Reviewed Arachne native source at PR #42 head 801d3ce and the original MINT-84 evidence.

- In `native-paint/cli/scene.rs` the file-mode receipt explicitly includes
  `published:false`; part-add writes a batch of declarative parts and
  part-transform overwrites absolute fields. `native-paint/part_scene.rs`
  compiles those parts directly; that cannot by itself supply GUI actions.
- `public/area-editors.mjs` adds primitives via Shift+A / 网格 with the current
  cursor and selected mode. `public/model-viewport-sidebar.mjs` exposes N /
  项目 fields. GLB Y-up coordinates and workbench Z-up differ. GUI creation
  uses different defaults (including auto names and metric UV); absolute
  sizing, materials and procedural bevels require actual replay comparison.
- `public/paint-modeling.mjs` excludes duplicates from transform tracing and
  returns after confirming the duplicate; `public/model-object-actions.mjs`
  saves via the mesh bridge, without emitting a matching recorded gesture.
  `public/ui-controls.mjs` only records registered controls and undo/redo for
  keyboard events. `public/ui-session.mjs` can stop successfully without
  accounting for all accepted mutations. The actual arcade proof recorded
  six clicks/views but both Shift+D commits were missing (revision 0→2).
- Inspector fields depend on focus to bind the active editing target;
  native SET currently changes the value and emits events without establishing
  that binding. Merely attaching data-flow IDs is not a sufficient fix.
- The 644-frame promo allocates 35 frames to each stage (1.46s), so the
  41-part logo batch cannot possibly be followed. Only 27 frames show the actual
  recorded GUI transform matrices. Keep promo and follow-along time axes separate.

Next native UI Flow work should add explicit registered action identities/
successful-transaction events with seed fingerprint, target ID, revision change,
parameters and resulting object identity. Do not infer successful actions from
keydowns or final mesh alone. Replay on a fresh identical ARCD; independently
check topology/material/UV/history in addition to world-space vertices. Rejected
or cancelled writes must not enter a replay script, and unobserved committed
writes must warn instead of silently passing. Keep the existing v1 contract
backward compatible; coordinate new mutation types with the upstream maintainer.
