# Hand off a finished asset

Ask what the recipient will do next. Include an `.arcd` project if they need to change lettering, paint or nodes.

## Choose the deliverable

- **View the model** — Choose GLB in File → Export. Test at 1024 first. Use the smallest lettering to judge final resolution.
- **Use in a game engine** — Choose File → Export → Texture Output. Pick an engine preset or [configure PNG and DDS channels](materials.html#s19) for the target shader.
- **Continue painting tiles** — Select a channel in Texture Sets and export textures. One tile gives a PNG and several give a ZIP. GLB packs tiles into an atlas with fewer pixels available per tile.
- **Continue modeling in Blender** — GLB represents meshes with triangles; Arachne’s internal quad and polygon groups are not standard glTF editing topology, and other importers may read them as triangles. Vertex splits at UV, normal or material seams do not necessarily indicate a geometric crack. For paint-only work, retain the source `.blend` with its original topology and modifiers, export textures, and reconnect them to matching UVs and material slots. If UVs or geometry have changed, check the correspondence before replacing anything. Use the [Blender face group example](https://github.com/AvroraCL/arachne/tree/main/examples/blender/quad-roundtrip) to restore quads from matching triangle pairs with recorded groups, compatible corners and the same material. Keep the `.arcd` for further editing of layers and Arachne geometry.
- **Deliver images** — Use PNG or linear EXR for [stills](render.html#s3). Export a movie or silent PNG sequence from the [video editor](sequence.html#s3). For solid parts and dimensions see [CAD](cad.html).

After you reassign the last face using a material, Texture Sets marks its old material **Unassigned**. The editable project retains its layers and tiles. Delivery skips that set of maps. To use it again, select an object or face in Modeling, choose **Assign Material → Existing Material**, select the original name and generate a new 4K preview.

## Match the texture channels

Look in `presets/` for packed maps and `textures/` for source channels. Unreal ORM stores occlusion in red, roughness in green and metalness in blue. The Unreal preset uses DirectX normals and Unity HDRP uses OpenGL normals.

Read base color as sRGB in the destination. Import normals as normal maps and roughness, metalness and occlusion as data. For inverted bumps check the green channel convention. Avoid flipping it twice.

## Reopen the exported result

1. Open the new file in the receiving application and change the light angle. Inspect silhouettes, transparency and highlights. A uniform material may only need a color factor. A local stripe still needs a texture.
2. Read markings on both sides and inspect seams near and far. For broken letters [check UVs and markings](inspection.html). For distant flicker check [mipmaps](materials.html#s22).
3. Keep the project, delivery files and a reference image together. Record the preset and retain the previous version until acceptance.

## Export GLB from the CLI

[Inspect the project](cli.html#s2) first. Replace `PROJECT_ID` and `REVISION` and choose a fresh filename for each version.

{{glb}}

Check `revision`, `output` and `bytes` in the result. Use `sha256` to compare files across machines. Read the project again if there is a revision conflict.
