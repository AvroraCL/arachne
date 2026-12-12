<div align="center">

<img src="workbench/console/public/arachne-icon.png" alt="Arachne" width="88" height="88">

# Arachne

*Geometry is the warp, images are the weft. We’re teaching the machine to weave.*

[![Source version 0.1.0](https://img.shields.io/badge/source-0.1.0-586575?style=flat-square&logo=github&logoColor=white)](package.json)
[![macOS on Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-333333?style=flat-square&logo=apple&logoColor=white)](#apple-silicon-macos)
[![Windows x64](https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square)](#windows-x64)
[![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](#run-from-source)
[![Rust 1.89+](https://img.shields.io/badge/Rust-1.89%2B-555555?style=flat-square&logo=rust&logoColor=white)](#run-from-source)
[![GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-3D638C?style=flat-square)](LICENSE)

[简体中文](README.md) · [Downloads](#desktop-downloads) · [User manual](https://avroracl.github.io/arachne/en/) · [What you can make](#what-you-can-make) · [Editable projects](#projects-you-can-take-apart) · [Batch previews](#batch-material-previews) · [Run from source](#run-from-source) · [Research & evaluation](#the-design-execution-environment)

</div>

**Arachne is a local-first design workbench for artists and AI agents.** 3D modeling, physically based rendering (PBR) texturing, 2D painting, and path-traced rendering all live inside a single editable project, powered by a native Rust engine and CLI.

It also serves as an experimental platform for **AI-native design execution**: can an agent address the exact part an artist sees in the viewport? Can the artist pick up a surface the agent just edited and keep painting? Open any project below to inspect both sides of that handoff.

![Arachne material workspace showing the deep-green R17 tide station enclosure in 4K PBR, with the Substance 3D Painter-style layer stack, dual thumbnails, anchor badges, procedural mask effect sub-rows, and inline blend/opacity controls on the right.](docs/images/r17-workbench.png)

*The R17 telemetry enclosure in Arachne’s 4K real-time material viewport. The bare aluminum along the lid edge, latch dent anchor, and silk-screened calibration markings all remain editable layers.* [Download the editable project](examples/tide-station-r17.zip?raw=true)

---

## What you can make

- **Modeling and scenes.** Start with primitives, SVG profiles, or an imported GLB. Extrude, bevel, cut loops, build arrays, and apply Booleans. Right-click an object to choose smooth, flat, or automatic smoothing.
- **UV editing.** Preview an automatic unwrap or repack before applying it to the current texture set. Arachne remaps textures, masks, and strokes to the model surface. The sidebar floats over the canvas so opening it preserves zoom and position.
- **Materials and painting.** Each texture set has its own layers and masks. Combine edge wear, noise, gradients, and anchors, or bind a layered 2D document to a material channel to inspect text and brushwork on the model.
- **Cameras and rendering.** Switch cameras, choose composition guides, and set output dimensions below the camera frame. With viewport denoising enabled, OIDN starts at the selected sample count while the camera is still and sampling continues. The viewport falls back to standard denoising if WebGPU is unavailable. Export PNG, scene-linear OpenEXR, GLB, and 4K PBR maps.
- **Rust CLI.** Inspect parts, edit materials, export batch previews, and save a project copy. History, undo, and redo also work offline. Specify an expected revision to guard against overwriting someone else’s edits.

<details>
<summary><strong>Quick shortcuts (viewport / materials / modeling / UV)</strong></summary>

| Context | Shortcut | Action |
| --- | --- | --- |
| 3D Navigation | `MMB` / `Shift + MMB` / `Scroll` | Orbit / Pan / Zoom |
| Environment Sweep | `Shift + Right-Drag` | Rotate HDRI environment lighting live in the viewport |
| Brush Control | `Ctrl + Right-Drag` (or `[` / `]`) | Drag horizontally for radius, vertically for hardness; `X` flips mask ink |
| Channel Inspection | `C` / `M` | Cycle Base Color, Roughness, Metallic, Normal, Height / Return to Material |
| Layer Stack | `Alt + Click` channel / eye / mask | Solo a PBR channel / Solo a layer / Inspect mask; `Delete` removes focused effect, mask, or layer |
| UV editor | `U` / `Ctrl + P` (`⌘ + P` on Mac) / `N` | Unwrap / Pack islands / Toggle sidebar |
| Modeling | `Tab` / `G` `R` `S` / `Shift + A` | Toggle Object & Edit Mode / Move, Rotate, Scale / Add mesh, lights & camera |

</details>

---

## Projects you can take apart

### M-01 Traverse · Quadruped field surveyor

[Download the editable project (.arcd)](examples/m01/M-01.arcd?raw=true) · [Render and build notes](examples/m01/)

![M-01 with white armor, orange guards, and cyan binocular sensors](examples/m01/M-01.png)

Choose **文件 → 打开工程文件** (File → Open Project File) and open `M-01.arcd`. The workbench creates an independent copy with **80 parts, 8 texture sets, and 6 camera views**.

1. **Repaint the shell.** In the Material workspace, choose `Porcelain` and edit the base coat (暖白 · 陶瓷面漆). Switch to `Signal` to change the orange guards independently.
2. **Inspect the markings.** Select the overhead camera (俯视 · 检修盖丝印) and toggle the serial number and stripe layers to check their placement on the hatch.
3. **Compare lighting.** Switch to the dusk view (黄昏 · 双目巡航) to inspect the sensors. Return to 逐野 · 三分之四正面 to restore the original lighting.

### R17 enclosure · Repaint the topcoat

Open the R17 sample above. In the material workspace, the layer named **01 · 深海绿粉末面漆** holds the deep green topcoat. You can change its swatch by hand—or let an agent inspect and repaint the exact layer through the native Rust CLI:

```sh
arachne material inspect --name "潮位站 R17 · 季检后的遥测接线盒" --layer "01 · 深海绿粉末面漆" --json
arachne material set --name "潮位站 R17 · 季检后的遥测接线盒" --layer "01 · 深海绿粉末面漆" --color "#824c32" --json
```

The `Housing` material slot contains 49 layer entries. The write resolves the named coat, reads back the saved color, and verifies the remaining paint stack is untouched. Passing `--if-revision` with the inspected revision guards against concurrent edits: if an artist saves a brushstroke first, the stale command is rejected rather than overwriting human work.

![R17 UV previews before and after the repaint. Of 262,144 pixels per preview, 258,993 changed in color and zero changed in roughness.](docs/images/r17-edit-en.webp)

*Measured edit · The topcoat changed from `#205453` to `#824c32`. Both revisions were exported at 512 × 512 from the same slot and channel. Any RGBA component change counts once (the denominator includes texels outside UV islands and is not a surface-area ratio).*

A request to “make the finish a little glossier” behaves differently: inspection shows a texture drives roughness on this layer, so writing a flat number is refused. Back in the workbench, an artist can jump straight to the agent-edited layer, judge the roughness under rotated light, or undo the repaint in one step. [CLI installation notes (Chinese)](workbench/console/release-support/使用说明.md#终端操作材质) · [Modeling and material commands](docs/cli-modeling.md)

### Mavic 4 Pro · Revise the lens seat after painting

Two edits to this exterior study, modeled by eye from public photographs, came from different places. First, in the workbench, the artist scaled the right gimbal cap to 78% of its original diameter and placed a white-and-amber calibration mark near its rim. Later, inspecting through the saved **Infinity · 镜组** camera, the main lens needed to sit deeper—so the modeling source was revised from `1.8` to `2.5` recess units and re-exported as GLB.

Choosing **文件 → 更新工程模型** (File → Update project model) replays the cap edit on the updated mesh while keeping the calibration mark on its original UVs. Undo returns the lens seat to the previous revision without losing the cap scale, calibration mark, cameras, lights, or shell roughness mask.

This workflow applies when object hierarchy, material slots, triangle indices, and base UVs remain aligned; if both source and workbench edit the same absolute vertices, the update flags the conflicting object. [Studio project ZIP](examples/mavic-4-pro-studio.zip?raw=true) · [Model source, earlier revision and steps to reproduce](examples/mavic-4-pro-studio/README.md)

![Matching views of the Mavic camera assembly before and after the lens recess edit, with the calibration mark on the side cap.](docs/images/mavic-4-pro-projection-update.webp)

### Tidewing 04 · From profile to paint

The shell and arms started as original SVG profiles. Toggle the three finish layers to see where a gloved hand polished the housing, salt dried around the hatch, and a tool scratched the inspection port. [Hatch detail](docs/images/tidewing-04-hatch.webp) · [SVG profiles](examples/tidewing-04.svg) · [Editable project ZIP](examples/tidewing-04.zip?raw=true)

---

## Desktop downloads

**Windows x64 0.1.0** · [Installer](https://github.com/AvroraCL/arachne/releases/download/v0.1.0/Arachne-0.1.0-windows-x64-setup.exe) · [Portable ZIP](https://github.com/AvroraCL/arachne/releases/download/v0.1.0/Arachne-0.1.0-windows-x64.zip). Both builds are unsigned. For the portable version, extract the entire ZIP and open `Arachne.exe`.

[Download Mac 0.1.0](https://github.com/AvroraCL/arachne/releases/download/v0.1.0/Arachne-0.1.0-macos-arm64.zip) (Apple Silicon, macOS 14 or later). This build is ad hoc signed and has not been notarized by Apple.

## Run from source

The current source version is **0.1.0**. The browser workbench connects to a local service. Desktop builds target Apple Silicon Macs and Windows x64. [Source ZIP](https://github.com/AvroraCL/arachne/archive/refs/heads/main.zip) · [Mac packaging guide (Chinese)](WORKBENCH.zh-CN.md#构建-mac-应用) · [Windows packaging guide (Chinese)](WORKBENCH.zh-CN.md#windows-x64-桌面版)

Run these commands from the repository root:

### Apple Silicon macOS

Requires macOS 14+, Node.js 24+, current stable Rust (with Cargo), and Xcode Command Line Tools.

```sh
npm --prefix workbench/console ci
cargo run --locked --quiet --manifest-path workbench/console/native-paint/build-tools/Cargo.toml -- native
npm start
```

### Windows x64

Install Node.js 24+, the stable Rust MSVC toolchain, and Visual Studio C++ Build Tools, then run in PowerShell:

```powershell
npm.cmd run setup:win
npm.cmd run start:win
```

Open the [local workbench](http://127.0.0.1:8766/), choose **文件 → 打开工程文件** (File → Open Project File), and select a sample `.arcd` or project ZIP.

Open a second terminal and install Chromium for final renders. For optional OIDN denoising in final renders, also run the second command and enable denoising under Render Properties → Render Sampling.

```sh
npm --prefix workbench/console exec -- playwright-core install --only-shell chromium
npm --prefix workbench/console run install:oidn
```

## Batch material previews

After opening M-01, list the projects and replace `ID` in the second command with the ID of your copy. Run both commands from the repository root. On Windows, use `.\workbench\console\arachne.exe` for the executable.

```sh
./workbench/console/arachne --data-dir workbench/console/data project list --json
./workbench/console/arachne --data-dir workbench/console/data material preview --project ID --all-slots --channel all --size 256 --output m01-preview
```

The new `m01-preview` directory contains **64 PNGs across 8 texture sets and 8 channels**, grouped by material. The `previews.json` manifest lists the revision, material names, and image paths. To compare just the shell and guards, replace `--all-slots` with `--slot Porcelain --slot Signal`. Choose a new directory for each run to preserve existing files.

**M-01 local benchmark** · On an Apple Silicon Mac, exporting all 64 previews at 256 × 256 offline took a median of **86 ms**. The benchmark opened a fresh copy of the bundled project for each run, discarded one warm-up, and timed five exports. Project opening and image verification were outside the timer. Every image matched across runs. Timings vary with hardware, geometry, and materials.

To reproduce the measurement, follow the [benchmark instructions](docs/cli-modeling.md#对比命令行耗时) and run `project_bench` with `--archive ../../../examples/m01/M-01.arcd --all-slots --runs 5`.

[CLI examples](docs/cli-modeling.md) · [Undo, redo, and save](docs/cli-modeling.md#撤销重做与保存) (Chinese)

---

## The design execution environment

> **Core problem:** Exported meshes and textures capture only the final appearance—leaving behind structure, author intent, and editable boundaries. Artists rebuild those links from memory; agents pay for that reconstruction in inference, tool errors, and fragile outputs.

Traditional digital content creation (DCC) software is built around human perception: select a cover edge in Blender, paint edge wear in Substance 3D Painter, set serial numbers in Photoshop. Looking only at exported files, it is hard to tell which edge catches a screwdriver, which label still has an editable text layer, or which UV layout matches an approved finish. Even an agent that clicks every control accurately can still return a plausible render backed by an uneditable project.

A **design execution harness** is the shared infrastructure that determines what an operator can observe, which edits they can express, when an edit is valid, and how to verify or undo the result. Human artists and agents share project objects and operation semantics through interfaces tailored to each:

- **Graphical user interface (GUI):** Select surfaces, paint masks, sweep environment lighting, and seamlessly pick up layers an agent just modified.
- **Native Rust CLI:** Address projects by ID, parts, material slots, layers, and channels with async execution, revision-conditional writes, undo/redo, assets/text, 3D rendering, and machine-readable JSON receipts.
- **External protocol baseline (e.g., MCP):** In the proposed comparison study below, a pinned Blender MCP setup serves as an external general-protocol baseline; shared-material derivation and stale-write checks still depend on host semantics. [MCP tools specification](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)

A **design primitive** is an operation with an explicit target, parameters, and outcome—such as rotating two parts about a mount’s local axis, or deriving a material from a shared slot for only the selected feet. Embedding coordinate frames, parent hierarchy, and material bindings in project data expands the set of candidates a model can express and check within a session. [Part revision commands](docs/cli-modeling.md) · [Geometry and material regression cases](workbench/console/native-paint/cli/tests/registered_parts.rs)

### Implementation and research status

| Status | Scope |
| --- | --- |
| **Implemented** | Modeling, UV unwrapping and packing, layered painting, parallel Rust baking, and BVH geometry processing. The Rust CLI supports inspection, revision checks, verified material edits, batch previews, history, and rendering. [Write checks](workbench/console/tests/material-cli-check.mjs) |
| **Experimental** | Part-relative transforms and material derivation on an archive copy, verified after reopening. [Archive implementation](workbench/console/native-paint/cli/archive_parts.rs) |
| **Under study** | Progressive disclosure of valid actions and parameters, routing between material and mask tools, Design Intent Representation (DIR), Structured Execution Traces (SET), and model–harness experiments. |
| **Long-term research** | Semantic merging across topology changes, cross-asset skill promotion, and artist-reviewed primitive extensions. |

Every material write resolves target and input revision, validates and commits atomically, and reads back saved state—rejecting stale revisions while keeping committed changes undoable in the workbench. Receipts confirm what was checked programmatically; visual review confirms whether the result meets the brief. External interchange stays on standard GLB, PNG, and OpenEXR formats while reusing proven open-source viewport, Boolean, codec, and path-tracing components. [Third-party components and licenses](THIRD_PARTY.md)

## Design intent and collaboration

### Design intent representation (DIR)

*Under study · Thesis: **Finished pixels do not uniquely determine author intent.***

The same pixels on a vehicle door can come from a hand-painted stripe, a decal, or a procedural graphic constrained to the door outline—yet widening the door demands three different behaviors. DIR proposes an inspectable, editable intermediate representation recording semantic identity (e.g., “number on the right service cover”), geometric anchors and local frames, material properties, dependencies, constraints, and the scope of manual overrides.

For “recolor the livery and keep the wear,” staying clear of the seam is a hard constraint and visual margin is a soft target with tolerance; the coat supplies color, the wear mask reveals metal, and artist-painted scratches persist as editable overrides. An **executable design dependency graph** connects declarations to incremental evaluation: recoloring invalidates only dependent composites, while moving a seam triggers placement re-solving and scratch-surface checks.

Full evaluation at the same revision checks incremental correctness. Aesthetic terms like “balanced” or “weathered” require units, reference frames, tolerances, and explicit human tie-breakers. Channel references and modeling history exist today; a general DIR solver remains a research goal. [Mokhov, Mitchell and Peyton Jones on build systems, 2018](https://simon.peytonjones.org/build-systems-a-la-carte/)

### Semantic three-way merge

*Long-term research · Thesis: **Design merging must check how concurrent edits meet in 3D space and semantics, not just file diffs.***

Let **Base** be the gimbal both authors opened, **Human Patch** the edge chipping an artist painted on the cap rim, and **Agent Patch** the cap scale and mark shift. Edits touching separate data sections can still collide visually (e.g., covering a screw), whereas color and roughness edits on the same UV island can often coexist cleanly. [Git merge](https://git-scm.com/docs/git-merge) · [OpenUSD on layers and the composition of opinions](https://openusd.org/release/glossary.html)

Our proposed merge maps both patches to objects, channels, and surface regions, then locates invalidated dependencies: local brushstrokes keep surface bindings and group transforms propagate to children. Where geometric and semantic anchors still align, local reprojection previews clearance, seam crossings, and occlusion; where retopology, UV repacking, or ambiguity occurs, candidates and conflict zones are handed to the author. The Mavic project above demonstrates replay under **known surface correspondence**, forming a concrete baseline.

## How production can inform the tools

### Structured execution trace (SET)

*Under study · Thesis: **Undo counts alone cannot distinguish error recovery from aesthetic iteration.***

A proposed trace record links actor, input/output revisions, operation type and parameters, elapsed time, model cost, and causal predecessors—explicitly separating declared intent, inferred intent, and unknown intent. After a verified recolor, an artist softening scratches might be fixing a mistake or responding to the new palette. Modeling history, CLI receipts, and revision checks already supply partial evidence; unified cross-interface tracing remains a research design. [W3C PROV-DM provenance model](https://www.w3.org/TR/prov-dm/)

Causal replay also requires fixed input assets, tool versions, and seeds/sampling settings so human cleanup time can be attributed cleanly across wrong targets, stale state, tool failures, and aesthetic revisions. Because commercial traces can reveal geometry or craft secrets, any proposed collection requires **local storage, per-project opt-in, and full deletion**: default analytics retain only target types, change summaries, and costs, while exporting geometry, textures, prompts, or client identifiers requires separate authorization.

### From skills to primitives

*Long-term research · Thesis: **Recurring manual workarounds across traces signal a missing design primitive.***

A single decal coordinate belongs to an asset; type height and clearance rules belong to a product family; promotion to a global skill requires generalization to held-out assets with new sizes, orientations, and UVs.

A **minimum description length (MDL)** criterion compares the description length of “skill definition + parameters + exceptions” against recording raw edits individually, while quality, human time saved, and maintenance cost govern promotion or retirement. [Grünwald’s MDL tutorial](https://homepages.cwi.nl/~pdg/ftp/mdlintro.pdf) · [Ellis et al., DreamCoder](https://arxiv.org/abs/2006.08381)

When traces repeatedly show authors reconstructing the same local frame by hand, a candidate primitive can be evaluated on isolated projects for pixel/geometric error, speed, and memory, then reviewed by artists for behavior and undo boundaries—closing the loop from production back into tooling.

## Measuring design productivity

### A model-by-harness experiment

*Under study · Hypothesis: **Model capability and native harness design interact non-trivially on total delivery cost.***

A pricier model per call may interpret “preserve the original mask” accurately enough to cut rework and lower total delivery cost, and a native harness may amplify that advantage by expanding feasible exploration within budget. Conversely, a stronger model may reconstruct context well enough over a general interface to narrow the harness gap. Agent–computer interfaces have been studied empirically in software engineering; 3D design requires independent measurement. [Yang et al., SWE-agent](https://arxiv.org/abs/2405.15793)

The proposed experiment crosses **model × execution environment**, running each model on calibrated equivalent tasks in native Arachne and a pinned Blender MCP baseline with fixed briefs, units, materials, permissions, budgets, and cameras. [Blender MCP comparator](https://github.com/ahujasid/mcp-for-blender)

![Paired experimental design. Each of two models uses Arachne and Blender MCP. Compare delivery costs within each model, then compare the two differences.](docs/images/model-harness-design-en.svg)

*Experimental design · Symbols denote mean delivery costs to be estimated. Compare environments within rows and models within columns; the difference of row contrasts estimates interaction on the cost scale, while main effects average across the other factor.*

Because whole-system comparisons also change host software and asset representation, mechanism attribution uses **single-factor ablations** on the same Arachne backend (splitting combined lookups, omitting receipt summaries, or toggling on-demand command disclosure) under identical revision guards and independent scoring, reporting capability coverage separately whenever one side cannot express a task.

### From project correctness to a shippable asset

The proposed **benchmark** spans recoloring, lens-seat revision, specification modeling, and open-ended design, with protected elements, deliverables, and rubrics fixed before execution:

| Dimension | Measurement |
| --- | --- |
| **Geometry & constraints** | Measure displacement, mounting-axis angular error, and surface deviation in common units/frames; score editable vs. protected regions and report hard-constraint violations vs. soft tolerances. |
| **Textures & views** | Fix filtering, color space, and texel density across continuous seams (excluding deliberate material boundaries); capture fixed-camera, fixed-light close-ups for placement and occlusion checks. |
| **Art direction** | Blind side-by-side reviews by professional designers with randomized left/right order, scoring concrete cues (readable lens depth, edge-aligned wear) while tracking ties and aesthetic preference separately. |
| **Production efficiency** | Separate input, output, and reasoning tokens (with cache accounting); count discovery, execution, verification, retries, and human interventions, keeping failures/timeouts and timing renders separately. |
| **Delivery cost** | Separate handoff-to-acceptance human cleanup time from total time-to-ship; price inference, compute, and labor transparently, keeping undelivered trials in the failure rate. |

Pair trials by asset, randomize run order, pin versions/budgets/lighting/seeds, size samples from pilot variance, and cluster confidence intervals by independent asset. Plot the **Pareto frontier** of cost, time, and quality across threshold-passing runs. Note: the R17 pixel comparison above verifies one local edit and does not estimate model main effects or commercial cost advantages. [Worked example of an acceptance review](docs/design-direction.en.md)

---

## Contributing

If a real production step costs you an afternoon, open an issue with a small shareable project or before/after screenshots explaining what you tried to change, what had to stay put, and where the workflow broke down. Fixes, sample projects, and documentation improvements are welcome. [Issues](https://github.com/AvroraCL/arachne/issues) · [Pull requests](https://github.com/AvroraCL/arachne/pulls)

Arachne’s own source is licensed under GPL-3.0-only; bundled libraries and fonts retain their respective licenses. [License](LICENSE) · [Third-party notices](THIRD_PARTY.md)
