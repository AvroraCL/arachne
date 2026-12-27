# Check the first five seconds of an MMD import

Choose a motion with a turn or a raised arm. Two short imports with the same inputs help separate model, motion and physics problems.

## Gather the files

| File | Used for | Check |
| --- | --- | --- |
| PMX | Mesh, bones and materials | Keep the original texture directory |
| PNG, JPEG, BMP, TGA | Color and toon ramps | Select all referenced images |
| SPH, SPA | Sphere maps | Multiply and add respectively |
| VMD or VPD | Motion or pose | A pose is enough for a still check |
| Camera VMD | Separate camera track | Overrides the motion file's camera |

## Start with physics off

1. Enable the MMD extension in [Settings](plugins.html). Choose File → Import Model → MMD (PMX).
2. Select the model, textures and motion. Leave the separate camera empty, enter 150 frames, turn off physics baking and create the project.
3. Review missing or ambiguous texture names, then unmatched bones with motion. Empty tracks contain no translation or rotation and are counted separately.

Source frame 0 maps to project frame 1. At 30 fps compare shoulders, wrists, knees and feet at frames 1, 76 and 150. If parts already intersect, inspect the rig and weights first.

## Bring back physics and camera motion

For the second import enable physics, keep the motion and add the camera VMD. Bullet bakes rigid bodies, collision groups and joints from the model. Compare hair and clothing at the same frames from the same angle. For hands disappearing in close-ups, press `N` and check automatic clipping.

## Check the look before importing the full motion

Adjust face shadows and outlines in Animation Properties → Toon. Choose real-time materials for the same look in the export. GPU path tracing uses the underlying materials. Once satisfied, import again with the frame limit blank.

The original audio travels with the project by default. Clear 配乐随工程保存 for a local reference track, then relink it on other devices. Lip sync requires expression keys. SDEF and QDEF use approximate skinning. Material and UV morphs are unsupported. See [import options](workspace.html#s10) and [toon shading](workspace.html#s11).
