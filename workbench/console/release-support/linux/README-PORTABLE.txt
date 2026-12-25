Arachne Portable for Linux x64
===============================

Quick start (no installation or root required)
--------------------------------------------
  ./arachne-desktop          Launch the desktop workbench
  ./arachne --version        Run the command-line tool

You can run Arachne directly from the extracted folder without running any
install script. Project data and settings are stored under your XDG user
directories (~/.local/share/arachne by default).

Optional desktop integration (per-user, no root)
------------------------------------------------
To add Arachne to your application menu, install its icon, and register the
*.arcd MIME type under ${XDG_DATA_HOME:-~/.local/share}:

  ./install-desktop-entry.sh

This script does NOT override any existing default application choices.
To remove those files later (also without touching default associations):

  ./uninstall-desktop-entry.sh

If you move the extracted folder, re-run ./install-desktop-entry.sh so the
launcher path in the .desktop file is updated. The installer keeps a record
of the three installed files in the XDG data directory. Both scripts stop if
they find unrelated files with the same names or local edits. Back up those
files and resolve the conflict before retrying.

System requirements & runtime libraries
---------------------------------------
The portable archive is built for Linux x86_64 with glibc compatible with the
build host (Ubuntu 24.04 or newer). Most desktop distributions already provide
these libraries; if a library is missing, install the matching package for your
distribution:

  - Core desktop / Electron: GTK 3, libgbm1, libasound2, libnss3, libcups2
  - 3D rendering: libvulkan1 (and a working Vulkan/OpenGL driver)
  - Optional desktop integration tools: desktop-file-utils, shared-mime-info,
    xdg-utils

Restricted user namespaces (e.g. Ubuntu 24.04+)
-----------------------------------------------
The portable archive never ships a setuid chrome-sandbox binary and never
disables Electron's sandbox automatically. On systems where unprivileged user
namespaces are restricted (kernel.apparmor_restrict_unprivileged_userns=1 or
kernel.unprivileged_userns_clone=0):

  1. If a trusted system chrome-sandbox helper is installed, it is reused.
  2. Otherwise, the launcher automatically falls back to opening the local
     workbench in an installed system browser (Chrome, Firefox, or Chromium)
     so rendering continues to run inside that browser's own sandbox.
  3. If no system browser is available, install the .deb package for full
     integrated Electron sandboxing or ask your administrator about a
     per-application user-namespace policy.
