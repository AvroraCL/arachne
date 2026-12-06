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

## Where this is going

R17 can take a new paint color because the artist kept color, roughness and wear separate. Other decisions still live in the artist’s head. The calibration mark belongs beside the rim. A glove grazes the paint here each time someone undoes the screw. If the lid gets wider, we want the file to remember which details should follow the rim and which brushstrokes should stay put. If an artist touches up a chip while an agent moves the mark, the artist should be able to inspect just the overlap and decide what to keep. Recording intent, updating dependent parts and merging separate edits are open research questions.

How would we judge the result? Give the same model two copies of the gimbal and the same revision brief. Count looking up help, doing the work, failed attempts and human intervention. At handoff, measure the lens position, check the mark for stretching from the saved camera and time the work an artist still needs to do before delivery. If the same step keeps costing people time, try turning it into a tool and test it on a different asset. A preference for this particular gimbal can stay with the project. A technique that saves rework across several pieces has a case for becoming a shared tool. [Design notes and research directions](docs/design-direction.en.md)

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
