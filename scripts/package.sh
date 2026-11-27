#!/bin/bash
# Release package for the current OS, from a Release build in build/ (or $BUILD_DIR):
#   macOS:   dist/Parametric-EQ-Designer-macOS.zip      (VST3 + AU + app)
#   Windows: dist/Parametric-EQ-Designer-Windows.zip    (VST3 + exe)
#   Linux:   dist/Parametric-EQ-Designer-Linux.tar.gz   (VST3 + binary)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUILD="${BUILD_DIR:-$ROOT/build}"
ART="$BUILD/ParametricEQDesigner_artefacts/Release"
[ -d "$ART" ] || ART="$BUILD/ParametricEQDesigner_artefacts"   # single-config generators without a Release folder
NAME="Parametric EQ Designer"
OUT="$ROOT/dist/$NAME"
rm -rf "$ROOT/dist"; mkdir -p "$OUT"
cp -R "$ART/VST3/$NAME.vst3" "$OUT/"
cp "$ROOT/LICENSE" "$OUT/LICENSE.txt"
case "$(uname -s)" in
  Darwin)
    cp -R "$ART/AU/$NAME.component" "$ART/Standalone/$NAME.app" "$OUT/"
    cp "$ROOT/packaging/macos/"* "$OUT/"
    for b in "$OUT"/*.vst3 "$OUT"/*.component "$OUT"/*.app; do codesign --force --deep --sign - "$b" >/dev/null 2>&1; done   # ad-hoc signature
    (cd "$ROOT/dist" && ditto -c -k --norsrc --keepParent "$NAME" Parametric-EQ-Designer-macOS.zip)
    PKG="$ROOT/dist/Parametric-EQ-Designer-macOS.zip" ;;
  Linux)
    cp "$ART/Standalone/$NAME" "$OUT/"
    cp "$ROOT/packaging/linux/"* "$OUT/"
    chmod +x "$OUT/$NAME" "$OUT/install.sh"
    (cd "$ROOT/dist" && tar -czf Parametric-EQ-Designer-Linux.tar.gz "$NAME")
    PKG="$ROOT/dist/Parametric-EQ-Designer-Linux.tar.gz" ;;
  MINGW*|MSYS*|CYGWIN*)
    cp "$ART/Standalone/$NAME.exe" "$OUT/"
    cp "$ROOT/packaging/windows/"* "$OUT/"
    (cd "$ROOT/dist" && 7z a -tzip -bso0 Parametric-EQ-Designer-Windows.zip "$NAME")
    PKG="$ROOT/dist/Parametric-EQ-Designer-Windows.zip" ;;
  *) echo "unsupported OS"; exit 1 ;;
esac
echo "$PKG ($(du -h "$PKG" | cut -f1))"
