#!/bin/bash
# Installs Parametric EQ Designer (VST3 + AU) for the current user and clears the macOS download flag.
cd "$(dirname "$0")"
set -e
VST3="$HOME/Library/Audio/Plug-Ins/VST3"; AU="$HOME/Library/Audio/Plug-Ins/Components"
mkdir -p "$VST3" "$AU"
rm -rf "$VST3/Parametric EQ Designer.vst3" "$AU/Parametric EQ Designer.component"
cp -R "Parametric EQ Designer.vst3" "$VST3/"
cp -R "Parametric EQ Designer.component" "$AU/"
xattr -dr com.apple.quarantine "$VST3/Parametric EQ Designer.vst3" "$AU/Parametric EQ Designer.component" 2>/dev/null || true
[ -d "Parametric EQ Designer.app" ] && xattr -dr com.apple.quarantine "Parametric EQ Designer.app" 2>/dev/null || true
killall -9 AudioComponentRegistrar 2>/dev/null || true   # so hosts see the new AU
echo
echo "Installed:"
echo "  $VST3/Parametric EQ Designer.vst3"
echo "  $AU/Parametric EQ Designer.component"
echo
echo "Rescan plug-ins in your DAW. You can close this window."
