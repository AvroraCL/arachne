#!/bin/sh
set -eu

self=$(readlink -f "$0")
dir=$(dirname "$self")

# These switches are hints only. A per-application policy may still allow
# namespaces. Let Chromium make the final decision with its sandbox enabled.
restricted() {
  [ -r "$1" ] && [ "$(cat "$1")" = "$2" ]
}
if restricted /proc/sys/kernel/apparmor_restrict_unprivileged_userns 1 ||
   restricted /proc/sys/kernel/unprivileged_userns_clone 0; then
  echo 'Arachne: this system restricts user namespaces. If the Electron sandbox cannot start, install the DEB or ask your administrator about a per-application policy.' >&2
fi

exec "$dir/arachne-desktop.bin" "$@"
