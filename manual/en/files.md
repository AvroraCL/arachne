# Projects, files and backups

Continue work locally, pass a project to a colleague or send a finished asset to a client. Try this with a practice copy of M-01.

## Which Open command do I need?

| What you have | Command | Check |
| --- | --- | --- |
| Local project | File → Open Project | Search by name or project ID |
| Downloaded `.arcd` | Open Project File | Preview and open a separate copy |
| GLB, glTF or OBJ | Import Model | Check textures, slots and UVs |
| PNG or JPEG | File → Import Image | Inspect in Drawing |
| Editable layers for a colleague | Export Project File | Send the newly exported `.arcd` |

## Import a model

Start with a self-contained GLB when available. For glTF include the BIN and images. For OBJ check whether the material file and textures came with the model. Inspect three things before painting.

1. Select a familiar part in the outliner and press `F`. Confirm scale and orientation.
2. Switch texture sets in Material and inspect the colors and assignments. Choose to retain source textures during import if the original finish matters.
3. Open the UV editor and enable selection sync. If both sides share an island, one stroke can show up on both sides.

## Branch before experimenting

Use File → Save Project As to create `M01-blue`. Make larger edits there. Save locally with `Ctrl / ⌘ + S` and check the name, revision and save time in Project Details.

Save Project As verifies the shared model and projection files. If a registered file has changed, restore it from a backup. If another window edits the project during the copy, check the latest revision and retry. Neither error leaves a partial project in the list.

For another computer, export an archive separately. Verify the model, materials and cameras on the destination before cleaning up. Keep originals of local resources such as audio and check their links after moving.

## Sort duplicates and free space

![The current project is highlighted. The size and the folder, rename and trash controls are at the right.](assets/guide-files.jpg)

Rename the copy you plan to keep. Select obsolete copies and choose Move to Trash. Compare full IDs, revisions and sizes in the confirmation dialog. Switch away from the project and close any other window using it.

Clearing the recent list or removing an entry only changes the list. Moving a project to the system trash also moves its drafts and history. External archives and shared model caches remain.

## Recover the right thing

- For an empty recent list, open the project picker. For a trashed project, restore its directory to the original location from the system trash and reopen the picker.
- For a changed model, base image or historical projection, open Settings → Save & Recovery, choose the current project, draft or previous version and click Check Model. If a model warning appears in the viewport, select Open Save & Recovery there. This searches local GLB registrations and projection history on demand. Once every damaged file matches its original checksum, click Recover a Copy to create an independent copy and leave the original untouched. If files are missing, open an older `.arcd` archive with the same model revision, then return to the damaged project and check again. With exact matches, the recovered copy keeps layers added after that backup.
- If an old download lacks your changes, open the local project, check its date and export a fresh archive.
- If an older app cannot read a newer project, keep the archive and open it in the version that saved it. App rollback only changes the runtime. [Check compatibility](install.html#s6)

## Link assets from another project

Choose File → Link project assets in the destination project. Pick a local GLB project and a model, collection or material. Geometry keeps its source placement and GLB base materials. To reuse painted layers, link a material separately. Confirming replaces the destination texture set’s layers and nodes.

Reopen the panel and refresh to pull changes. The saved copy works offline. Make local keeps that copy and breaks the link.

Choose Local Overrides to assign a local material to a linked model or collection. Embedded GLB skins, morphs and animations travel with the mesh. Project object, bone and shape keys sync at matching frame rates. Keep Local Animation protects edited keys. If source membership, bound topology or local geometry conflicts with an update, the workbench keeps the existing copy. For cross-collection dependencies link the whole model. Cameras, audio and drivers stay local.

For a linked material, check the base color, channel values, layers or node graph you want to keep locally. Apply and Refresh updates the remaining fields. Uncheck a field and refresh to restore its source value. UDIM tiles and masks follow the source unless kept locally. Bake document-dependent materials before linking.

## Inspect project dependencies

Choose File → Project Dependencies and search for an object, material, texture or animation. Follow a reference or a user in the right pane. Use Back to return. For example, search for Porcelain in M-01 to see its masks and the objects sharing this material.

Missing references lists targets absent from the project records. Use delivery checks to verify that the actual image files can be read.
