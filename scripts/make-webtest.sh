#!/bin/bash
# Build build/webtest/: the plugin interface with a fake plugin backend, to test web/bridge.js in a normal browser.
# Serve it with: python3 -m http.server 8100 --directory build/webtest   → http://localhost:8100/test.html
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; OUT="$ROOT/build/webtest"; mkdir -p "$OUT"
cp "$ROOT/docs/style.css" "$ROOT/docs/app.js" "$ROOT/web/bridge.js" "$OUT/"
python3 - "$ROOT/docs/index.html" "$ROOT/Tools/webtest-mock.js" "$OUT/test.html" <<'PY'
import re, sys, time
h = open(sys.argv[1]).read(); mock = open(sys.argv[2]).read(); t = str(int(time.time()))
h = re.sub(r'(style\.css|app\.js)(\?v=\d+)?', lambda m: m.group(1) + '?t=' + t, h)
h = h.replace('<script src="app.js?t=%s"></script>' % t, '<script src="app.js?t=%s"></script>\n<script>\n%s\n</script>\n<script src="bridge.js?t=%s"></script>' % (t, mock, t))
open(sys.argv[3], 'w').write(h)
PY
echo "wrote $OUT/test.html"
