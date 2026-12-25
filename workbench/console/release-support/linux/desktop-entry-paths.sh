# Sourced by both portable desktop entry scripts.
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

# Only replace files installed by this portable installer and still unchanged.
receipt="$data_home/.$app_id.portable"
fingerprints() {
  cksum < "$1"
  cksum < "$2"
  cksum < "$3"
}

for file in "$receipt" "$desktop_dst" "$icon_dst" "$mime_dst"; do
  if [ -L "$file" ] || { [ -e "$file" ] && [ ! -f "$file" ]; }; then
    echo "Arachne: refusing to change non-regular file: $file" >&2
    exit 1
  fi
done
if [ -f "$receipt" ]; then
  if [ ! -f "$desktop_dst" ] || [ ! -f "$icon_dst" ] || [ ! -f "$mime_dst" ] ||
      [ "$(cat "$receipt")" != "$(fingerprints "$desktop_dst" "$icon_dst" "$mime_dst")" ]; then
    echo "Arachne: desktop integration files have changed. Leaving them untouched." >&2
    exit 1
  fi
elif [ -e "$desktop_dst" ] || [ -e "$icon_dst" ] || [ -e "$mime_dst" ]; then
  echo "Arachne: existing desktop integration belongs to another installation. Leaving it untouched." >&2
  exit 1
fi
