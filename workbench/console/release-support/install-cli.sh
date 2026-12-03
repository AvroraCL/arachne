#!/bin/sh
# Run explicitly after moving the application to its final location.
set -eu
app=${1:-/Applications/阿拉克涅.app}
source="$app/Contents/Resources/workspace/workbench/console/arachne"
[ -x "$source" ] || { echo "找不到命令：$source" >&2; exit 1; }
source="$(cd "$(dirname "$source")" && pwd -P)/arachne"
dest="$HOME/.local/bin/arachne"
mkdir -p "$(dirname "$dest")"
if [ -L "$dest" ] && [ "$(readlink "$dest")" = "$source" ]; then :
else ln -s "$source" "$dest"
fi
printf '命令已安装到 %s\n' "$dest"
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) echo '请将 export PATH="$HOME/.local/bin:$PATH" 加入 shell 配置。';; esac
