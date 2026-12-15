# Run from source

[Home](../README.en.md)　[中文](development.zh-CN.md)

The current source version is **0.2.0**. The browser workbench connects to a local service. Desktop builds target Apple Silicon Macs and Windows x64. [Source ZIP](https://github.com/AvroraCL/arachne/archive/refs/heads/main.zip) · [Mac packaging guide (Chinese)](../WORKBENCH.zh-CN.md#构建-mac-应用) · [Windows packaging guide (Chinese)](../WORKBENCH.zh-CN.md#windows-x64-桌面版)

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

For source builds, install the render browser from the repository root. Desktop packages already include it.

| Platform | Command |
| --- | --- |
| macOS, Windows | `npm --prefix workbench/console exec -- playwright-core install --only-shell chromium` |
| Linux x64 | `npm --prefix workbench/console run install:chromium:linux` |

The Linux installer uses `curl` and `unzip` to download and verify the Chromium Headless Shell version pinned by Playwright. This also works on Ubuntu 26.04. If you set `PLAYWRIGHT_BROWSERS_PATH`, use the same directory when installing and running the workbench.

For optional OIDN denoising, run `npm --prefix workbench/console run install:oidn` and enable denoising under Render Properties → Render Sampling.

## Batch material previews

After opening [M-01](../examples/m01/), list the projects and replace `ID` in the second command with the ID of your copy. Run both commands from the repository root. On Windows, use `.\workbench\console\arachne.exe` for the executable.

```sh
./workbench/console/arachne --data-dir workbench/console/data project list --json
./workbench/console/arachne --data-dir workbench/console/data material preview --project ID --all-slots --channel all --size 256 --output m01-preview
```

The new `m01-preview` directory contains **64 PNGs across 8 texture sets and 8 channels**, grouped by material. The `previews.json` manifest lists the revision, material names, and image paths. To compare just the shell and guards, replace `--all-slots` with `--slot Porcelain --slot Signal`. Choose a new directory for each run to preserve existing files.

**M-01 local benchmark** · On an Apple Silicon Mac, exporting all 64 previews at 256 × 256 offline took a median of **86 ms**. The benchmark opened a fresh copy of the bundled project for each run, discarded one warm-up, and timed five exports. Project opening and image verification were outside the timer. Every image matched across runs. Timings vary with hardware, geometry, and materials.

To reproduce the measurement, follow the [benchmark instructions](cli-modeling.md#对比命令行耗时) and run `project_bench` with `--archive ../../../examples/m01/M-01.arcd --all-slots --runs 5`.

[CLI examples](cli-modeling.md) · [Undo, redo, and save](cli-modeling.md#撤销重做与保存) (Chinese)

## Built-in agent

The built-in agent runs inside the `workbench/console` Node service and needs no separate Python runtime. See [Built-in agent](agent.en.md) for usage.

- Unit tests: `npm --prefix workbench/console test` (new `tests/agent-*.test.mjs` files use temporary data directories and a local fake OpenAI-compatible server; no network or API key is required).
- Browser integration test: `npm --prefix workbench/console run verify:agent` (requires the built native CLI and Playwright Chromium; starts an isolated workbench and exercises approval, task timeline, settings and rollback against a fake model server).
- After changing the editor catalogue in `native-paint/desktop_preferences.rs`, rebuild `public/project-transaction-kernel.wasm` and `public/uv-selection-kernel.wasm` (see the WebAssembly notes in [WORKBENCH.zh-CN.md](../WORKBENCH.zh-CN.md)).
- Agent configuration and events are stored in the workbench data directory under `agent-config.json` and `agent/projects/<id>.jsonl`. Override configuration with `ARACHNE_LLM_*` / `ARACHNE_AGENT_*` environment variables, and point `ARACHNE_CLI` at an `arachne` executable when testing a tree that is not next to the native tools.
