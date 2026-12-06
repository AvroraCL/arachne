# Arachne

[简体中文](README.md) · [Run from source](#run-from-source) · [Workbench manual in Chinese](WORKBENCH.zh-CN.md)

Arachne is a local design workbench for artists and AI agents. Model a part, build its PBR materials, draw the graphics in 2D, then turn it under the light. The mesh, paint layers and lettering stay together in one editable project. Artists work on the canvas and in the viewport. An agent can work on the same parts and materials from the command line.

![The R17 tide station in Arachne’s material workspace, with the painted enclosure in the viewport and layers for salt deposits and service wear at right.](docs/images/r17-workbench.png)

*The R17 telemetry enclosure, open in the workbench. You can still edit the bare aluminum on the lid edge, the chips around the latch and the calibration label.* [Download the editable project](examples/tide-station-r17.zip?raw=true)

## What you can make

- **Shape a part.** Start with a primitive or an SVG profile, or bring in a GLB. Inset a face and extrude it inward to recess a cover. Use an array to space the vents, then revisit the operation stack when the vent count changes.
- **Build a finish.** Give the housing and latch their own material stacks. Lay a rough topcoat over metal, let the metal show through on raised edges, then brush away some wear where it looks too regular. Fill layers support UV and triplanar projection.
- **Draw the graphics.** Make a texture document at the size you need. Keep the serial number as text and the stripe and logo on separate layers. Refine an edge with a soft mask, bind the image to a material channel and inspect the seam on the model. The lettering is still there to edit.
- **Deliver the work.** Bookmark a wide shot and a detail view, inspect individual channels and render to PNG or scene-linear OpenEXR. Hand off a GLB and 4K PBR maps, or send a project ZIP that another artist can reopen with its layers intact.

## Why keep these jobs together?

A service cover might start in Blender, pick up its chipped paint in Substance 3D Painter and get its lettering in Photoshop. That works well until the last review asks for a narrower bevel and a serial number a little further left. Now someone has to find the type layer, export the maps again and check where the old scratches land on the revised mesh. Those trips back through the work are what Arachne is built around.

An agent has to reconstruct the handoff too. Which export is current? Which material belongs to the housing? Is its roughness set by a number or a texture? Arachne’s Rust CLI can look up the housing, its material slots and their layer settings in the project. It can also create parts, transform them and edit materials. How much time that saves depends on the work and on the quality of what comes back.

### Try a repaint

Open the R17 sample above. In the material workspace, the layer named **01 · 深海绿粉末面漆** holds the deep green topcoat. You can change its swatch by hand. With the CLI installed, an agent can inspect the same layer and change just its color. The commands use the names stored in the sample.

```sh
arachne material inspect --name "潮位站 R17 · 季检后的遥测接线盒" --layer "01 · 深海绿粉末面漆" --json
arachne material set --name "潮位站 R17 · 季检后的遥测接线盒" --layer "01 · 深海绿粉末面漆" --color "#824c32" --json
```

On a fresh copy, this changes the topcoat from `#205453` to `#824c32`. The CLI reads the saved project back and checks the rest of the paint data against the original. The inspection also explains why a roughness edit by number would be refused here. A map drives that channel. With the project open, the workbench shows which layer changed. Jump to it, check the finish under the light or undo the edit. [CLI installation notes (Chinese)](workbench/console/release-support/使用说明.md#终端操作材质) · [Modeling and material commands](docs/cli-modeling.md)

## Projects you can take apart

**Mavic 4 Pro exterior study.** The proportions were estimated from public photographs. Look closely at the three-camera gimbal. The main lens sits deeper in its recess after a geometry revision. The calibration mark on the side cap, the shell’s roughness mask and both camera bookmarks travel with the project. Updating the external GLB requires matching object hierarchies, meshes, material slots, triangle indices and original UVs. [Studio project ZIP](examples/mavic-4-pro-studio.zip?raw=true) · [Model source and revision notes](examples/mavic-4-pro-studio/README.md)

![Matching views of the Mavic camera assembly before and after the lens recess edit, with the calibration mark on the side cap.](docs/images/mavic-4-pro-projection-update.webp)

**Tidewing 04 coastal inspection drone.** The shell and arms started as original SVG profiles. Toggle the three finish layers to see where a gloved hand polished the housing, salt dried around the hatch and a tool scratched the inspection port. [Hatch detail](docs/images/tidewing-04-hatch.webp) · [SVG profiles](examples/tidewing-04.svg) · [Editable project ZIP](examples/tidewing-04.zip?raw=true)

## Where this is going

Linked textures, editable modeling steps and revision-checked material edits already help with local changes. A harder question is how a project might remember the reason for an edit. “Change the stripe color and keep the scratch that crosses it” says more than a list of changed pixels. If an artist and an agent both touch that surface, the artist should be able to see where the edits meet and choose what to keep.

We also want making things in Arachne to shape its tools. If several artists keep correcting the same decal placement by hand, those corrections might make a good tool. The test is whether it helps the next artist deliver a different asset with less rework. [Design notes and research directions](docs/design-direction.en.md)

*Geometry is the warp, images are the weft. We’re teaching the machine to weave.*

## Run from source

The current source version is **0.0.6**, in early development. Desktop builds target Apple Silicon Macs and Windows x64. The browser workbench runs against a local service. There are currently no public installers on GitHub Releases. You can download the source or build a desktop package. [Source ZIP](https://github.com/AvroraCL/arachne/archive/refs/heads/main.zip) · [Mac packaging guide (Chinese)](WORKBENCH.zh-CN.md#构建-mac-应用) · [Windows packaging guide (Chinese)](WORKBENCH.zh-CN.md#windows-x64-桌面版)

Run these commands from the repository root. On **Apple Silicon macOS**, use macOS 14 or later, Node.js 24, current stable Rust with Cargo, and the Xcode Command Line Tools.

```sh
npm --prefix workbench/console ci
cargo run --locked --quiet --manifest-path workbench/console/native-paint/build-tools/Cargo.toml -- native
npm start
```

On **Windows x64**, install Node.js 24, the stable Rust MSVC toolchain and the Visual Studio C++ Build Tools, then open PowerShell.

```powershell
npm.cmd run setup:win
npm.cmd run start:win
```

Open the [local workbench](http://127.0.0.1:8766/). Choose **文件 → 打开涂装 ZIP** (File → Open paint ZIP) and select a downloaded sample without unpacking it. To try the CLI example from a source checkout, invoke `workbench/console/arachne` (on Windows, `.\workbench\console\arachne.exe`) from the repository root and add `--data-dir workbench/console/data` to both commands. For final renders from source, install the render browser with `npm --prefix workbench/console exec -- playwright-core install --only-shell chromium`.

## Contributing

If a step in a real job costs you an afternoon, we’d like to see it. A small project you can share, or a pair of before-and-after images, helps explain what you tried to change, what needed to stay put and where the workflow broke down. Fixes, sample projects and documentation improvements are welcome. [Issues](https://github.com/AvroraCL/arachne/issues) · [Pull requests](https://github.com/AvroraCL/arachne/pulls)

Arachne’s own source is licensed under GPL-3.0-only. The bundled libraries and fonts retain their respective licenses. [License](LICENSE) · [Third-party notices](THIRD_PARTY.md)
