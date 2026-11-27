#!/bin/bash
# Release zip: VST3 + AU + standalone app + installer, from a Release build in build/.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ART="$ROOT/build/ParametricEQDesigner_artefacts/Release"
OUT="$ROOT/dist/Parametric EQ Designer"; ZIP="$ROOT/dist/Parametric-EQ-Designer-macOS.zip"
rm -rf "$ROOT/dist"; mkdir -p "$OUT"
cp -R "$ART/VST3/Parametric EQ Designer.vst3" "$ART/AU/Parametric EQ Designer.component" "$ART/Standalone/Parametric EQ Designer.app" "$OUT/"
cp "$ROOT/packaging/Install.command" "$ROOT/packaging/READ ME.txt" "$OUT/"
cp "$ROOT/LICENSE" "$OUT/LICENSE.txt"
for b in "$OUT"/*.vst3 "$OUT"/*.component "$OUT"/*.app; do codesign --force --deep --sign - "$b" >/dev/null 2>&1; done   # ad-hoc signature
(cd "$ROOT/dist" && ditto -c -k --norsrc --keepParent "Parametric EQ Designer" "$(basename "$ZIP")")
echo "$ZIP ($(du -h "$ZIP" | cut -f1))"
