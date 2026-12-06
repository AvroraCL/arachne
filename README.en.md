<div align="center">

<img src="workbench/console/public/arachne-icon.png" alt="Arachne" width="88" height="88">

# Arachne

*Geometry is the warp, images are the weft. We’re teaching the machine to weave.*

[![Source version 0.0.6](https://img.shields.io/badge/source-0.0.6-586575?style=flat-square&logo=github&logoColor=white)](package.json)
[![macOS on Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-333333?style=flat-square&logo=apple&logoColor=white)](#apple-silicon-macos)
[![Windows x64](https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square)](#windows-x64)
[![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](#run-from-source)
[![Rust 1.89+](https://img.shields.io/badge/Rust-1.89%2B-555555?style=flat-square&logo=rust&logoColor=white)](#run-from-source)
[![GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-3D638C?style=flat-square)](LICENSE)

[简体中文](README.md) · [Run from source](#run-from-source) · [Workbench manual in Chinese](WORKBENCH.zh-CN.md)

</div>

**Arachne is a local design workbench for artists and AI agents, and an experimental platform for research on AI-native design production.** It brings 3D modeling, physically based rendering (PBR) materials, 2D painting and texture processing into one editable project. When an artist and a model can address the same part, place limits on an edit and inspect the saved result, which revisions can the artist delegate and still trust the work that comes back?

[Execution environment](#the-design-execution-environment) · [Editable projects](#projects-you-can-take-apart) · [Design intent and collaboration](#design-intent-and-collaboration) · [Evaluation](#measuring-design-productivity) · [Run from source](#run-from-source)

![The R17 tide station in Arachne’s material workspace, with the painted enclosure in the viewport and layers for salt deposits and service wear at right.](docs/images/r17-workbench.png)

*The R17 telemetry enclosure, open in the workbench. You can still edit the bare aluminum on the lid edge, the chips around the latch and the calibration label.* [Download the editable project](examples/tide-station-r17.zip?raw=true)

## What you can make

- **Shape a part.** Start with a primitive or an SVG profile, or bring in a GLB. Inset a face and extrude it inward to recess a cover. Use an array to space the vents, then revisit the operation stack when the vent count changes.
- **Build a finish.** Give the housing and latch their own material stacks. Lay a rough topcoat over metal, let the metal show through on raised edges, then brush away some wear where it looks too regular. Fill layers support UV and triplanar projection.
- **Draw the graphics.** Make a texture document at the size you need. Keep the serial number as text and the stripe and logo on separate layers. Refine an edge with a soft mask, bind the image to a material channel and inspect the seam on the model. The lettering is still there to edit.
- **Deliver the work.** Bookmark a wide shot and a detail view, inspect individual channels and render to PNG or scene-linear OpenEXR. Hand off a GLB and 4K PBR maps, or send a project ZIP that another artist can reopen with its layers intact.

## The design execution environment

Digital content creation (DCC) tools organize work around human perception and interaction. An artist selects an edge in Blender, paints wear along it in Substance 3D Painter and sets the serial number in Photoshop. A mesh and a set of textures can convey the shape and color faithfully. What often gets left behind is which edge catches the screwdriver, which number still has an editable type layer, and which UV layout belongs to the approved finish. Artists reconstruct those links from memory. An agent pays for that reconstruction in inference, tool calls and sometimes a plausible render of the wrong revision.

A **design execution harness** is the set of facilities that determines what an operator can observe, which edits they can express, when those edits are valid, and how to verify or undo the result. The two operators share project objects and the meaning of operations. Each can use an interface suited to the task.

| Interface or layer | Its role in a revision |
| --- | --- |
| Graphical user interface (GUI) | An artist selects a surface, paints a mask, judges a highlight or takes over a material layer an agent just edited. |
| Command-line interface (CLI) | The Rust CLI addresses parts, material slots, layers and channels. It accepts IDs for ambiguous names and can return machine-readable receipts. |
| Model Context Protocol (MCP) | A protocol through which an external client discovers and invokes tools. An MCP server can expose high-level design operations. Shared-material semantics and stale-revision handling depend on the application behind those tools. Blender MCP provides the comparison interface in the proposed study. [MCP tools specification](https://modelcontextprotocol.io/specification/2025-06-18/server/tools) |
| Execution harness | Mesh operations, material bindings, revision checks, persistence and history give the interfaces something to act on. Determinism applies first to a bounded state change, such as changing one named layer’s color at a given revision. A path-traced image also depends on sampling and render settings. |

A **design primitive** is an operation with an explicit target, parameters and outcome. Rotate two parts about a mount’s local axis. Derive a material from a shared slot and apply it to just the selected feet. Composing these operations gives the model a larger set of designs it can express and check within a working session. Rotating the lens and its rim together, for instance, makes it practical to try two angles without reconstructing their relative pose after each trial. The project supplies the coordinate frames, parent relationships and material bindings. [Part revision commands](docs/cli-modeling.md) · [Geometry and material regression cases](workbench/console/native-paint/cli/tests/registered_parts.rs)

| Status | Scope in this repository |
| --- | --- |
| **Implemented** | Visual workspaces, Rust CLI, object and channel inspection, revision-conditional material edits, readback and undo. Supported fields in one material edit are validated and committed together. Separate commands have separate commit boundaries. [Material write checks](workbench/console/tests/material-cli-check.mjs) |
| **Experimental implementation** | Reference-frame transforms and material derivation on a copy of a project archive, with checks after reopening. The documented operations and checks bound the baseline that researchers can reproduce. [Archive implementation](workbench/console/native-paint/cli/archive_parts.rs) |
| **Under study** | Progressive capability disclosure, dynamic tool routing, intent constraints and model–environment interaction. Inspection already reports which channels are writable. A research variant would expose valid actions for the target first, expand parameters on demand or route an edit to a mask operation when appropriate. |
| **Long-term research** | Semantic merging across topology changes, unified human and agent traces, promotion of skills across assets, and artist-reviewed extensions to the design primitives. |

A material write resolves the target and input revision, validates and commits the change, then reads back the saved state. A stale revision can be rejected before writing. A committed material edit can be undone in the workbench. The receipt establishes what was checked. Reviewing the work establishes whether the change meets the brief.

Native operations give the harness access to project semantics. External exchange still uses formats including GLB, PNG and OpenEXR. The viewport, solid Boolean operations, image codecs and path tracer build on existing open-source work. A practical reason to maintain a new primitive is that it solves a recurring production problem those components otherwise leave to the artist. [Third-party components and licenses](THIRD_PARTY.md)

### Try a repaint

Open the R17 sample above. In the material workspace, the layer named **01 · 深海绿粉末面漆** holds the deep green topcoat. You can change its swatch by hand. With the CLI installed, an agent can inspect the same layer and change just its color. The commands use the names stored in the sample.

```sh
arachne material inspect --name "潮位站 R17 · 季检后的遥测接线盒" --layer "01 · 深海绿粉末面漆" --json
arachne material set --name "潮位站 R17 · 季检后的遥测接线盒" --layer "01 · 深海绿粉末面漆" --color "#824c32" --json
```

The housing material slot, `Housing`, contains 49 layer entries. The command finds the named coat, reads the new color back from the saved project and checks the rest of the paint data. If another artist is working on the file, pass the revision you just inspected with `--if-revision`. If they saved a brushstroke in the meantime, the write reports a conflict and leaves their edit in place.

![Three UV previews from R17, showing the original base color, the revised base color and the roughness channel, from left to right.](docs/images/r17-repaint-channels.webp)

*Left and center show the base color before and after the change from deep green (`#205453`) to brown (`#824c32`). At right is the roughness map. We exported a 512 × 512 roughness preview from the same slot on each revision. Every pixel matched.*

A request to “make the finish a little glossier” calls for a different edit. Inspection shows that a texture drives roughness on this layer, so writing a single roughness value is refused. Back in the workbench, an artist can judge whether the whole powder coat should be smoother or just the places a hand rubs against. With the same project open, they can jump to the layer the agent edited, check the finish under the light or undo the repaint. [CLI installation notes (Chinese)](workbench/console/release-support/使用说明.md#终端操作材质) · [Modeling and material commands](docs/cli-modeling.md)

## Projects you can take apart

### Mavic 4 Pro, revising the lens seat after painting

Two edits to this exterior study, modeled by eye from public photographs, came from different places. In the workbench the artist reduced the right gimbal cap to 78% of its original diameter and placed a white and amber calibration mark near its rim. Looking through the saved **Infinity · 镜组** camera, the main lens could sit a little deeper. That meant going back to the modeling source, changing the recess from 1.8 to 2.5 source units and generating a fresh GLB.

Choose **文件 → 更新工程模型** (File → Update project model) in the existing project. Arachne replays the cap edit on the new mesh and keeps the mark on its original patch of UVs. Return to the same shot. Look at how much inner wall shows ahead of the lens, then at the gap between the mark and the cap rim. Undo the model update and the lens seat goes back one revision. The smaller cap and its mark survive. The wide shot, lighting and shell roughness mask stay with the project too.

This works when the object hierarchy, meshes, material slots, triangle indices and original UVs still correspond. Retopology or a new UV layout leaves a separate problem of finding the mark’s new surface. If the source and an absolute vertex edit in the workbench both move the same vertices, the update identifies the object in conflict. [Studio project ZIP](examples/mavic-4-pro-studio.zip?raw=true) · [Model source, earlier revision and steps to reproduce](examples/mavic-4-pro-studio/README.md)

![Matching views of the Mavic camera assembly before and after the lens recess edit, with the calibration mark on the side cap.](docs/images/mavic-4-pro-projection-update.webp)

**Tidewing 04 coastal inspection drone.** The shell and arms started as original SVG profiles. Toggle the three finish layers to see where a gloved hand polished the housing, salt dried around the hatch and a tool scratched the inspection port. [Hatch detail](docs/images/tidewing-04-hatch.webp) · [SVG profiles](examples/tidewing-04.svg) · [Editable project ZIP](examples/tidewing-04.zip?raw=true)

## Design intent and collaboration

### Design intent representation (DIR) · Under study

The same pixels on a vehicle door could come from a hand-painted stripe, a decal or a procedural graphic constrained to the door outline. Widen the door and those three designs may need to behave differently. **The finished pixels do not uniquely determine the author’s intent.** DIR is a proposed intermediate representation that an author can declare, inspect and revise. It would record semantic identity (for instance, “the number on the right service cover”), geometric anchors and coordinate frames, material properties, dependencies, constraints and the scope of manual overrides. A name or triangle index captures only part of that identity.

Consider “recolor the livery and keep the wear.” Keeping the number clear of the panel seam can be a hard constraint. Its apparent margin can be a soft target with a tolerance. The coat supplies the color, a wear mask exposes metal, and a scratch the artist painted can survive as an editable override. An **executable design dependency graph** would connect these declarations to computations. A color edit would invalidate the composites and previews that depend on that value. Moving the seam would trigger a placement solve and a check of the surface that carries the scratch.

Propagating those changes and reusing valid results is the proposed form of incremental compilation. A full evaluation at the same revision provides a correctness check. Terms such as “balanced” or “weathered” admit many solutions. Reproducible execution needs units, frames, tolerances and a place for the author to resolve ambiguity. Channel references and modeling history exist today. A general DIR evaluator is a research goal. [Mokhov, Mitchell and Peyton Jones on build systems, 2018](https://simon.peytonjones.org/build-systems-a-la-carte/)

### Semantic three-way merge · Long-term research

Let **Base** be the gimbal both authors opened, **Human Patch** the chipped paint an artist added to the cap rim, and **Agent Patch** the operations that shrink the cap and move its mark. Conventional three-way merge uses a common ancestor to identify both sets of edits. A design project poses another question. Changes in separate files may place a mark over a screw. Conversely, a color edit and a roughness edit that touch the same UV patch may coexist. [Git merge](https://git-scm.com/docs/git-merge) · [OpenUSD on layers and the composition of opinions](https://openusd.org/release/glossary.html)

Our proposed merge would resolve both patches to objects, channels and surface regions, then identify invalidated dependencies. A local brushstroke needs its binding to the surface. A group-scale operation also affects its children through inherited transforms. When a geometric anchor and its semantic role, such as “cap rim,” still agree, the artist could preview a local reprojection and inspect clearance, seam crossings and occlusion. Retopology, repacked UVs or several equally plausible target surfaces call for showing the original override, candidate placements and affected region for human confirmation. The Mavic project above demonstrates replay with **known surface correspondence**, a concrete baseline for the broader merge problem.

## How production can inform the tools

**Structured execution trace (SET) · Under study.** A proposed trace record links the actor, input revision, operation type, target and parameters, result and output revision, elapsed time, available model costs and causal predecessors. Author-declared intent, inferred intent and unknown intent need distinct entries. Readback can tell us that a recolor succeeded. When an artist then softens a scratch, they may be correcting an error or making a fresh decision about the new palette. An undo count cannot distinguish the two. Modeling history, CLI receipts and revision checks already supply some evidence. A unified trace across interfaces remains a research design. [W3C PROV-DM on entities, activities and provenance](https://www.w3.org/TR/prov-dm/)

Replay would also need the input assets, tool versions and relevant seeds or sampling settings. With those fixed, a causal record could distinguish a wrong target from stale state, a tool failure or an aesthetic revision, and attribute human cleanup time accordingly. A commercial project’s trace can disclose geometry or a production method even without the final render. Local storage, per-project consent and deletion are requirements for any proposed collection. Basic analysis can use target types, changes and costs. Exporting geometry, textures, prompts or identifying client information would require separate authorization. These are research constraints on a future trace facility.

**From skills to primitives · Long-term research.** One decal placement belongs to an asset. Type height and clearance rules for a product family can belong to a project. Promotion to a global skill requires evidence that a procedure transfers. For instance, parameterize a repeated 12-pixel shift as placement in the rim’s local frame, then try it on held-out assets with different sizes, orientations and UV layouts.

A **minimum description length (MDL)** criterion suggests comparing the length of the skill definition, calls and exceptions with that of recording the edits individually. A shorter description earns a trial. Quality, human time saved and maintenance cost determine promotion. Skills that accumulate exceptions or cause rework should be demoted or retired. [Grünwald’s MDL tutorial](https://homepages.cwi.nl/~pdg/ftp/mdlintro.pdf) · [Ellis et al., DreamCoder, on learning reusable program abstractions](https://arxiv.org/abs/2006.08381)

If traces repeatedly show artists reconstructing the same local frame, the missing piece might be a design primitive. A candidate operation could be exercised on isolated projects, compared with the old workflow for pixel and geometric error, time and memory, then reviewed by artists for its behavior and undo boundary. This is the intended sense in which making work can improve the tools used to make it.

## Measuring design productivity

### A model-by-harness experiment · Under study

**Research hypotheses.** A model that costs more per inference might interpret “preserve the original mask” more accurately, waste fewer actions and require less specialist cleanup, yielding a lower total delivery cost. A native harness might amplify that capability by making more candidate designs feasible within budget. The reverse interaction is also plausible. A stronger model might reconstruct context from a general interface so well that the relative advantage of a specialized harness shrinks. Agent–computer interfaces have been studied empirically in software engineering. Their effects on design work require independent measurement. [Yang et al., SWE-agent](https://arxiv.org/abs/2405.15793)

In the proposed **two-factor experiment**, each model performs each task both in the Arachne native environment and through a pinned Blender MCP implementation. Match the brief, permissions, budget, editable starting assets and camera views. Calibrate material equivalence and units first. The model main effect averages model differences over environments. The harness main effect averages environment differences over models. The interaction asks whether the change in outcome from switching environments depends on the model. For delivery cost, take the paired difference between environments for each model, then compare those differences across models. A single model or a single environment cannot identify that interaction. [Blender MCP comparator](https://github.com/ahujasid/mcp-for-blender)

A whole-system comparison also changes the host application and asset representation. To attribute an effect to one mechanism, run **ablations** on the same Arachne backend. Split a combined lookup, omit the extra verification summary from a receipt, or compare a full command list with on-demand disclosure, one change at a time. Preserve the operations, revision protections and independent scorer. Record tool use, failures and the delivered artifact. Where a task cannot be expressed on one side, report capability coverage and the failure. A protocol name alone cannot explain an outcome.

### From project correctness to a shippable asset

The proposed **benchmark** spans recoloring, revising a lens assembly, modeling to a specification and open-ended design. Set the protected elements, deliverables and scoring rules for each task before running it.

| Dimension | Measurement |
| --- | --- |
| Geometry and constraints | Measure lens-center displacement and mounting-axis angular error in common units and frames. For tasks with a target surface or specified correspondences, measure deformation against that intent. Score protected and editable regions separately. Record each hard constraint and each soft target’s deviation and tolerance. |
| Textures and multiple views | Sample across both sides of a physical edge intended to be continuous, holding filtering, color space and texel density fixed. Exclude deliberate material boundaries from UV seam error. Lock cameras and lighting to check placement, occlusion and consistency across views, and retain the close-ups. |
| Art direction | Show anonymized multiview results with randomized left/right order. Ask professional designers for paired preferences and individual judgments such as whether the lens seat reads as recessed or the wear follows the lip. Record ties and disagreement. Report aesthetic preference separately from dimensional accuracy. |
| Production efficiency | Separate input, output and available reasoning tokens. Document provider accounting for caches and reasoning, and leave unavailable counts missing. Include discovery, execution and verification in call counts and timings. Record failures, retries and interventions. Time rendering separately and retain every attempt, including timeouts. |
| Delivery cost | Measure human correction time from first handoff to acceptance, and total elapsed **time-to-ship** from brief to accepted asset. Estimate end-to-end cost from inference charges, execution resources and human labor at declared rates, without double counting. An inexpensive unusable result counts toward the failure rate. |

Pair trials by asset, randomize order, pin model and tool versions, inference budget and lighting, and log controllable seeds, cold or warm starts and residual randomness. Use pilot variability and a minimum practically meaningful paired difference to choose sample size. Report denominators, failure categories, effect sizes and confidence intervals clustered by independent asset. Extra views of the same asset do not increase the independent sample size. Among outcomes meeting the delivery threshold, inspect the **Pareto frontier** for cost, time and quality to identify options that improve at least one dimension without worsening another. This is an experimental design. The R17 pixel comparison establishes a property of one edit. It cannot estimate a model main effect or a commercial cost advantage. [Worked example of an acceptance review](docs/design-direction.en.md)

## Run from source

The current source version is **0.0.6**, in early development. Desktop builds target Apple Silicon Macs and Windows x64. The browser workbench runs against a local service. There are currently no public installers on GitHub Releases. You can download the source or build a desktop package. [Source ZIP](https://github.com/AvroraCL/arachne/archive/refs/heads/main.zip) · [Mac packaging guide (Chinese)](WORKBENCH.zh-CN.md#构建-mac-应用) · [Windows packaging guide (Chinese)](WORKBENCH.zh-CN.md#windows-x64-桌面版)

Run these commands from the repository root.

### Apple Silicon macOS

Use macOS 14 or later, Node.js 24, current stable Rust with Cargo, and the Xcode Command Line Tools.

```sh
npm --prefix workbench/console ci
cargo run --locked --quiet --manifest-path workbench/console/native-paint/build-tools/Cargo.toml -- native
npm start
```

### Windows x64

Install Node.js 24, the stable Rust MSVC toolchain and the Visual Studio C++ Build Tools, then open PowerShell.

```powershell
npm.cmd run setup:win
npm.cmd run start:win
```

Open the [local workbench](http://127.0.0.1:8766/). Choose **文件 → 打开涂装 ZIP** (File → Open paint ZIP) and select a downloaded sample without unpacking it. To try the CLI example from a source checkout, invoke `workbench/console/arachne` (on Windows, `.\workbench\console\arachne.exe`) from the repository root and add `--data-dir workbench/console/data` to both commands. For final renders from source, install the render browser with `npm --prefix workbench/console exec -- playwright-core install --only-shell chromium`.

## Contributing

If a step in a real job costs you an afternoon, we’d like to see it. A small project you can share, or a pair of before-and-after images, helps explain what you tried to change, what needed to stay put and where the workflow broke down. Fixes, sample projects and documentation improvements are welcome. [Issues](https://github.com/AvroraCL/arachne/issues) · [Pull requests](https://github.com/AvroraCL/arachne/pulls)

Arachne’s own source is licensed under GPL-3.0-only. The bundled libraries and fonts retain their respective licenses. [License](LICENSE) · [Third-party notices](THIRD_PARTY.md)
