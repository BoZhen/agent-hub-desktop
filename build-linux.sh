#!/usr/bin/env bash
# Build the standalone amd64 .deb without installing anything on the host.
set -euo pipefail
umask 022
here=$(cd "$(dirname "$0")" && pwd)

cd "$here"
[[ $(uname -sm) = "Linux x86_64" ]] || { echo 'Build on Linux x86-64.' >&2; exit 1; }
name=agent-hub-desktop
version=$(node -p "require('./app/package.json').version")
output="$here/dist"
mkdir -p "$output"
work=$(mktemp -d "$output/.stage.XXXXXXXX")
trap 'node -e "require(\"fs\").rmSync(process.argv[1],{recursive:true,force:true})" "$work"' EXIT
pkg="$work/package"
bundle="$pkg/opt/$name"
app="$bundle/resources/app"
back="$bundle/resources/backend"
py="$back/python"
site="$py/lib/python3.13/site-packages"
mkdir -p "$app" "$back"/{terminal,files,scripts,tmux,bin} "$py/bin" "$site" "$pkg/DEBIAN"

echo '1/4  Preparing Electron and desktop resources'
e=electron-v44.9.3-linux-x64.zip
cache="${XDG_CACHE_HOME:-$HOME/.cache}"
archive="${ELECTRON_ZIP:-}"
if [[ -z "$archive" ]]; then
  for f in "$cache"/electron/*/"$e"; do if [[ -f "$f" ]]; then archive=$f; break; fi; done
fi
if [[ -z "$archive" ]]; then
  archive="$cache/$name/$e"
  mkdir -p "$(dirname "$archive")"
  [[ -f "$archive" ]] || curl -fL --retry 2 -o "$archive" "https://github.com/electron/electron/releases/download/v44.9.3/$e"
fi
printf '%s  %s\n' 6e7fd2d450d442507b846ace4ae6e2bd17e1b1653e86a033b5231abfc23e6df4 "$archive" | sha256sum -c -
unzip -q "$archive" -d "$bundle"
mv "$bundle/electron" "$bundle/$name"
unlink "$bundle/resources/default_app.asar"
bash "$here/packaging/stage-app.sh" "$app"
icon="$here/backend/upstream/hub/src/agent_hub/web/static/icon.svg"
convert -background none -size 512x512 "$icon" -resize 256x256 -strip PNG32:"$app/icon.png"
# A hyphenated name can fall back to Fluent's unrelated "agent" QR icon
# before KDE looks in hicolor. Keep the existing desktop ID for pinned apps.
icon_id=$(sed -n 's/^Icon=//p' "$here/packaging/$name.desktop")
[[ "$icon_id" =~ ^[a-zA-Z0-9.]+$ ]] || { echo 'Invalid desktop icon ID' >&2; exit 1; }
install -Dm644 "$app/icon.png" "$pkg/usr/share/icons/hicolor/256x256/apps/$icon_id.png"
install -Dm644 "$icon" "$pkg/usr/share/icons/hicolor/scalable/apps/$icon_id.svg"
install -Dm644 "$here/packaging/$name.desktop" "$pkg/usr/share/applications/$name.desktop"
desktop-file-validate "$pkg/usr/share/applications/$name.desktop"

echo '2/4  Preparing the private Python runtime'
runtime="${HUB_PYTHON_ROOT:-}"
if [[ -z "$runtime" ]]; then
  runtime=$(uv python find --managed-python --system --no-project 3.13)
  runtime=$(dirname "$(dirname "$runtime")")
fi
[[ -f "$runtime/lib/python3.13/LICENSE.txt" ]] || { echo 'Provide a relocatable uv-managed CPython 3.13.' >&2; exit 1; }
cp -L "$runtime/bin/python3.13" "$py/bin/python3.13"
ln -s python3.13 "$py/bin/python3"
( cd "$runtime"
  tar --exclude=site-packages --exclude=__pycache__ --exclude='*.pyc' --exclude='config-3.13-*' \
    --exclude=idlelib --exclude=tkinter --exclude=ensurepip --exclude=turtledemo \
    -cf - lib/python3.13 lib/libpython3.13.so.1.0 lib/libpython3.so
) | tar -C "$py" -xf -
# uv rewrites sysconfig to the build machine's absolute prefix. Relocate it
# so no build user's name is included in the binary package.
node - "$runtime" "$py/lib/python3.13" <<'NODE'
const fs = require('node:fs'), path = require('node:path');
const [prefix, dir] = process.argv.slice(2);
for (const basename of fs.readdirSync(dir).filter(f => /^_sysconfigdata.*\.py$/.test(f))) {
  const file = path.join(dir, basename);
  const text = fs.readFileSync(file, 'utf8').replaceAll(prefix, '/opt/agent-hub-desktop/resources/backend/python');
  fs.writeFileSync(file, text);
}
NODE
# Use a fresh dependency tree. Never copy the development venv or editable paths.
uv pip install --quiet --python "$runtime/bin/python3.13" --target "$site" --link-mode=copy -r "$here/requirements-linux.txt"
find "$site" -type f \( -name '*.pyc' -o -name direct_url.json \) -delete
if [[ -d "$site/bin" ]]; then mv "$site/bin" "$work/scripts"; fi
# Tornado ships certificate fixtures with its own test suite.
if [[ -d "$site/tornado/test" ]]; then mv "$site/tornado/test" "$work/tornado-tests"; fi
"$py/bin/python3" -I -B -c 'import fastmcp, openai, tornado, fastapi, aiosqlite, uvicorn, watchfiles'

echo '3/4  Packaging Hub, Web Terminal, Web File Manager and tmux'
bash "$here/packaging/stage-backend.sh" "$back" "$work/assets"
# Keep Debian's tmux and non-base shared libraries as a fallback on fresh desktops.
install -m755 "$here/packaging/tmux" "$back/bin/tmux"
install -m755 /usr/bin/tmux "$back/tmux/"
for lib in libevent_core-2.1.so.7 libutempter.so.0; do
  cp -L "/usr/lib/x86_64-linux-gnu/$lib" "$back/tmux/"
done
for dep in tmux libevent-core-2.1-7t64 libutempter0; do
  cp "/usr/share/doc/$dep/copyright" "$back/tmux/$dep.copyright"
done
cp /usr/share/common-licenses/LGPL-2.1 "$back/tmux/"
"$back/bin/tmux" -V
install -Dm644 "$here/packaging/apparmor-profile" "$pkg/usr/share/$name/apparmor-profile"
install -m755 "$here/packaging/"{postinst,postrm} "$pkg/DEBIAN/"
install -Dm644 LICENSE "$pkg/usr/share/doc/$name/copyright"
install -Dm644 "$here/README.md" "$pkg/usr/share/doc/$name/README.md"
mkdir -p "$pkg/usr/bin"
ln -s "../../opt/$name/$name" "$pkg/usr/bin/$name"
if grep -arlF -- "$HOME/" "$bundle" > "$work/unexpected-paths"; then
  echo 'Build user path found in package, refusing to distribute:' >&2
  cat "$work/unexpected-paths" >&2
  exit 1
fi
if find "$bundle" -type f \( -name '*.key' -o -name '.env' -o -name '*.db' -o -name '*.jsonl' \) -print -quit | grep -q .; then
  echo 'Unexpected local data or private key file in package' >&2
  exit 1
fi
find "$pkg" -type d -exec chmod 755 {} +
find "$pkg" -type f -exec chmod a+r,go-w {} +
cat > "$pkg/DEBIAN/control" <<EOF
Package: $name
Version: $version
Section: devel
Priority: optional
Architecture: amd64
Maintainer: BoZhen <noreply@users.noreply.github.com>
Installed-Size: $(du -sk "$pkg" | cut -f1)
Depends: libc6 (>= 2.39), libsystemd0, libtinfo6, libgtk-3-0t64 | libgtk-3-0, libnss3, libasound2t64 | libasound2, libgbm1, libxss1, libx11-xcb1, libxkbcommon0, libdrm2, libxdamage1, libxrandr2, libxfixes3, libxcomposite1, libatk-bridge2.0-0t64 | libatk-bridge2.0-0, libatspi2.0-0t64 | libatspi2.0-0, libcups2t64 | libcups2, libnotify4, libsecret-1-0, xdg-utils, procps, bash
Description: Desktop workspace for Agent Hub
 Manage local AI CLI sessions, tmux terminals and files in one window.
 Includes the Python runtime, Hub service, terminal and file viewer.
EOF
echo '4/4  Creating Debian package'
file="${name}_${version}_amd64.deb"
dpkg-deb --root-owner-group -Zzstd -z6 --threads-max=4 --build "$pkg" "$work/$file"
mv "$work/$file" "$output/$file"
( cd "$output"
  files=("$file")
  if [[ -f "agent-hub-desktop-$version-mac-arm64.dmg" ]]; then files+=("agent-hub-desktop-$version-mac-arm64.dmg"); fi
  sha256sum "${files[@]}" > SHA256SUMS; cat SHA256SUMS )
