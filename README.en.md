<div align="center">

<img src="docs/images/arachne-banner.jpg" alt="Made in Arachne. Threads and fragments of code connect a marble bust, a ceramic vase and a golden horse." width="100%">

<img src="workbench/console/public/arachne-icon.png" alt="Arachne app icon" width="160" height="160">

# Arachne

[![Release 0.2.5](https://img.shields.io/badge/release-0.2.5-586575?style=flat-square&logo=github&logoColor=white)](https://github.com/AvroraCL/arachne/releases/tag/v0.2.5)
[![Windows x64](https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square)](#installation-and-updates)
[![macOS on Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-333333?style=flat-square&logo=apple&logoColor=white)](#installation-and-updates)
[![GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-3D638C?style=flat-square)](LICENSE)

**Free, open-source 3D software for your desktop.** Paint directly on models, change surface finishes and turn your work into posters or turntable animations.

Work by hand or connect an AI assistant and ask it to edit just one layer.

**Community plugins in development**　[Overview](docs/plugins-overview.zh-CN.md)　[Author guide](docs/community-plugins.zh-CN.md)　The native CLI works independently. Blender, MCP and Camo are optional. The 0.2.5 downloads below predate the new plugin system.

**Download 0.2.5**　[Windows installer](https://github.com/AvroraCL/arachne/releases/download/v0.2.5/Arachne-0.2.5-windows-x64-setup.exe)　[Windows portable](https://github.com/AvroraCL/arachne/releases/download/v0.2.5/Arachne-0.2.5-windows-x64.zip)　[Mac](https://github.com/AvroraCL/arachne/releases/download/v0.2.5/Arachne-0.2.5-macos-arm64.zip)

**Quick links**　[Samples](#pick-a-model-from-the-posters) · [Quick start](#try-hiding-the-print-on-the-vase) · [Installation](#installation-and-updates) · [Experiment brief](#experiment-brief-arachne-cli-vs-blender-mcp) · [Derivative](#derivative-project) · [Technical notes](#technical-notes) · [Contributors](CONTRIBUTING.md) · [简体中文](README.md)

</div>

> [!TIP]
> **New to Arachne? Start with the [online manual](https://avroracl.github.io/arachne/en/).** It walks you through installation, your first project, painting and exporting. You can skip the technical section below. [中文说明书](https://avroracl.github.io/arachne/)

## Pick a model from the posters

These details come from three finished posters. Use the links below each image to download a **3D practice project** (about 12 MB each).

| ![Marble bust with blue wireframe strips](docs/images/poster-bust.jpg) | ![Gilt ceramic vase with a blue engraving](docs/images/poster-vase.jpg) | ![Golden horse against deep blue](docs/images/poster-horse.jpg) |
| :---: | :---: | :---: |
| [**Marble bust**](examples/poster/bust.arcd?raw=true) | [**Ceramic vase**](examples/poster/vase.arcd?raw=true) | [**Golden horse**](examples/poster/horse.arcd?raw=true) |
| Shift + right-drag to move the light | Toggle the print, bands and trim | Hide 鎏金 to reveal white porcelain |

To edit the banner at the top, open a **layered poster project** in Drawing (绘制). You can change the layout, threads and glitch effects. The models appear as rendered images in these files.

[Wide banner (3:1, 35 MB)](examples/poster/Arachne-README.arcd?raw=true)　[Social preview (2:1, 38 MB)](examples/poster/Arachne-Social.arcd?raw=true)　[Layers and credits](examples/poster/)

## Try hiding the print on the vase

1. Download the ceramic vase above. Start Arachne, choose Open Project File (打开工程文件) and select `vase.arcd`.
2. Switch to Material (材质). Click the eye next to **阿拉克涅 铜版画** on the right. The print disappears, leaving the blue bands and gold trim intact. Click again to restore it.
3. Drag with the middle mouse button to see the other side of the vase. Scroll to zoom in on the print.

![Arachne 0.2.0 showing the ceramic vase beside separate layers for the gold trim, blue bands and print](docs/images/vase-workbench.jpg)

Press `Ctrl + S` (`⌘ + S` on Mac) to save your local copy. Opening a project creates a separate copy and leaves the downloaded file intact.

## What to try next

- **Model an object.** Start with a cube or import an existing GLB or OBJ file. [Modeling basics](https://avroracl.github.io/arachne/en/model.html)
- **Paint a custom finish.** Add graphics, scratches and wear to individual parts, then export texture maps. [Material painting](https://avroracl.github.io/arachne/en/materials.html)
- **Show every angle.** In Animation (动画), choose 创建 360° 转台, press Space to preview the turntable and export a video. [Animation and export](https://avroracl.github.io/arachne/en/workspace.html#s6)
- **Work with AI.** Connect an assistant that can run commands. Ask it to change a specific layer, then review, refine or undo the edit in the workbench. [Set up an assistant](https://avroracl.github.io/arachne/en/cli.html)　In development builds, enable the [built-in agent](docs/agent.en.md) under Settings → Extensions, then open Window → 智能体 (bring your own OpenAI-compatible endpoint).

## Installation and updates

- **Windows x64** — Run the installer or extract the entire portable ZIP and launch `Arachne.exe`. Both builds are unsigned.
- **Mac** — Requires Apple Silicon and macOS 14 or later. Extract the ZIP and drag 阿拉克涅 to Applications. The app is ad hoc signed and has not been notarized by Apple.

From 0.1.0, install 0.2.5 manually. From 0.2.0, use Settings → Update Center to update or roll back. App rollbacks preserve project edits. [Export a backup](https://avroracl.github.io/arachne/en/install.html#s4) before switching versions.

[Release notes](https://github.com/AvroraCL/arachne/releases/tag/v0.2.5)　[Features and shortcuts](docs/features.en.md)　[Report an issue](https://github.com/AvroraCL/arachne/issues)

## Experiment Brief: Arachne CLI vs Blender MCP

![S-09 quality-per-token efficiency chart comparing Arachne CLI and Blender MCP across score per 10K ex-cache tokens, score per 10K output tokens, ex-cache tokens per point, and cost index B per point](docs/images/s09-efficiency-en.svg)

> **Conversion formulas** (computed directly from the raw metrics below and the 3-judge blind mean score):
> - `Score / 10K Ex-Cache` = Blind mean ÷ (`Ex-cache tokens` ÷ 10,000), where `Ex-cache tokens` = Uncached input + Output
> - `Score / 10K Output` = Blind mean ÷ (`Output tokens` ÷ 10,000)
> - `Cost Index B / Point` = Cost Index B ÷ Blind mean, where `Cost Index B` = Uncached input × 1 + Cache read × 0.1 + Output × 8 (relative estimate, not a real API bill)

![S-09 raw evaluation metrics chart comparing Arachne CLI and Blender MCP across blind score, output tokens, ex-cache tokens, cost index B, and wall time](docs/images/s09-cli-vs-blender-en.svg)

| ![S-09 acoustic signal generator rendered through Arachne CLI](docs/images/s09-arachne-cli.png) | ![S-09 acoustic signal generator rendered through Blender MCP](docs/images/s09-blender-mcp.png) |
| :---: | :---: |
| **Arachne CLI** (3-judge blind mean **93.5 / 100** · 55 editable layers) | **Blender MCP** (3-judge blind mean **64.3 / 100** · static baked maps) |

Using the same model (`gemini-4-neon-high`), same machine (Apple M6), and an identical product brief, a fresh blank-context agent built the **S-09** desktop acoustic signal generator from scratch—modeling, UV lettering, seamless cyclorama backdrop, three-point studio lighting, and a `1200 × 900` 64-sample denoised path-traced render. Under strict black-box rules (`0` source reads, `0` CLI errors), Arachne CLI scored **93.5 / 100** across three independent blind judges (**+29.2 pts** over Blender MCP) with substantially higher **quality-per-token efficiency**: **4.64 points per 10K ex-cache tokens** vs `3.43` (**+35.4%**), and **15.06 points per 10K output tokens** vs `7.73` (**+94.8%**), while using **25.4% fewer output tokens** (`62,071` vs `83,216`) and posting a slightly lower cost index B (`1 : 0.1 : 8`, `-1.7%`). Actual CLI execution took **47 s** (`7 s` for the final render and archive save); total wall time (**584 s**) and ex-cache tokens (**201,384**) were slightly higher than Blender MCP (`535 s` / `187,597`) because the agent chose three self-directed preview-and-polish passes. The delivered `.arcd` preserves 55 editable layers and passed an independent black-box in-place revision and single-step undo check.

These figures reflect a single cold-start run. Read the full experimental record, 6-axis blind scores, phase breakdown, and revision test in the manual: [Online Manual · S-09 Evaluation](https://avroracl.github.io/arachne/en/s09.html)　[Repository Doc](manual/en/s09.md)

## Derivative Project

[![Chromove — paint liveries directly on 3D models](https://raw.githubusercontent.com/HAREKAZE-467/Chromove/main/docs/images/Chromove-J35.png)](https://github.com/HAREKAZE-467/Chromove)

**[HAREKAZE-467](https://github.com/HAREKAZE-467) / [Chromove](https://github.com/HAREKAZE-467/Chromove)** — A community derivative built on Arachne focused on livery and texture design for existing 3D models (starting from *War Thunder* skins and suited for vehicles and props). It streamlines 3D/2D dual-view decal editing, surface masking, DDS/BLK export verification, and floating AI-assisted revisions with blind A/B selection.

---

## Technical notes

> [!NOTE]
> **The rest of this page is for developers and researchers.** If you’re here to create something, you can stop here and follow the [online manual](https://avroracl.github.io/arachne/en/).

[Contributing](#contributing)　[Design environment](#the-design-execution-environment)　[CLI walkthrough](#recolor-the-vase-print-with-the-rust-cli)　[Research](#design-intent-and-collaboration)　[Run from source](#run-from-source)　[Build and install extensions (development)](docs/extensions.en.md)

### Contributing

Contributions from developers, 3D artists, and community derivatives are welcome:

- **Code & documentation PRs.** Fork the repository, build and run the relevant tests locally following [Run from source](#run-from-source), and open a pull request describing the motivation and verification steps (prefer Rust for core native paths). Merged PRs automatically credit your GitHub account in repository Contributors.
- **Plugins & community derivatives.** Build extensions ([author guide](docs/community-plugins.zh-CN.md)) or vertical derivatives under GPL-3.0 and share improvements back upstream.
- **Non-code feedback.** Share workflow bottlenecks, repro projects, or UI/UX feedback via [GitHub Issues](https://github.com/AvroraCL/arachne/issues).

See [CONTRIBUTING.md](CONTRIBUTING.md) for participation guidelines and community contributor acknowledgments.

### The design execution environment

A render shows what the vase looks like. It leaves an assistant guessing which layer holds the engraving, which adds the gold trim and which mask the artist just edited. Arachne keeps these objects editable in the project so the artist and the assistant can work on the same data.

| Interface | What it does | How to check the result |
| --- | --- | --- |
| Workbench | Select surfaces, paint masks and adjust materials and lights | Check multiple views, refine an edit or undo it |
| Rust CLI | Address a project, material slot, layer and channel at a specific revision | Inspect JSON receipts, read saved values and export channel previews in batches |
| UI scripts | Target controls by ID and replay strokes and drags | Assert project state, capture screenshots or record a walkthrough |

A **design primitive** defines the target, inputs and outcome of an operation. For example, changing the material on just one part requires checking which parts share a material slot and deriving a separate material for the target. The tool handles the shared data so an assistant can specify the scope of the edit in one operation. [Part editing tests](workbench/console/native-paint/cli/tests/registered_parts.rs)　[UI automation and replay](https://avroracl.github.io/arachne/en/teaching.html)

### Recolor the vase print with the Rust CLI

Change the engraving from dark blue to ochre while preserving the blue bands, gold trim and glaze. [Install the CLI](https://avroracl.github.io/arachne/en/cli.html#s1) and open a fresh copy of [vase.arcd](examples/poster/vase.arcd?raw=true). Replace `PROJECT_ID` with the ID from File → Project Details (文件 → 工程详情). Keep the Chinese layer name as written.

**1. Inspect the layer and export a baseline.** Check that the slot is 瓷胎 and the layer reports `editability.color.editable` as `true`. Note the value of `revision`.

```sh
arachne material inspect --project PROJECT_ID --layer "阿拉克涅 铜版画" --json
arachne material preview --project PROJECT_ID --all-slots --channel all --size 256 --output vase-before
```

**2. Change only the color and export again.** Replace `REVISION` with the revision you just read. If someone saves another edit in the meantime, the command returns `conflict`. Inspect the layer again and review the change before retrying.

```sh
arachne material set --project PROJECT_ID --layer "阿拉克涅 铜版画" --color "#824c32" --if-revision REVISION --json
arachne material preview --project PROJECT_ID --all-slots --channel all --size 256 --output vase-after
```

**3. Check the result.** Look for `values.color` as the only entry in `changes`. Compare the exports to verify that the two bands and the other channels stayed intact.

| Original `#0e2d62` | Edited `#824c32` |
| :---: | :---: |
| ![Original color map with dark blue engraving and bands](docs/images/vase-print-before.png) | ![Edited color map with an ochre engraving and unchanged blue bands](docs/images/vase-print-after.png) |

Use fresh output directories for each run. The receipt verifies the data change. Review the finish in the 3D viewport to judge the color. [Undo, redo and saving](https://avroracl.github.io/arachne/en/cli.html#s3)　[Write verification tests](workbench/console/tests/material-cli-check.mjs)

### Design intent and collaboration

Arachne already supports layer and channel references, revision checks, edit history and command receipts. Three questions remain open.

- **Design intent representation (DIR).** A gold band could be a painted stroke or a line constrained to a fixed distance from the rim. How should each respond when the rim changes shape? We want artists to be able to declare anchors, constraints, dependencies and local overrides.
- **Semantic three-way merge.** Map edits by an artist and an assistant to objects, surfaces and channels relative to a common revision. Moving the print could cover the trim even when the two edits affect different layers. Detecting this conflict requires a spatial check.
- **Structured execution traces (SET).** Connect actions to their input and output revisions, dependencies, elapsed time and reasons for rework. This could help distinguish tool failures from aesthetic choices. The proposed cross-interface trace would stay local and require explicit opt-in for each project.

### Measuring design productivity

The proposed experiment varies two factors, **model** and **execution environment**. Each model uses both toolsets for paired tasks with fixed briefs, units, budgets, lighting and camera positions. Compare delivery costs between tools within each model, then compare those differences to estimate how model choice affects the benefit of each toolset.

![Proposed two-factor experiment with each model using both toolsets. Symbols denote delivery costs to be estimated.](docs/images/model-harness-design-en.svg)

The evaluation tracks geometry errors, texture seams, blind ratings, cache hits, retries and time spent on manual corrections. A cross-application comparison also changes the host and asset representation. To isolate one optimization, vary a single factor on the same backend, such as whether commands are listed on demand.

[Full research design and metrics](docs/research.en.md)　[Worked acceptance review](docs/design-direction.en.md)

### Run from source

[![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](workbench/console/package.json)
[![Rust 1.89+](https://img.shields.io/badge/Rust-1.89%2B-555555?style=flat-square&logo=rust&logoColor=white)](workbench/console/native-paint/Cargo.toml)

Run the commands for your platform from the repository root. You can skip this section if you installed the desktop app.

#### Apple Silicon macOS

Requires macOS 14 or later, Node.js 24+, stable Rust with Cargo and Xcode Command Line Tools.

```sh
npm --prefix workbench/console ci
cargo run --locked --quiet --manifest-path workbench/console/native-paint/build-tools/Cargo.toml -- native
npm start
```

#### Windows x64

Install Node.js 24+, stable Rust with the MSVC toolchain and Visual Studio C++ Build Tools. Run these commands in PowerShell.

```powershell
npm.cmd run setup:win
npm.cmd run start:win
```

Open the [local workbench](http://127.0.0.1:8766/). For Linux x64 source builds, run `npm --prefix workbench/console run install:chromium:linux` to install the render browser. Desktop packages include it. [Rendering dependencies and batch previews](docs/development.en.md)　[Workbench and packaging guide (Chinese)](WORKBENCH.zh-CN.md)

[Back to top](#arachne)　[Contributing](CONTRIBUTING.md)　[CLI reference (Chinese)](docs/cli-modeling.md)　[GPL-3.0-only](LICENSE)　[Third-party notices](THIRD_PARTY.md)
