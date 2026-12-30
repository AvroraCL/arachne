# Workspaces and navigation

Modeling (建模), Material (材质), Drawing (绘制) and Animation (动画) share a project. Click inside an editor before using its shortcuts.

## Choose a project template

Choose one of the six templates on the welcome screen or under 文件 → 新建工程 to start immediately. Name the project the first time you click Save or press `Ctrl + S` (`⌘ + S` on macOS). Autosave runs without prompting. Edited untitled projects appear in Recent Projects (最近的工程). Use 文件 → 新建工程 → 自定义 to set the canvas size or working color space before you start.

- **General (常规)** starts with a cube, a camera and a key light.
- **Modeling (建模)** starts with an empty scene. Press `Shift + A` in the viewport and choose Mesh (网格) to add an object.
- **Material creation (材质制作)** opens a preview sphere and the shader editor.
- **Texture painting (纹理绘制)** opens a preview sphere with a blank paint layer. To paint your own model, choose Import Model (导入模型), select a material and decide whether to keep its source textures.
- **Drawing (二维绘制)** creates a transparent canvas with a pixel layer. The default is 2048 × 2048 pixels. Each dimension can range from 1 to 4096 pixels.
- **Product rendering (产品渲染)** frames your model or a preview sphere in a studio with a ground plane, three lights and a camera set for 2400 × 1800 output.

## Reopen a recent project

Choose 文件 → 打开最近的工程 and click a project name to switch. The menu lists up to 10 projects and marks the current one with a check. Reopening an older project moves it to the top even if you make no edits. Use 文件 → 打开工程 to search for older projects.

Right-click a project on the welcome screen or under 文件 → 打开最近的工程 and choose 从最近记录中移除 to remove just that entry from both lists. Opening the project again puts it back in both lists.

Choose 清空最近记录 at the bottom of the submenu to clear the recent list here and on the welcome screen. The current project stays open. All projects and edited drafts remain available under 文件 → 打开工程.

## Find an object

In Modeling, type a part name in the outliner on the right. For M-01, search for 右前 to find front-right leg parts. Expand the collection, select an object name and press `F` over the viewport to frame it.

![The outliner filtered to the front-right leg. Clear the search to see the whole list.](assets/search.jpg)

If the active item is missing, click 定位活动物体 at the bottom of the outliner. Check both the list filters and collection visibility before assuming that a part has gone missing.

## Inspect the model

- Drag the middle mouse button to orbit. Add `Shift` to pan. Scroll to zoom.
- Click an axis tip on the navigation gizmo for an axis-aligned view. Click the same tip again for the opposite side.
- Press `N` to toggle the sidebar. Press `F3` to search commands, use the arrow keys to select one and press Enter.

## Switch editors

Use the editor-type button at the top left of any area to choose UV 编辑器 or 材质节点编辑器. Keep the 3D viewport open and switch a second area to UV for side-by-side inspection.

