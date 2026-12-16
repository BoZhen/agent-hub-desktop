#!/usr/bin/env bash
# Cross-build the Apple silicon release on the same Linux workstation as the Debian build.
set -euo pipefail
umask 022
here=$(cd "$(dirname "$0")" && pwd)
cd "$here"
mkdir -p "$here/dist"
work=$(mktemp -d "$here/dist/.mac.XXXXXXXX")
trap 'node -e "require(\"fs\").rmSync(process.argv[1],{recursive:true,force:true})" "$work"' EXIT
export DMG_PYTHON="${DMG_PYTHON:-$(command -v python)}"
cache="${XDG_CACHE_HOME:-$HOME/.cache}"
electron=electron-v44.9.3-darwin-arm64.zip
archive="${ELECTRON_ZIP:-}"
if [[ -z "$archive" ]]; then
  for path in "$cache"/electron/*/"$electron"; do
    if [[ -f "$path" ]]; then archive="$path"; break; fi
  done
fi
if [[ -z "$archive" ]]; then
  archive="$cache/agent-hub-desktop/$electron"
  mkdir -p "$(dirname "$archive")"
  [[ -f "$archive" ]] || curl --retry 3 -fsSL -o "$archive" "https://github.com/electron/electron/releases/download/v44.9.3/$electron"
fi
printf '%s  %s\n' 4af51382278d00291dfcda265eddd9bab6e98cebb09f46aadc8438bf606de162 "$archive" | sha256sum -c -
mkdir -p "$work"/{electron,backend,app}
ln -s "$(realpath "$archive")" "$work/electron/$electron"
echo '1/3  Packaging the Hub and its companion services'
bash "$here/packaging/stage-app.sh" "$work/app"
convert -background none -size 512x512 backend/upstream/hub/src/agent_hub/web/static/icon.svg -resize 256x256 -strip PNG32:"$work/app/icon.png"
bash "$here/packaging/stage-backend.sh" "$work/backend" "$work/assets"
echo '2/3  Preparing macOS Python and tmux'
"$DMG_PYTHON" "$here/mac/prepare.py" "$work/backend" arm64
echo '3/3  Creating macOS application'
npm ci --prefix "$here/mac" --ignore-scripts --prefer-offline --no-audit --no-fund --silent
node "$here/mac/package.cjs" "$work" "$work/electron"
version=$(node -p "require('./app/package.json').version")
cd "$here/dist"
files=("agent-hub-desktop-$version-mac-arm64.dmg")
sha256sum "${files[0]}" > "${files[0]}.sha256"
if [[ -f "agent-hub-desktop_${version}_amd64.deb" ]]; then files+=("agent-hub-desktop_${version}_amd64.deb"); fi
sha256sum "${files[@]}" > SHA256SUMS
cat SHA256SUMS
