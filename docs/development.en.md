# Run from source

[Home](../README.en.md)　[中文](development.zh-CN.md)

The browser workbench connects to a local service. [Source ZIP](https://github.com/AvroraCL/arachne/archive/refs/heads/main.zip) · [Desktop packages](#desktop-packages)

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

The CLI built at `workbench/console/arachne` shares `workbench/console/data` with the source workbench by default. Rebuild the native tools after upgrading. Projects saved in your user profile by an older CLI stay there. Open them with the desktop CLI or pass the original data directory via `--data-dir`. Check `dataDir` in `project list --json`. CLI overrides take precedence in this order: `--data-dir`, `ARACHNE_DATA_DIR`, then the `data` folder under `ARACHNE_USER_DATA_DIR`.

```sh
./workbench/console/arachne project list --json
./workbench/console/arachne material preview --project ID --all-slots --channel all --size 256 --output m01-preview
```

The new `m01-preview` directory contains **64 PNGs across 8 texture sets and 8 channels**, grouped by material. The `previews.json` manifest lists the revision, material names, and image paths. To compare just the shell and guards, replace `--all-slots` with `--slot Porcelain --slot Signal`. Choose a new directory for each run to preserve existing files.

**M-01 local benchmark** · On an Apple Silicon Mac, exporting all 64 previews at 256 × 256 offline took a median of **86 ms**. The benchmark opened a fresh copy of the bundled project for each run, discarded one warm-up, and timed five exports. Project opening and image verification were outside the timer. Every image matched across runs. Timings vary with hardware, geometry, and materials.

To reproduce the measurement, follow the [benchmark instructions](cli-modeling.md#对比命令行耗时) and run `project_bench` with `--archive ../../../examples/m01/M-01.arcd --all-slots --runs 5`.

[CLI examples](cli-modeling.md) · [Undo, redo, and save](cli-modeling.md#撤销重做与保存) (Chinese)

## Desktop packages

| Platform | Command from the repository root | Output |
| --- | --- | --- |
| Apple Silicon Mac | `npm run package:mac` | [App and ZIP](../WORKBENCH.zh-CN.md#构建-mac-应用) |
| Windows x64 | `npm run package:win` | [Portable ZIP](../WORKBENCH.zh-CN.md#windows-x64-桌面版) |
| Linux x64 | `npm run package:linux` | `workbench/console/release/arachne_0.3.0_amd64.deb` and SHA-256 checksum |

Linux x64 is experimental. To build on Ubuntu 24.04 or 26.04, use the official Node.js 24 binary, stable Rust and Cargo. Install `build-essential xz-utils curl unzip dpkg-dev desktop-file-utils`, run `npm --prefix workbench/console ci` at the repository root, then run the packaging command above. The first build downloads and verifies Electron and the render browser. Build on your target distribution because DEB dependencies reflect local library versions.

From the package directory, run `sudo apt install ./arachne_0.3.0_amd64.deb`. Install updates the same way using the new filename. Open Arachne from the applications menu, run `arachne-desktop` or open an `.arcd` file. The package includes Node, the paint engine, the CLI and the render browser. The desktop and `arachne project list` share `$XDG_DATA_HOME/arachne/data`, which defaults to `~/.local/share/arachne/data`. To copy an existing project from the source workbench, export it as an `.arcd` file and open it in the desktop app.

**Portable Linux archive.** Build with `npm --prefix workbench/console run package:linux:portable`. In `workbench/console/release`, run `sha256sum -c Arachne-*-linux-x64.tar.gz.sha256` and extract the archive. Run **`./arachne-desktop`** from the extracted directory, optionally passing a path to an `.arcd` project. Use `./arachne` for the CLI. Compatible system libraries are required. The archive stays outside the signed update channel.

The launcher prefers Electron. On systems that restrict user namespaces, it can use an existing Chromium sandbox helper with verified permissions. Without that helper, it automatically opens the local workbench in system Chrome, Firefox or Chromium. The browser uses a separate profile and its own file dialogs and downloads. The CLI shares the same project directory. Closing the window releases the service started for that session. Use the DEB for native desktop integration or if no supported browser is available. Run `./arachne-desktop --print-launch-mode` to check which host will open.

Linux CI builds and tests the archive before installing the DEB on Ubuntu 24.04 and 26.04. Run `npm --prefix workbench/console run verify:linux-portable` as a regular user in a graphical session, or prefix it with `xvfb-run -a -s '-screen 0 1640x1040x24'`. The test verifies the checksum, extraction into a path with spaces, launch mode, renderer sandbox, vase viewport, PNG and GLB exports, and offline CLI after shutdown. Automation supports Electron and system Chrome/Chromium and leaves AppArmor and kernel policies unchanged.

Background renders require a Chromium sandbox. If Linux denies sandbox startup, Arachne checks for a system browser in root-controlled directories. If you trust a specific system installation, set `ARACHNE_LINUX_BROWSER_FALLBACK` to `google-chrome-stable`, `chromium` or `chromium-browser` before launch. This selects the corresponding launcher in `/usr/bin/` and still requires sandboxing. Hosted Ubuntu tests explicitly select `google-chrome-stable`.

Developers can test the installed DEB in a graphical session with `npm --prefix workbench/console run verify:linux-desktop`. The test uses an isolated XDG directory to open the vase sample, verify PNG and GLB exports, and import a project offline after closing the desktop app.

## Built-in agent

The built-in agent runs inside the `workbench/console` Node service and needs no separate Python runtime. See [Built-in agent](agent.en.md) for usage.

- Unit tests: `npm --prefix workbench/console test` (new `tests/agent-*.test.mjs` files use temporary data directories and a local fake OpenAI-compatible server; no network or API key is required).
- Browser integration test: `npm --prefix workbench/console run verify:agent` (requires the built native CLI and Playwright Chromium; starts an isolated workbench and exercises approval, task timeline, settings and rollback against a fake model server).
- After changing the editor catalogue in `native-paint/desktop_preferences.rs`, rebuild `public/project-transaction-kernel.wasm` and `public/uv-selection-kernel.wasm` (see the WebAssembly notes in [WORKBENCH.zh-CN.md](../WORKBENCH.zh-CN.md)).
- Agent configuration and events are stored in the workbench data directory under `agent-config.json` and `agent/projects/<id>.jsonl`. Override configuration with `ARACHNE_LLM_*` / `ARACHNE_AGENT_*` environment variables, and point `ARACHNE_CLI` at an `arachne` executable when testing a tree that is not next to the native tools.

## Animation contact sheets

After installing dependencies in `workbench/console`, run either command there. The first takes an extracted PNG sequence and the second preserves the order of individual views.

```sh
node scripts/frame-sheet.mjs --frames ./frames --count 12 --columns 4 --output review.png
node scripts/frame-sheet.mjs front.png left.png right.png --columns 3 --output views.png
```

Sequence mode sorts `frame_NUMBER.png` numerically and samples evenly across existing files, keeping both endpoints and original filenames even across gaps. A single frame also works. Choose 2–64 samples (default 12) and 1–8 columns. Output must be a new PNG. The script works offline without opening a project or rendering. Thanks to [@zdu881 for the idea](https://github.com/AvroraCL/arachne/issues/25).