窗口 → 工作区布局 exports panel layouts. Preview the areas, split directions and proportions before importing one. [Export the project](install.html#s4) separately for your artwork.

## Animate a product shot

1. Open M-01 and switch to Animation (动画) beside Drawing. The dope sheet is below the viewport. Animation properties sit below the outliner. The default range is 1–120 at 24 fps.
2. Choose Camera (摄像机) and a saved view under 取景机位. Press `I` to insert a key. Move to frame 120, choose a second view and press `I` again. You can also orbit and click 采集当前视角. Shot selection reads the camera pose only. Key the lights separately.
{{release 0.4.0}}
3. Press Space to play or pause. Use the left and right arrows for single frames and hold `Shift` to jump between keys. Drag a diamond to retime it. Each key controls the following segment. Choose Orbit (环绕目标) to travel around the subject or Constant (恒定) for a cut.
4. Switch from the dope sheet to 曲线编辑器 to drag keys on a channel curve. For custom easing, set the first key of a segment to 贝塞尔 and drag the handles in 插值曲线.

**Timeline navigation**　Search channels by name or type on the left. Scroll to zoom around the pointer or hold `Ctrl` and drag horizontally with the middle mouse button. Middle-drag to pan or hold `Shift` while scrolling to move horizontally. Zoom below 100% to see the shaded areas outside the playback range. Navigation leaves the playback and export ranges unchanged. Click the timeline and press `Home` or use the fit button at the bottom right to see all frames.
{{otherwise}}
3. Press Space to play or pause. During playback, press `Esc` to return to the frame where you started. Use Left and Right to step one frame, Up and Down to jump between keys on the active track, and `Shift+Left` or `Shift+Right` to reach either end of the playback range. With the pointer over the timeline, press `A` to select all, `Alt+A` to deselect, and `Delete` to remove only selected keys. Drag a diamond to retime it. Each key controls the following segment. Choose Orbit (环绕目标) to travel around the subject or Constant (恒定) for a cut.
4. Switch from the dope sheet to 曲线编辑器 to drag keys on a channel curve. For custom easing, set the first key of a segment to 贝塞尔 and drag the handles in 插值曲线.

In the Graph Editor, the left handle controls the preceding Bézier segment. The right handle controls the next one. A Bézier segment followed by a straight line only shows the left handle at their joint. Keep an original copy if you need to reopen your project in an older version that cannot read independent incoming handles.

**Timeline navigation**　Search channels by name or type on the left. Scroll to zoom around the pointer or hold `Ctrl` and drag horizontally with the middle mouse button. Middle-drag to pan or hold `Shift` while scrolling to move horizontally. The shaded areas are outside the playback range. Edit keys there without extending the export. Press `Home` to frame all keys on visible channels, `.` to frame the selection, or `Numpad 0` to center the playhead. Framing a single key preserves zoom. Click the zoom percentage at the bottom right to fit the playback range.

**Selecting columns**　The View, Select, Marker and Key menus collapse into Edit (编辑) in narrow editors. Press `Ctrl/Cmd+F` to find a channel. Press `K` to extend the selection across matching frames, `Ctrl/Cmd+K` to add keys at the playhead and `Ctrl/Cmd+I` to invert it. Locked tracks and filtered channels stay untouched. Right-click a diamond to move, copy or delete the selection. `X` opens the Delete menu. `Delete` removes selected keys immediately.
{{/release}}

**Objects and materials**　创建 360° 转台 makes a seamless turntable. Individual objects support relative transforms and parent following. Custom lights support position and intensity. Material factors multiply existing maps. Layer opacity is composited on the current texture set. Press `I` to record edited values. Scrubbing and playback leave the original model intact. Remove orphaned tracks if you delete their targets.

{{release 0.4.0}}
**Individual channels**　Expand a track and use the diamond beside a value to key or remove that channel. The red dot enables automatic keying for edited fields and object handles. In the viewport, use `G`, `R` or `S` to show move, rotation or scale handles. Drag to edit and press `Esc` to hide. M mutes a track, S solos it and the padlock prevents edits.

**Retiming**　Shift-click or Shift-drag to select keys. Drag selected keys together or use Ctrl/Cmd+C and Ctrl/Cmd+V to paste at the playhead. Edit (编辑) offers offsets and time scaling around the current frame. Conflicting edits are rejected together. The graph overlays related axes. Pick a component and key, then choose automatic smoothing or manual Bézier in Edit to adjust the handles.

**Preview and cuts**　Edit sets a playback range without trimming the export. Press `M` to name a marker. A bound camera shot holds from its marker until the next cut. Remove the binding to restore the camera curve.
{{otherwise}}
**Individual channels**　Expand a track and use the diamond beside a value to key or remove that channel. Hover over a value in Animation Properties and press `I` to insert or update just that property. `Alt+I` removes its key at the playhead. The red dot enables automatic keying for edited fields and object handles. In the viewport, use `G`, `R` or `S` to show move, rotation or scale handles. Drag to edit and press `Esc` to hide. M mutes a track, S solos it and the padlock prevents edits.

**Unkeyed edits**　Orange values have not been keyed. In the timeline footer, Insert keys only the edited channels. Revert discards those changes. If you edit X and Y and click the diamond for X, Y stays orange. Key your edits before scrubbing or playing.

**Retiming**　Drag the ruler to scrub. Drag in empty space to box-select, hold Shift to add or Ctrl/Cmd to subtract. Click a diamond to isolate it, or drag a selected diamond to move the selection. Press `G` to move or `Shift+D` to duplicate and move. Move the pointer or type a frame offset such as `-3`. Left-click or press Enter to confirm, right-click or press Esc to cancel. Use Ctrl/Cmd+C and Ctrl/Cmd+V to paste at the playhead. Key → Keyframes and Markers (关键帧与时间标记) offers offsets and time scaling around the current frame. Conflicting edits are rejected together. In the graph, Select All, copy, paste, insert and delete affect only the active component's diamond keys. The other axes appear for reference. Switch to the dope sheet to edit several channels at once. Pick a component and key, then choose automatic smoothing or manual Bézier in Keyframes and Markers to adjust the handles.

**Markers**　Press `M` to add a marker at the playhead. Double-click it or press `F2` to rename it. Click a marker to jump there or Shift-click to select several. With the pointer over the marker row, drag or press `G` to move, or press `Shift+D` to duplicate. Type a frame offset and press Enter to confirm or Esc to cancel. Each frame holds one marker. Bound shots move with their markers. When markers crowd together, use the list at the lower left to jump by name.

**Preview and cuts**　Right-click a marker to bind a camera shot. The shot holds until the next cut. Remove the binding to restore the camera curve. Press `Shift+K` to add keys on selected markers or `Alt+K` to include all keys between the first and last selected markers, including both ends. Set a preview range in Keyframes and Markers, then choose Preview Range at export to render just that interval.
{{/release}}

**Paths and constraints**　轨迹 displays the motion trail. Under 运动路径与约束, capture a constant-speed path from the position keys of a track of the same type. It uses a snapshot between the first and last keys. Capture it again after editing the source or release it to restore the original keys. Limit object rotations by axis or aim a camera at an object origin.

**Rigging and shapes**　Select an object under Rig and create a bone. It controls the entire part by default. Paint weights, hold Shift to erase and apply the stroke. Create parents before children. Set the chain length to zero for FK or two for a two-joint IK chain. In Edit IK, press `G` to move the tip. Press `I` to key the pose. Shape strokes offset vertices along their normals. Key the influence from 0 to 1 to reveal the sculpt. Weights and shapes use vertex indices, so check both after topology edits.

**Pose and weights**　Click a bone in the viewport and Shift-click to extend the selection. Press `I` to key the selection. Pair names using .L and .R for pose mirroring and mirrored painting on symmetric geometry. Smooth blends adjacent vertices. Normalizing weights preserves locked groups. On a two-bone IK chain, set a pole position on the knee side and limit flexion. Key influence at 0 and 1 on separate frames to blend from FK to IK.

{{release 0.4.0}}
**Curve tools**　Choose a channel and open Edit to add cycles or noise, simplify linear keys within a tolerance, or snap drags to seconds, markers or the playhead. Hold Alt to bypass snapping.
{{otherwise}}
**Curve tools**　Choose a channel and open Keyframes and Markers to add cycles or noise, simplify linear keys within a tolerance, or snap drags to seconds, markers or the playhead. Hold Alt to bypass snapping.

**Move a curve**　Select several points on one channel in the Graph Editor and drag to adjust time and value together. Press `G`, then `X` for time or `Y` for value. To narrow the field of view by 2.5° at every selected key, press `G`, `Y`, type `-2.5` and press `Enter`. When one point reaches a limit, the group stops together so the differences between values stay intact. Press `Esc` to cancel.
{{/release}}

**Actions and drivers**　Create a strip from the selected track to snapshot its keys. Adjust start, duration, repeats and influence. Alt-drag the purple strip on the dope sheet to move it. Save actions independently in the project library and reuse them on compatible tracks. Higher lanes mix over lower lanes. Fade in an overlapping upper strip for a crossfade. Strips within a lane mix in list order and require a target track. Drivers read a shared snapshot after strip mixing. Expressions accept arithmetic, the input `x`, `frame`, `time` (frame divided by fps), `pi`, `sin`, `cos` and `abs`. Try `sin(time * pi) * 30` on a rotation channel.

**Pose library**　In 绑定, save a whole-body pose including bone transforms, IK targets and influence. Preview it at another frame. Press Esc to exit or choose 应用并插帧 to key the pose. A project stores up to 128 poses.

{{release 0.4.0}}
**Audio**　Load one or more files at the current frame. The dope sheet shows up to 16 waveforms with independent start, volume and mute controls in 音频. The project stores waveforms and the local browser caches the original files. Reload or mute missing audio on another device. Video export mixes audible tracks by default.
{{otherwise}}
**Audio**　Load one or more files at the current frame. The dope sheet shows up to 16 waveforms with independent start, volume and mute controls in 音频. Click the waveform to seek and inspect the track. Drag its middle to move it, drag either end to trim or extend it, or press Esc to cancel. Zoom in to expose the handles on short tracks. Set an in or out point at the playhead or type the trim and fade lengths in seconds. The out point includes the current frame. 重置裁切 restores the full source and clears both fades while retaining its timeline start.

New files travel with the project by default (64 MiB per file). Use 收集到工程 to include a cached or legacy track. Before sharing, choose 转为仅本机 to keep the file in this browser and exclude its original bytes from the next archive. Waveforms and mix settings are retained. Reload or mute missing audio on another device. Video export mixes audible tracks by default.
{{/release}}

**Interchange**　Export glTF or FBX to bake local object and bone transforms per frame. Choose 绑定模型 glTF or 绑定模型 FBX to include meshes, joints, skin weights, shape keys and baked animation. Deliver materials and audio separately. Import replaces matching unlocked tracks starting at the current frame. Select any companion `.bin` file as well. Disable existing strips, IK and drivers to inspect baked motion on its own.

**Multiple animations on one rig**　In Animation → Interchange → glTF animation clips (动画 → 交换 → glTF 动画片段), add a range from the current frame or preview range. Give it a unique name, set both endpoints and play it to check the motion. Ranges share one timeline, include both endpoints and may overlap. Removing a range keeps its keyframes.

Choose 绑定模型 glTF to export one mesh hierarchy and rig with all named animations. Each starts at zero seconds and uses the project frame rate. Without named ranges, glTF exports the entire timeline as `Motion`. FBX always exports the full timeline.

**Export**　Playback uses real-time materials. Pausing restores viewport shading. Choose a custom range, the playback range or a single frame. Reduce resolution or increase the frame step for a quick preview. PNG keeps source frame numbers and video adjusts playback rate. Export using real-time materials or GPU path tracing with configurable samples and optional WebGPU OIDN. MP4 uses H.264 and AAC. WebM uses VP8 and Opus. Availability depends on browser encoders. Only PNG sequences support transparency and resuming.

**Effects**　Motion blur samples 2, 4 or 8 times per frame. Larger shutter angles increase blur. Path tracing divides samples across these times with at least one per time. Temporal denoising blends similar pixels from adjacent frames and resets at camera cuts. Both effects default to off. Temporal denoising needs continuous rendering, so it disables resume.

**Resume PNG sequences**　After interruption, repeat the export with the same project revision, camera and settings on the same site in the same browser. Clearing site data or storage pressure can remove saved frames. Split ZIP files larger than 1 GiB into shorter frame ranges.

**CLI**　With the workbench running, use `arachne animation --project ID --json` to read the clip. Add `--frame 24` to sample frame 24. Use `arachne animation --project ID --from clip.json` to replace the entire clip in one undoable edit. Keep any tracks you want to retain in that file.

Add this top-level field to the full animation JSON, keeping the existing tracks and rig. This example requires frames 1 through 48.

```json
"clips": [
  {"name": "Idle", "start": 1, "end": 24},
  {"name": "Walk", "start": 25, "end": 48}
]
```

After writing the file back, run `arachne animation --project ID --clip Walk --frame 0 --json` to sample the first frame of Walk, which is frame 25 on the source timeline.

## Personalize the workbench

Open Preferences in the top bar and search by name or key. Modeling, illustration and texturing presets fill in several preferences. Save to apply them. English covers preferences, main menus and workspace tabs. Some tools still use Chinese.

- **Keymap**　Choose a workspace, click a binding and press the new combination. Escape cancels capture. Resolve duplicate bindings before saving. Presets cover common shortcuts. Export your settings before replacing a custom keymap.
- **Navigation and drawing**　Try zoom to cursor, auto depth or trackball rotation. Set minimum pressure and test your pen under Tablet. Enable the relevant pressure controls on your brush too.
- **System and paths**　The GPU budget affects real-time texture previews. Restart the workbench to apply preview memory, disk cache and bake thread limits. Cache and temporary subfolders stay under local data. The browser manages web downloads. External tool paths can be copied into local configuration and never launch programs automatically.
- **Recovery**　Set Backup copies above zero to retain previous versions on future saves. Choose a draft or a saved version and select Recover a Copy to keep the original intact. These snapshots reference project assets. Export an archive for portability. The history budget is a soft limit that retains at least five available steps.
- **Automation**　Restrict agent UI sessions to queries, require confirmation or disable connections. These controls apply only to UI collaboration. Set the default CLI format to JSON or brief JSON, or override it per command with `--json`, `--brief` or `--default-output`. Importing settings keeps device paths, permissions, follow mode and CLI output preferences local.

## Importing rigged characters

Import a GLB or glTF model through File, then open Animation to inspect joints, weights, morph targets and named clips. The mesh needs UVs. Motion is sampled into editable keys with consecutive clip ranges. Save an editable project as .arcd. Use Animation → Interchange → Rigged glTF to exchange the character. Regular painted GLB delivery exports static geometry.

Use dense accessors, rigid joint transforms and position morphs with weights from 0 to 1. Joint scale or shear, sparse accessors and normal-only or tangent-only morphs are unsupported. Import independent object tracks separately through Interchange. Bone tails are inferred from child joints, so leaf bone display lengths may differ.

## Reuse motion on another rig

In a rigged project, move to the desired start frame and choose 动作重定向. Check automatic matches and pair differently named joints manually. Optionally use the first frame as the reference pose. Scrub the preview to check orientation. 应用到当前帧 replaces entire matched bone tracks and leaves skipped tracks intact. Cancel to exit the preview without applying it.

## Import MMD motion

1. Enable MMD 动作与模型 under 设置 → 插件与工具. Choose 文件 → 导入模型 → MMD (PMX). Select the PMX and its textures (PNG, JPEG, BMP or TGA), including custom toon ramps and SPH/SPA sphere maps. Only selected files are read. The report flags missing or ambiguous textures.
{{release 0.4.0}}
2. Optionally select a VMD motion or a VPD pose. A separate camera VMD overrides an embedded camera. Music starts at frame 1 and stays in the local browser cache. Relink it on other devices. Mouth shapes come from VMD expression keys, not audio analysis.
{{otherwise}}
2. Optionally select a VMD motion or a VPD pose. A separate camera VMD overrides an embedded camera. Music starts at frame 1 and travels with the project by default. If you clear 配乐随工程保存, relink the local file on other devices. Mouth shapes come from VMD expression keys, not audio analysis.
{{/release}}
3. Choose 新建工程 to enter Animation. Source frame 0 maps to frame 1 at 30 fps. Enter 150 for a five-second check or leave the limit blank. Bullet uses the PMX collision groups, bodies and joints. Disable baking to compare. Save as .arcd to edit without the plugin.

Exact bone names take priority. The importer also accepts unambiguous English names, character-width variants and common Japanese finger spellings. It counts inactive tracks separately. For any remaining unmatched motion, check whether the model has the corresponding bones. IK and append transforms are baked into keys. SDEF and QDEF use linear skinning. Material and UV morphs are not reproduced.

The keyframe budget scales with available memory unless you set it manually. Automatic clipping follows the animated model during playback and export. If hands disappear in close-ups, press N and check that 自动裁剪范围 is enabled.

With the workbench running, repeat `--texture` for extra textures, substitute `--pose pose.vpd` for motion or add `--frames 150` and `--no-physics`. Add music in the UI.

```sh
arachne aep enable mmd
arachne mmd --model model.pmx --texture eye.bmp --motion dance.vmd --camera camera.vmd --json
```

## Toon rendering for animation

Use Material Preview and open 动画属性 → 卡通. PMX imports enable it automatically. For other models turn it on manually. Export through 导出动画 → 实时材质. GPU path tracing uses the original materials. Keep a separate copy for older versions and reopen projects with toon settings in 0.3.4 or later.

- Choose 2–6 lighting bands, the key light angle and shadow strength. External toon ramps override the default shading ramp. SPH multiplies the base color and SPA adds to it.
- Outline width in output pixels is scaled by the material multiplier, vertex edge weight and distance fade. Set the multiplier to zero to disable a material’s outline.
- The importer uses names, textures, joint weights and colors to suggest material roles. Select a material to override its role. Adjust eye and hair highlights and rim light separately.
- Face shading follows the selected head joint. Include a `face.sdf.png` texture with the import to control the terminator via the red channel in face UV space. Brighter values stay lit longer as the key light moves to the side. The opposite side is mirrored. Without a map an analytic approximation is used.
- Bloom, depth of field and chromatic aberration share one post pass. Focus distance 0 follows the camera target. Set all three effects to zero to skip the pass.

### External regression test

From `workbench/console` after building native tools, run the following with a local [MMD Tools samples folder](https://github.com/MMD-Blender/blender_mmd_tools/tree/b0ba6ae12fcf4e827f679f2a858875f0a0a4905a/samples) and the [three.js r171 WAVEFILE files](https://github.com/mrdoob/three.js/tree/r171/examples/models/mmd/vmds). See the original [motion by hino](https://www.nicovideo.jp/watch/sm13147122) and [camera](https://www.nicovideo.jp/watch/sm19168559) adapted by Takahiro. Follow the asset authors’ terms. No external assets are bundled.

```sh
node tests/mmd-integration.mjs /path/to/samples /path/to/wavefile_v2.vmd /path/to/wavefile_camera.vmd --full
```

Omit `--full` for a 150-frame check. This checks numeric tracks, mesh binding, physics on/off, pose and reopened project data. It does not compare rendered pixels. The second PMX sample in the same folder exercises SPH and SPA import. Run `node tests/toon-browser.mjs http://127.0.0.1:8767` against a running workbench for WebGL pixel comparisons on a sphere.

## Paint across the model and its texture

In the Material workspace, select a model part and a paint layer. Choose 2D texture painting (二维材质绘制) in the viewport toolbar or search for it with F3. The texture opens beside the model. Both views share the active material, layer and mask target. Click a mask thumbnail to paint the mask in either view. Click the layer thumbnail to return to color. Undo removes one stroke at a time.

- Right-click in brush mode for presets and recent colors. Use `[` and `]` to resize the brush. Hold Ctrl and drag with the right mouse button horizontally for size or vertically for hardness.
- Hold Shift for fine control while dragging a number or adjusting the brush. Enter confirms and Esc cancels. The status bar shows shortcuts for the current tool.
- Right-click a numeric field to copy, paste or favorite it. Paste checks the allowed range and step. The favorites submenu jumps to fields available in the current layout. Favorites are stored locally. A reset arrow appears when a field with a defined default changes.

## Customize the workbench

- Hover over an editor and press F1 or click the question mark in the status bar for contextual help. Preferences → Shortcuts lists both sides of a conflict. Click an action to edit it. Separate workspaces may reuse the same key.
- Right-click an area header to move it to the bottom, collapse header tools or hide the left toolbar where available. Restore area display resets that area only. Display choices stay on this device.
- Star commands in F3 search. Press Q to open favorites and use Alt with the up or down arrow to reorder them.
- Use the section list in the properties or material properties header to jump to a section or collapse all. Longer lists include a search box.
- Select → Select by name shows how many visible objects match. Enter applies the selection. Esc or clicking outside cancels. Resource name and category edits also dismiss on an outside click.
- Drag an image from the library over the model. The hint identifies a valid decal target, a required texture set change or an empty area. Esc cancels the drag.

## Manage local projects

Open **File → Open Project** and search by name or ID. Each row shows the size of the local project folder. Use the folder icon to reveal it or the pen icon to rename a closed project. **File → Project Details** also opens the current project's folder.

Select one or more checkboxes and choose **Move to Trash**. Check each name, ID, revision and size before confirming. Switch away from the project in every window first. Renaming preserves unsaved drafts. Moving the folder to the system trash includes drafts and history and leaves external `.arcd` files and shared model caches in place. To recover a folder, restore it to its original location from the system trash.

**Clear Recent** only clears the list. The projects remain available in **Open Project**.
