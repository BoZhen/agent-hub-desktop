#!/usr/bin/env bash
# The desktop checkout contains only the reviewed backend sources and licenses.
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
back=$1
work=$2
cd "$here"
mkdir -p "$back"/{terminal,files,scripts} "$work"
node "$here/packaging/sources.cjs" stage "$back"
cp "$here"/backend/{runner,integration}.py "$back/"
patch --batch --fuzz=0 -s -p1 -d "$back/terminal" < "$here/packaging/terminal-contrast.patch"
cp "$here/packaging/xterm-LICENSE" "$back/terminal/"
# The standalone web file manager refers to CDN assets. Serve matching,
# integrity-locked copies locally in the desktop build, including offline.
cp "$here"/assets/{package,package-lock}.json "$work/"
npm ci --prefix "$work" --ignore-scripts --prefer-offline --no-audit --no-fund --silent
vendor="$back/files/vendor"
mkdir -p "$vendor"
cp "$work/node_modules/@highlightjs/cdn-assets/"{highlight.min.js,styles/github.min.css,styles/github-dark.min.css} "$vendor/"
cp "$work/node_modules/@highlightjs/cdn-assets/LICENSE" "$vendor/highlight-LICENSE"
cp "$work/node_modules/marked/marked.min.js" "$vendor/"
cp "$work/node_modules/marked/LICENSE.md" "$vendor/marked-LICENSE.md"
sed -i -e 's|https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.9.0/build/styles/github.min.css|/vendor/github.min.css|g' \
       -e 's|https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.9.0/build/highlight.min.js|/vendor/highlight.min.js|g' \
       -e 's|https://cdn.jsdelivr.net/npm/marked@11.1.1/marked.min.js|/vendor/marked.min.js|g' "$back/files/web_file_manager.py"
