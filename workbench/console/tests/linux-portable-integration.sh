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

unset CHROME_DEVEL_SANDBOX
for key in apparmor_restrict_unprivileged_userns unprivileged_userns_clone; do
  if [[ -r /proc/sys/kernel/$key ]]; then echo "$key=$(cat "/proc/sys/kernel/$key")"; fi
done
DEBUG=pw:browser node tests/linux-desktop-integration.mjs --portable "$root/arachne-desktop"
echo 'PASS portable desktop under the default host policy'
