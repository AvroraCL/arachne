#!/bin/sh
set -eu

# Install per-user desktop entry, icon and MIME definition for the portable build.
# Leaves existing default application associations untouched and never requires root.
self=$(readlink -f "$0")
dir=$(dirname "$self")
launcher="$dir/arachne-desktop"
icon_src="$dir/resources/app/arachne.png"
desktop_tpl="$dir/resources/linux/com.arachne.Workbench.desktop"
mime_src="$dir/resources/linux/com.arachne.Workbench.xml"

for file in "$launcher" "$icon_src" "$desktop_tpl" "$mime_src"; do
  if [ ! -f "$file" ]; then
    echo "Arachne: missing required file: $file" >&2
    exit 1
  fi
done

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
icon_dir="$data_home/icons/hicolor/512x512/apps"
mime_dir="$data_home/mime/packages"
desktop_dst="$apps_dir/$app_id.desktop"
icon_dst="$icon_dir/$app_id.png"
mime_dst="$mime_dir/$app_id.xml"

mkdir -p "$apps_dir" "$icon_dir" "$mime_dir"

# Escape the executable path for the Desktop Entry Exec key:
# double '%' for field-code escaping, and escape characters special in double quotes.
# Pass via ENVIRON so awk does not unescape backslashes like -v does.
escaped=$(printf '%s' "$launcher" | sed -e 's/%/%%/g' -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/`/\\`/g' -e 's/\$/\\$/g')
tmp_desktop=$(mktemp "$apps_dir/.$app_id.desktop.XXXXXX")
trap 'rm -f -- "$tmp_desktop"' EXIT
EXEC_LINE="Exec=\"$escaped\" %f" awk '
  /^Exec=/ { print ENVIRON["EXEC_LINE"]; next }
  { print }
' "$desktop_tpl" > "$tmp_desktop"
chmod 0644 "$tmp_desktop"

if command -v desktop-file-validate >/dev/null 2>&1; then
  desktop-file-validate "$tmp_desktop"
fi

cp -f "$icon_src" "$icon_dst"
cp -f "$mime_src" "$mime_dst"
mv -f "$tmp_desktop" "$desktop_dst"
trap - EXIT

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$apps_dir" >/dev/null 2>&1 || true
fi
if command -v update-mime-database >/dev/null 2>&1; then
  update-mime-database "$data_home/mime" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "$data_home/icons/hicolor" >/dev/null 2>&1 || true
fi

echo "Arachne desktop entry installed to $desktop_dst"
echo "Existing default application choices were not changed."
echo "To remove it later, run: $dir/uninstall-desktop-entry.sh"
