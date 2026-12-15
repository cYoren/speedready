#!/usr/bin/env bash
# Downloads the Python wheels the .deb bundles, for one arch and Python version.
#
#   tools/fetch-wheels.sh <amd64|arm64> <python-version> <dest-dir>
#
# Ubuntu 24.04 (noble) ships Python 3.12. The wheels are for CPython 3.12 on
# glibc 2.39; onnxruntime also accepts abi3 / cp310 rules where the wheels
# themselves say so.
set -euo pipefail

ARCH=${1:?arch: amd64 or arm64}
PYVER=${2:?python version, e.g. 3.12}
DEST=${3:?destination directory}

case "$ARCH" in
  amd64)
    PLAT=manylinux_2_28_x86_64
    EXTRA=(--platform manylinux2014_x86_64 --platform manylinux_2_17_x86_64 --platform manylinux_2_27_x86_64)
    ;;
  arm64)
    PLAT=manylinux_2_28_aarch64
    EXTRA=(--platform manylinux2014_aarch64 --platform manylinux_2_17_aarch64)
    ;;
  *) echo "unsupported arch: $ARCH" >&2; exit 2 ;;
esac

ABI=cp${PYVER//./}
REQ="$(cd "$(dirname "$0")/.." && pwd)/packaging/linux/requirements-wheels.txt"
[ -f "$REQ" ] || { echo "missing $REQ" >&2; exit 1; }
mkdir -p "$DEST"
exec /usr/bin/python3 -m pip download --dest "$DEST" --only-binary=:all: \
  --require-hashes --no-deps \
  --platform "$PLAT" "${EXTRA[@]}" \
  --python-version "$PYVER" --implementation cp --abi "$ABI" \
  -r "$REQ"
