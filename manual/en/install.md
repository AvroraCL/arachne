# Install and open a project

Start with a sample to learn how to open, edit and save a project. Modeling, painting and rendering run locally.

Try [recoloring and rendering M-01](first.html) after installation.

## Download the desktop app

Using 0.4.0? Export a backup of important projects, then open **Settings → Update Center** to install 0.5.0. Rolling back the app keeps project edits.

{{downloads}}

Both Windows builds are unsigned. The Mac build is locally signed and has no Apple notarization. Use the repository release page and check the platform, file name and checksum before opening a download.

## Install and launch

- **Windows installer**　Run the installer and launch Arachne from Start.
- **Windows portable**　Extract the entire ZIP. Open `Arachne.exe` from the extracted folder and keep its companion files together.
- **Mac**　Extract the ZIP and drag 阿拉克涅 into Applications. Requires Apple Silicon and macOS 14 or later.

Under Settings → Interface → Splash image, choose the default poster, M-01 or a local picture and save your settings. Local PNG, JPEG and WebP files up to 24 MiB are center-cropped to 2∶1 and stored on this device only.

## Open your first project

1. Download [M-01](assets/M-01.arcd). Choose Open Project File (打开工程文件) on the start screen or under File (文件).
2. Select `M-01.arcd` and switch to Modeling (建模). Search for 摄像机 in the outliner on the right. You should see six cameras.
3. Double-click 俯视 · 检修盖丝印 to inspect the M-01 lettering. Continue with the [M-01 paint tutorial](m01.html).

![M-01 with viewport, material nodes and the outliner on the right.](assets/studio.jpg)

## Save and transfer

`Ctrl / ⌘ + S` saves to a local project. Check its revision and last save time in 文件 → 工程详情. To resume, find it by name in 文件 → 打开工程.

Opening an archive creates an independent copy. To work on a second computer, use 文件 → 导出工程文件 (.arcd) and transfer the new file. Your original download stays unchanged.

## Update center

Signed-feed desktop builds expose **Settings → Update Center**. Source workbenches use Git. Version 0.1.0 needs a one-time manual installation of a desktop build with a pinned update key. Keep your old installer.

- The default is manual checks on Stable. Choose Preview, daily checks or automatic downloads. Apply the policy separately. Locking cancels a pending switch.
- Review the notes and download sizes. Keep working during transfers. Retry after disconnection to resume. No downloader stays running after exit.
- Save, quit and reopen to switch. A failed startup attempts to restore the previous environment. Rollback schedules the prior build and locks it after restart.
- Set HTTPS mirror directories, switch retained versions or clean the download cache under Sources. Import a matching `.arcupdate` offline. Obtain a fresh official copy if verification fails.
- Choose the full workbench if range requests fail. Shell and bundled browser changes require a complete desktop installer.

## Project compatibility

Projects with embedded animation audio use asset schema 3. Open them in the version that saved them if an older reader cannot load the media. To omit audio for an older reader, switch all tracks to local storage, save a separate copy and supply the sound files separately.

Selecting a file displays a read-only summary and, where available, a model thumbnail without painted materials. Open an upgraded copy to create a local project. The original file is preserved. Export a separate `.arcd` and keep the matching application before editing across versions.

- Formats v1 and v2 open after validation. Older files may lack environment metadata. Some delivery archives require an existing registered model.
- For newer formats or unsupported fields, only readable metadata is available. Use the corresponding application.
- Switching versions does not undo edits. Compatible builds share the local project library. Retaining an older build does not back up your projects.

## Updating on slow networks

Update Center shows transfer speed, estimated time remaining and retries. Downloads continue while data is arriving. If the connection drops, the updater retries automatically and prefers an available alternative source. Choose Pause to stop a transfer or a retry.

If retries run out, keep the download cache and resume when online. After restarting the app, check for updates and select the same version again. The 0.3.2 client still uses the earlier downloader. Select the incremental download again to resume after a timeout.
