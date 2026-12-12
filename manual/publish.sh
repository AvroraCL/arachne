#!/bin/sh
# Run from a clean checkout after pushing main. Only generated assets go live.
set -eu
cd "$(dirname "$0")"
if [ "$(git branch --show-current)" != main ] || [ -n "$(git status --porcelain)" ]; then
    echo "Publish from a clean main checkout." >&2
    exit 1
fi
head=$(git rev-parse HEAD)
remote=$(git ls-remote --exit-code origin refs/heads/main | cut -f1)
if [ "$head" != "$remote" ]; then
    echo "Sync main with origin before publishing." >&2
    exit 1
fi
cargo run --locked
python3 verify.py
previous=$(git ls-remote origin refs/heads/gh-pages | cut -f1)
if [ -n "$previous" ]; then
    git fetch origin refs/heads/gh-pages
fi
# Keep the normal index and workspace untouched. No forced updates.
tmp=$(mktemp -d)
trap 'rm -f "$tmp/site-index" "$tmp/site-index.lock"; rmdir "$tmp"' EXIT
export GIT_DIR=$(git rev-parse --absolute-git-dir)
export GIT_INDEX_FILE="$tmp/site-index"
export GIT_WORK_TREE="$PWD/public"
cd public
git add -f -- .
tree=$(git write-tree)
set --
if [ -n "$previous" ]; then
    if [ "$tree" = "$(git rev-parse "$previous^{tree}")" ]; then
        echo "Already up to date."
        exit 0
    fi
    set -- -p "$previous"
fi
commit=$(git commit-tree "$tree" "$@" -m "Publish Arachne manual from $head")
git push origin "$commit:refs/heads/gh-pages"
