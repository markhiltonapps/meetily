#!/usr/bin/env bash
# Copy a built release from GitHub to the invite-only download site.
#
#   ./publish-release.sh 0.5.3
#
# Takes the signed Windows installer from the GitHub release v<version>,
# stores it in R2 under an unguessable path, and replaces latest.json, which
# the download page and every installed app read. Needs `gh` and `wrangler`
# signed in. Run from this folder.
set -euo pipefail

VERSION="${1:?usage: ./publish-release.sh <version>}"
REPO="markhiltonapps/meetily"
BUCKET="neato-rewind-downloads"
UPDATES_HOST="rewind-updates.neatoventures.dev"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "Fetching v$VERSION from GitHub…"
# REST API asset downloads, which also work once the repository is private.
gh api "repos/$REPO/releases/tags/v$VERSION" --jq '.assets[] | [.id, .name] | @tsv' |
while IFS=$'\t' read -r id name; do
  case "$name" in
    *-setup.exe|*-setup.exe.sig|latest.json)
      gh api "repos/$REPO/releases/assets/$id" -H "Accept: application/octet-stream" > "$WORK/$name" ;;
  esac
done

SETUP="$(ls "$WORK"/*-setup.exe | head -n1)"
NAME="$(basename "$SETUP")"
test -f "$SETUP.sig" || { echo "Missing signature for $NAME" >&2; exit 1; }
SECRET="$(python3 -c 'import secrets; print(secrets.token_hex(12))')"
KEY="files/$VERSION/$SECRET/$NAME"

echo "Uploading $NAME…"
npx wrangler r2 object put "$BUCKET/$KEY" --file "$SETUP" --content-type application/octet-stream --remote

python3 - "$WORK/latest.json" "$SETUP.sig" "$VERSION" "https://$UPDATES_HOST/$KEY" > "$WORK/site-latest.json" <<'PY'
import json, sys
from datetime import datetime, timezone
from urllib.parse import quote
github_manifest, sig_path, version, url = sys.argv[1:5]
notes = json.load(open(github_manifest)).get("notes") or f"Neato_Rewind {version}"
base, name = url.rsplit("/", 1)
entry = {"url": f"{base}/{quote(name)}", "signature": open(sig_path).read().strip()}
print(json.dumps({
    "version": version,
    "notes": notes,
    "pub_date": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "platforms": {"windows-x86_64": entry, "windows-x86_64-nsis": entry},
}, indent=2))
PY

echo "Publishing latest.json…"
npx wrangler r2 object put "$BUCKET/latest.json" --file "$WORK/site-latest.json" --content-type application/json --remote
cat "$WORK/site-latest.json"
echo "Done: v$VERSION is live at https://rewind.neatoventures.dev"
