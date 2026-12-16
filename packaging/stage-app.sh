#!/usr/bin/env bash
# Never include local configuration or a development script by globbing app/.
set -euo pipefail
cd "$(dirname "$0")/../app"
files=(package.json backend.cjs main.cjs preload.cjs server.cjs updates.cjs desktop.css
       {login,server,setup,start,updates}.{html,js})
for file in "${files[@]}"; do
  [[ -f "$file" && ! -L "$file" ]] || { echo "Missing or linked app file: $file" >&2; exit 1; }
done
cp "${files[@]}" "$1/"
