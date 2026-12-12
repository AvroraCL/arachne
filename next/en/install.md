# Install and open a project

Start with a sample to learn how to open, edit and save a project. Modeling, painting and rendering run locally.

## Download the desktop app

[Download 0.1.0](https://github.com/AvroraCL/arachne/releases/tag/v0.1.0)

Both Windows builds are unsigned. The Mac build is locally signed and has no Apple notarization. Use the repository release page and check the platform, file name and checksum before opening a download.

## Install and launch

- **Windows installer**　Run the installer and launch Arachne from Start.
- **Windows portable**　Extract the entire ZIP. Open `Arachne.exe` from the extracted folder and keep its companion files together.
- **Mac**　Extract the ZIP and drag 阿拉克涅 into Applications. Requires Apple Silicon and macOS 14 or later.

## Open your first project

1. Download [M-01](../../assets/M-01.arcd). Choose Open Project File (打开工程文件) on the start screen or under File (文件).
2. Select `M-01.arcd` and switch to Modeling (建模). Search for 摄像机 in the outliner on the right. You should see six cameras.
3. Double-click 俯视 · 检修盖丝印 to inspect the M-01 lettering. Continue with the [M-01 paint tutorial](m01.md).

![M-01 with viewport, material nodes and the outliner on the right.](../../assets/studio.jpg)

## Save and transfer

`Ctrl / ⌘ + S` saves to a local project. Check its revision and last save time in 文件 → 工程详情. To resume, find it by name in 文件 → 打开工程.

Opening an archive creates an independent copy. To work on a second computer, use 文件 → 导出工程文件 (.arcd) and transfer the new file. Your original download stays unchanged.
