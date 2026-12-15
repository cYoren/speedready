#!/usr/bin/env bash
# Build one Speedready .deb for an Ubuntu release from pre-downloaded wheels.
#
#   packaging/linux/build-deb.sh <amd64|arm64> <python-version> <wheelhouse> <out-dir>
#
# python-version is the interpreter the wheels were built for (e.g. 3.12 for
# Ubuntu 24.04 noble). The wheelhouse is a directory produced by
# tools/fetch-wheels.sh; the build itself never touches the network.
set -euo pipefail

ARCH=${1:?arch: amd64 or arm64}
PYVER=${2:?python version, e.g. 3.12}
WHEELS=${3:?wheelhouse directory}
OUT=${4:?output directory}

case "$ARCH" in
  amd64|arm64) ;;
  *) echo "unsupported arch: $ARCH" >&2; exit 2 ;;
esac

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
VERSION=$(sed -n -E "s/^ *versionName +'([0-9.]+)'/\1/p" "$ROOT/android/app/build.gradle" | head -1)
[ -n "$VERSION" ] || { echo "versionName not found in android/app/build.gradle" >&2; exit 1; }
ID=io.github.cyoren.speedready

STAGE=$(mktemp -d "${TMPDIR:-/tmp}/speedready-deb.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT
chmod 755 "$STAGE"

install -d "$STAGE/DEBIAN" \
  "$STAGE/usr/bin" \
  "$STAGE/usr/lib/speedready/vendor" \
  "$STAGE/usr/lib/speedready/web" \
  "$STAGE/usr/share/applications" \
  "$STAGE/usr/share/metainfo" \
  "$STAGE/usr/share/icons/hicolor/scalable/apps" \
  "$STAGE/usr/share/icons/hicolor/128x128/apps" \
  "$STAGE/usr/share/icons/hicolor/256x256/apps" \
  "$STAGE/usr/share/doc/speedready"

# Application sources and the data files it reads at runtime.
install -m644 "$ROOT"/speedready.py "$ROOT"/reading.py "$ROOT"/bookcatalog.py \
  "$ROOT"/coreglosses.py "$ROOT"/gender.py "$ROOT"/posthog.py \
  "$STAGE/usr/lib/speedready/"
cp -r "$ROOT/core" "$STAGE/usr/lib/speedready/core"
install -m644 "$ROOT/web/languages.json" "$ROOT/web/starter-de.json" \
  "$ROOT/web/catalog.json.gz" "$STAGE/usr/lib/speedready/web/"
install -m644 "$ROOT"/web/genders-*.json.gz "$STAGE/usr/lib/speedready/web/"

# Vendored Python packages: simplemma (lemmatizer) and the piper speech stack.
shopt -s nullglob
wheels=("$WHEELS"/*.whl)
shopt -u nullglob
[ "${#wheels[@]}" -gt 0 ] || { echo "no wheels in $WHEELS" >&2; exit 1; }
/usr/bin/python3 - "$STAGE/usr/lib/speedready/vendor" "${wheels[@]}" <<'PY'
import sys, zipfile
dest, wheels = sys.argv[1], sys.argv[2:]
for w in wheels:
    with zipfile.ZipFile(w) as z:
        z.extractall(dest)
PY

# Normalize permissions: checkout modes and wheel zip entries can be 0700/0600,
# which would make the installed files unreadable for normal users.
find "$STAGE/usr" -type d -exec chmod 755 {} +
find "$STAGE/usr" -type f -exec chmod 644 {} +

install -m755 "$ROOT/packaging/linux/speedready-launcher.sh" "$STAGE/usr/bin/speedready"
install -m644 "$ROOT/packaging/$ID.desktop" "$STAGE/usr/share/applications/$ID.desktop"
install -m644 "$ROOT/packaging/$ID.metainfo.xml" "$STAGE/usr/share/metainfo/$ID.metainfo.xml"
install -m644 "$ROOT/icon.svg" "$STAGE/usr/share/icons/hicolor/scalable/apps/$ID.svg"
install -m644 "$ROOT/packaging/icons/128.png" "$STAGE/usr/share/icons/hicolor/128x128/apps/$ID.png"
install -m644 "$ROOT/packaging/icons/256.png" "$STAGE/usr/share/icons/hicolor/256x256/apps/$ID.png"
install -m644 "$ROOT/LICENSE" "$STAGE/usr/share/doc/speedready/copyright"

INSTALLED_KB=$(du -sk "$STAGE" | cut -f1)
PYNEXT=$(echo "$PYVER" | awk -F. '{print $1"."($2+1)}')
cat > "$STAGE/DEBIAN/control" <<EOF
Package: speedready
Version: $VERSION
Section: education
Priority: optional
Architecture: $ARCH
Installed-Size: $INSTALLED_KB
Depends: python3 (>= $PYVER), python3 (<< $PYNEXT), python3-gi, python3-gi-cairo, gir1.2-gtk-4.0, gir1.2-adw-1, gir1.2-pangocairo-1.0
Recommends: libnotify4
Maintainer: cYoren <32225578+cYoren@users.noreply.github.com>
Homepage: https://github.com/cYoren/speedready
Description: pacer and RSVP reader for epub and text, built for language learners
 Speedready paces an EPUB or text file so you keep reading, or flashes one
 word at a time. While you read it looks words up by dictionary form, shows
 a translation above the words you do not know yet, colours German noun
 genders, and can read sentences aloud with an offline voice downloaded on
 first use.
EOF
(cd "$STAGE" && find usr -type f -print0 | sort -z | xargs -0 md5sum) > "$STAGE/DEBIAN/md5sums"

mkdir -p "$OUT"
dpkg-deb --root-owner-group -Zxz --build "$STAGE" "$OUT/speedready_${VERSION}_${ARCH}.deb"
