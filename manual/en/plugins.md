# Install and manage extensions

Open Settings → Extensions. The status button shows the current state. Click Disabled to change it to Enabled, then return to the appropriate workspace.

## Find the right extension

- Enable video editing to assemble shots, add a title or export a cover. See [video sequences](sequence.html#s2).
- For PMX, VMD and VPD, enable [MMD motion and model import](mmd.html).
- For broken lettering, [scan the model](inspection.html) with the War Thunder skin exporter. Add Serial OCR for difficult fonts.
- See [neural reconstruction](render.html#s6) to adjust reconstruction for ocean and hull materials separately.
- For engineering parts, install [CAD Bridge](cad.html) separately.

## Install and review

1. Use Install to restore a bundled component. Download retrieves a component over the network. For a local `.arcplugin` package choose Install AEP.
2. For a package address, paste the author's HTTPS download link or `github:owner/repo/file` and select Install URL. Extract the distribution as instructed. Repository source archives are separate from installable packages.
3. Review the source, version, requirements and permissions. Approve installation and check the enabled state. Review changes in signer or permissions. Discard the package if its origin is unclear.

## Why native code needs separate trust

A native program can access files and the network with your account's permissions. Only trust a version you have verified. Use preview when available to inspect the project and [save a copy](files.html) before running changes.

## When a command is missing

Read compatibility warnings, then check the workspace, project type and selection. Compositions need the video component. CAD commands appear in the 3D viewport sidebar. To isolate conflicts, disable recent additions one at a time and record versions and errors.

Use the backup and reset action only for damaged extension records. It archives records and packages and restores bundled components. Reinstall and approve third-party packages afterward. See [calling extensions](cli.html#s16) for CLI use.
