#!/bin/bash
# Copy the latest web tool into docs/ (browser version + plugin interface). Default source: ~/parametric-eq-storia
set -euo pipefail
SRC="${1:-$HOME/parametric-eq-storia}"
DST="$(cd "$(dirname "$0")/.." && pwd)/docs"
cp "$SRC/index.html" "$SRC/style.css" "$SRC/app.js" "$DST/"
echo "docs/ synced from $SRC (re-run cmake to rebuild the plugin interface)"
