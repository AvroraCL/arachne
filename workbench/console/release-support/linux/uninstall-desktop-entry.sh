#!/bin/sh
set -eu

# Remove per-user desktop entry, icon and MIME definition installed by install-desktop-entry.sh.
# Leaves existing default application associations (mimeapps.list) untouched and never requires root.
data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
case "$data_home" in
  /*) ;;
  *)
    echo "Arachne: XDG_DATA_HOME must be an absolute path: $data_home" >&2
    exit 1
    ;;
esac

app_id="com.arachne.Workbench"
apps_dir="$data_home/applications"
icon_dst="$data_home/icons/hicolor/512x512/apps/$app_id.png"
mime_dst="$data_home/mime/packages/$app_id.xml"
desktop_dst="$apps_dir/$app_id.desktop"

rm -f -- "$desktop_dst" "$icon_dst" "$mime_dst"

if command -v update-desktop-database >/dev/null 2>&1 && [ -d "$apps_dir" ]; then
  update-desktop-database "$apps_dir" >/dev/null 2>&1 || true
fi
if command -v update-mime-database >/dev/null 2>&1 && [ -d "$data_home/mime" ]; then
  update-mime-database "$data_home/mime" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1 && [ -d "$data_home/icons/hicolor" ]; then
  gtk-update-icon-cache -f -t "$data_home/icons/hicolor" >/dev/null 2>&1 || true
fi

echo "Arachne desktop entry removed from $data_home"
