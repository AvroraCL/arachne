#!/bin/sh
set -eu

# Remove per-user desktop entry, icon and MIME definition installed by install-desktop-entry.sh.
# Leaves existing default application associations (mimeapps.list) untouched and never requires root.
dir=$(dirname "$(readlink -f "$0")")
. "$dir/resources/linux/desktop-entry-paths.sh"

[ -f "$receipt" ] || exit 0
rm -f -- "$desktop_dst" "$icon_dst" "$mime_dst" "$receipt"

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
