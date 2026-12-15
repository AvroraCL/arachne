# Features and shortcuts

[Home](../README.en.md)　[中文](features.zh-CN.md)

## What's new in 0.2.0

[Release notes](https://github.com/AvroraCL/arachne/releases/tag/v0.2.0)　[Manual](https://avroracl.github.io/arachne/en/#s5)

| Task | How to do it |
| --- | --- |
| Start a project | Choose one of [six templates](https://avroracl.github.io/arachne/en/workspace.html#s1). Give the project a name on the first manual save. |
| Find a command | Press `F3` to search in English or Chinese. Right-click a result to add it to favorites. Press `Q` to see favorites available in the current context. |
| Enter an exact value | Double-click a draggable numeric field or focus it and press `F2`. Type `x/2` to halve the current value or `(12+8)*3` to get 60. Press `Enter` to apply or `Esc` to cancel. |
| Move a UV island up one tile | Select the island and press `N`. Turn off Pixel Coordinates (像素坐标) and Keep Paint (移动 UV 时保持涂装), then enter `x+1` in Center V (中心 V). For example, `0.853773+1` gives `1.853773`. |
| Animate a product shot | In Animation, create a 360° turntable or [keyframe cameras, objects, lights and materials](https://avroracl.github.io/arachne/en/workspace.html#s6). |
| Have an agent demonstrate a workflow | Run `arachne ui guide --json` for the [teaching guide](https://avroracl.github.io/arachne/en/teaching.html) and an example. Replay [strokes and drags](../examples/ui/m01-gestures.json) on a project copy. The same script can run a test or capture a video. |
| Edit with the built-in agent | Enable the agent under Settings → Extensions, then open it from Window → 智能体 and configure a model provider. Messages stream live, mutations request approval first, and a finished task can be rolled back. See [Built-in agent](agent.en.md). |

Moving between tiles changes only UV coordinates. For manual moves, Keep Paint transfers textures only within the 0–1 tile.

## What you can make

- **Modeling and scenes.** Start with primitives, SVG profiles or a GLB. Extrude, bevel, cut loops, build arrays and apply Booleans. Right-click to choose smooth, flat or automatic shading. Move by millimeters and snap to vertices, edges or faces. Refine a surface with [knife and dissolve](https://avroracl.github.io/arachne/en/model.html#s9), [slide and proportional editing](https://avroracl.github.io/arachne/en/model.html#s10).
- **UV editing.** [Sync selections](https://avroracl.github.io/arachne/en/uv.html#s7) between the model and UVs. Inspect stretch, overlap and texel density. Preview an unwrap or repack, or rearrange only selected islands. Arachne remaps textures, masks and strokes to the surface. [Compare the UV corrections on M-01](https://avroracl.github.io/arachne/en/uv.html#s5).
- **Materials and painting.** Assign a material to one face, then paint, mask and place decals on [individual texture sets](https://avroracl.github.io/arachne/en/materials.html#s13). Use anchors to keep wear aligned with markings and [parametric shapes](https://avroracl.github.io/arachne/en/materials.html#s12) to control frame dimensions and line width. [Edit individual RGBA channels](https://avroracl.github.io/arachne/en/drawing.html#s4) or bind a layered image to a material channel.
- **Multi-tile painting and export.** Paint across [UDIM tiles](https://avroracl.github.io/arachne/en/materials.html#s1) in the real-time material viewport and undo the whole stroke at once. Live previews go up to 4K. Registered GLB models support per-channel PNG baking up to 8K and multi-tile ZIP export. Path tracing and GLB export currently omit per-tile overrides.
- **Animation.** Move keyframes in the Dope Sheet and tune timing in the Graph Editor. Rig a model, paint weights, blend actions, animate shape keys and mix audio tracks. Export a resumable PNG sequence or an MP4 or WebM video, depending on browser codec support.
- **Cameras and rendering.** Switch cameras, choose composition guides and set output dimensions below the camera frame. With viewport denoising enabled, OIDN starts at the selected sample count while the camera is still and sampling continues. The viewport falls back to standard denoising if WebGPU is unavailable. Export PNG, scene-linear OpenEXR and GLB.
- **Rust CLI.** Inspect parts, measure printable surfaces, pair markings on opposite panels, edit materials, export batch previews and save a project copy. History, undo and redo also work offline. Specify an expected revision to guard against overwriting someone else’s edits.
- **Built-in agent.** Enable it under Settings → Extensions, open a dockable chat panel from Window → 智能体, configure an OpenAI-compatible endpoint, then inspect or edit materials, layers, text and parts, or run live UI scripts. Mutating tools require approval by default, tasks carry a checkpoint and rollback, and events stream over local SSE. See [Built-in agent](agent.en.md).

<details>
<summary><strong>Workspace and editor shortcuts</strong></summary>

| Context | Shortcut | Action |
| --- | --- | --- |
| Switch workspaces | `Ctrl + PageUp` / `Ctrl + PageDown` | Previous / next workspace |
| Numeric fields | Hold `Shift` / `Ctrl` while dragging | Fine control / snap to increments. Hover and press `Backspace` to reset fields with a defined default |
| Animation timeline | `I` / `Space` / `Home` | Insert a keyframe / play or pause / frame the full timeline |
| 3D Navigation | `MMB` / `Shift + MMB` / `Scroll` | Orbit / Pan / Zoom |
| Environment Sweep | `Shift + Right-Drag` | Rotate HDRI environment lighting live in the viewport |
| Brush Control | `Ctrl + Right-Drag` (or `[` / `]`) | Drag horizontally for radius, vertically for hardness; `X` flips mask ink |
| Channel Inspection | `C` / `M` | Cycle Base Color, Roughness, Metallic, Normal, Height / Return to Material |
| Layer Stack | `Alt + Click` channel / eye / mask | Solo a PBR channel / Solo a layer / Inspect mask; `Delete` removes focused effect, mask, or layer |
| UV editor | `U` / `Ctrl + P` (`⌘ + P` on Mac) / `N` | Unwrap / Pack islands / Toggle sidebar |
| Commands and selection | `F3` / `Shift + G` | Search commands / Select by material |
| Object editing | `Shift + D` / `Ctrl + J` / `P` | Duplicate / Join / Separate |
| Mesh editing | `F` / `Ctrl + E` / `Alt + N` | Cap opening / Edge menu / Normals |
| Modeling | `Tab` / `G` `R` `S` / `Shift + A` | Toggle Object & Edit Mode / Move, Rotate, Scale / Add mesh, lights & camera |

</details>
