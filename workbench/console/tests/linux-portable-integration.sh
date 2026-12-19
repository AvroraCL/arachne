#!/usr/bin/env bash
# Run from workbench/console under Xvfb or in a graphical session, before DEB installation.
set -euo pipefail
[[ $EUID != 0 ]]
version=$(node --input-type=module -e "import {APP_VERSION} from './public/app-version.mjs'; console.log(APP_VERSION)")
name="Arachne-$version-linux-x64"
tmp=$(mktemp -d "${RUNNER_TEMP:-/tmp}/arachne-portable.XXXXXXXX")
policy="$tmp/arachne-ci"
loaded=false
cleanup() {
  if $loaded; then sudo -n apparmor_parser -R "$policy"; fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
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
[[ -f "$root/chrome-sandbox" && ! -u "$root/chrome-sandbox" && ! -g "$root/chrome-sandbox" ]]
echo 'PASS portable archive extraction, CLI link and helper permissions'

verify() {
  DEBUG=pw:browser node tests/linux-desktop-integration.mjs --portable "$root/arachne-desktop"
}
if verify 2>&1 | tee "$tmp/default.log"; then
  echo 'PASS portable desktop under the default host policy'
  exit 0
fi

# Local verification always reports the original failure. Only an explicitly
# requested comparison on a disposable GitHub VM may load a per-binary rule.
[[ ${1:-} == --compare-apparmor && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
[[ $(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns) == 1 ]]
grep -Eq 'SUID sandbox helper|No usable sandbox|Failed to move to new namespace|zygote_host_impl_linux' "$tmp/default.log"
[[ $root =~ ^[a-zA-Z0-9./_\ -]+$ ]]
echo '::warning::Default portable startup blocked by sandbox policy. Testing the same binary with a temporary AppArmor userns profile.'
echo 'Default portable startup **failed**. The second check uses an application-specific AppArmor profile.' >> "$GITHUB_STEP_SUMMARY"
cat > "$policy" <<EOF
abi <abi/4.0>,
profile arachne-ci-$$ "$root/arachne-desktop.bin" flags=(unconfined) {
  userns,
}
EOF
sudo -n apparmor_parser -a "$policy"
loaded=true
verify
echo 'PASS portable desktop with application-specific AppArmor profile'
echo 'Portable startup with an application-specific AppArmor profile **passed**.' >> "$GITHUB_STEP_SUMMARY"
