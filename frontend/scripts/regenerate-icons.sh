#!/usr/bin/env bash
# Regenerate every app icon from ONE square PNG (1024x1024, transparent corners).
#
#   cd frontend
#   ./scripts/regenerate-icons.sh path/to/your-icon-1024.png
#
# Writes the .ico, .icns and .png files that tauri.conf.json and the installers
# use (src-tauri/icons/), plus the web favicon (src/app/favicon.ico).
# With no argument it uses the brand master at brand/app-icon-1024.png.
set -euo pipefail

cd "$(dirname "$0")/.."
SRC="${1:-brand/app-icon-1024.png}"
ICONS="src-tauri/icons"
[ -f "$SRC" ] || { echo "Source image not found: $SRC" >&2; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# 1. Standard Tauri set (icon.ico, icon.icns, Square*Logo.png, ...).
[ -x node_modules/.bin/tauri ] || { echo "Run 'pnpm install' in frontend/ first." >&2; exit 1; }
node_modules/.bin/tauri icon "$SRC" -o "$TMP" >/dev/null 2>&1
for f in 32x32.png 128x128.png 128x128@2x.png icon.png icon.ico icon.icns StoreLogo.png \
         Square30x30Logo.png Square44x44Logo.png Square71x71Logo.png Square89x89Logo.png \
         Square107x107Logo.png Square142x142Logo.png Square150x150Logo.png \
         Square284x284Logo.png Square310x310Logo.png; do
  cp "$TMP/$f" "$ICONS/$f"
done

# 2. Extra names this project references (bundle.icon list and installers).
cp "$TMP/icon.ico" "$ICONS/app_icon.ico"
cp "$TMP/icon.icns" "$ICONS/app_icon.icns"
python3 - "$SRC" "$ICONS" <<'PY'
import sys
from PIL import Image
src, icons = sys.argv[1], sys.argv[2]
img = Image.open(src).convert("RGBA")
for size in (16, 32, 128, 256, 512):
    img.resize((size, size), Image.LANCZOS).save(f"{icons}/icon_{size}x{size}.png")
    img.resize((size * 2, size * 2), Image.LANCZOS).save(f"{icons}/icon_{size}x{size}@2x.png")
# Web favicon for the embedded UI.
img.save("src/app/favicon.ico", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
PY

echo "Icons regenerated from $SRC"
