#!/usr/bin/env bash
# Run from workbench/console under Xvfb or in a graphical session, before DEB installation.
set -euo pipefail
[[ $EUID != 0 ]]
version=$(node --input-type=module -e "import {APP_VERSION} from './public/app-version.mjs'; console.log(APP_VERSION)")
name="Arachne-$version-linux-x64"
tmp=$(mktemp -d "${RUNNER_TEMP:-/tmp}/arachne-portable.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/portable bundle"
(
  cd "${ARACHNE_PACKAGE_OUTPUT_DIR:-release}"
  grep -Eq "^[0-9a-f]{64}  " "$name.tar.gz.sha256"
  [[ $(cut -c67- "$name.tar.gz.sha256") == "$name.tar.gz" ]]
  sha256sum -c "$name.tar.gz.sha256"
  tar --no-same-owner -xzf "$name.tar.gz" -C "$tmp/portable bundle"
)
root="$tmp/portable bundle/$name"
[[ $(readlink "$root/arachne") == resources/workspace/workbench/console/arachne ]]
[[ -x "$root/arachne" && -x "$root/arachne-desktop" && -x "$root/arachne-desktop.bin" ]]
[[ ! -e "$root/chrome-sandbox" && ! -L "$root/chrome-sandbox" ]]
[[ -z $(find "$root" -type f -perm /6000 -print -quit) ]]
echo 'PASS portable archive extraction, CLI link and no privileged binaries'

# Verify optional per-user desktop entry registration and removal without
# altering existing default application associations.
data_home="$tmp/xdg-data"
mkdir -p "$data_home/applications"
mimeapps="$data_home/applications/mimeapps.list"
printf '[Default Applications]\napplication/x-arachne-project=existing.desktop\n' > "$mimeapps"
before_mimeapps=$(cat "$mimeapps")
XDG_DATA_HOME="$data_home" "$root/install-desktop-entry.sh"
desktop_file="$data_home/applications/com.arachne.Workbench.desktop"
icon_file="$data_home/icons/hicolor/512x512/apps/com.arachne.Workbench.png"
mime_file="$data_home/mime/packages/com.arachne.Workbench.xml"
[[ -f "$desktop_file" && -f "$icon_file" && -f "$mime_file" ]]
desktop-file-validate "$desktop_file"
grep -Fx "Exec=\"$root/arachne-desktop\" %f" "$desktop_file"
[[ $(cat "$mimeapps") == "$before_mimeapps" ]]
XDG_DATA_HOME="$data_home" "$root/uninstall-desktop-entry.sh"
XDG_DATA_HOME="$data_home" "$root/uninstall-desktop-entry.sh"
[[ ! -e "$desktop_file" && ! -e "$icon_file" && ! -e "$mime_file" ]]
[[ $(cat "$mimeapps") == "$before_mimeapps" ]]
echo 'PASS portable per-user desktop entry install, validation and idempotent uninstall'

unset CHROME_DEVEL_SANDBOX
for key in apparmor_restrict_unprivileged_userns unprivileged_userns_clone; do
  if [[ -r /proc/sys/kernel/$key ]]; then echo "$key=$(cat "/proc/sys/kernel/$key")"; fi
done
DEBUG=pw:browser node tests/linux-desktop-integration.mjs --portable "$root/arachne-desktop"
echo 'PASS portable desktop under the default host policy'
