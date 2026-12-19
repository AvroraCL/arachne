#!/bin/sh
set -eu

self=$(readlink -f "$0")
dir=$(dirname "$self")

# Ubuntu may require the system Chromium sandbox when user namespaces
# are restricted. Never copy, elevate or modify a helper in the archive.
# An empty CHROME_DEVEL_SANDBOX would disable Chromium's setuid sandbox.
unset CHROME_DEVEL_SANDBOX
trusted_helper() {
  [ -f "$1" ] && [ -x "$1" ] && [ ! -L "$1" ] || return 1
  [ "$(/usr/bin/stat -c '%u:%g:%a' "$1")" = 0:0:4755 ] || return 1
  parent=${1%/*}
  while [ -n "$parent" ]; do
    [ -d "$parent" ] && [ ! -L "$parent" ] || return 1
    case $(/usr/bin/stat -c '%u:%a' "$parent") in
      0:7[15][15]) ;;
      *) return 1 ;;
    esac
    parent=${parent%/*}
  done
}
for helper in /opt/google/chrome/chrome-sandbox /usr/lib/chromium/chrome-sandbox /usr/lib/chromium-browser/chrome-sandbox; do
  if trusted_helper "$helper"; then
    export CHROME_DEVEL_SANDBOX="$helper"
    break
  fi
done

# Prefer Electron when it can create a sandbox. On a restricted Ubuntu
# desktop, use the installed browser's own sandbox and the bundled service.
restricted() {
  [ -r "$1" ] && [ "$(cat "$1")" = "$2" ]
}
if [ -z "${CHROME_DEVEL_SANDBOX:-}" ] && {
  restricted /proc/sys/kernel/apparmor_restrict_unprivileged_userns 1 ||
  restricted /proc/sys/kernel/unprivileged_userns_clone 0
}; then
  for browser in /usr/bin/google-chrome-stable /usr/bin/google-chrome /snap/bin/firefox /usr/bin/firefox /snap/bin/chromium /usr/bin/chromium /usr/bin/chromium-browser; do
    if [ -x "$browser" ]; then
      if [ "${1:-}" = --print-launch-mode ]; then echo "$browser"; exit 0; fi
      echo "Arachne: using the local workbench in $browser (restricted user namespaces)." >&2
      exec "$dir/resources/runtime/node/bin/node" "$dir/resources/app/portable-browser.mjs" "$browser" "$@"
    fi
  done
  echo 'Arachne: no system browser found. Trying Electron. If blocked, use the DEB package.' >&2
fi

if [ "${1:-}" = --print-launch-mode ]; then echo electron; exit 0; fi
exec "$dir/arachne-desktop.bin" "$@"
