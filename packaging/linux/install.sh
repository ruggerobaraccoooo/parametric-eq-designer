#!/bin/bash
# Installs the Parametric EQ Designer VST3 into ~/.vst3 (for the current user).
set -e
cd "$(dirname "$0")"
mkdir -p "$HOME/.vst3"
rm -rf "$HOME/.vst3/Parametric EQ Designer.vst3"
cp -R "Parametric EQ Designer.vst3" "$HOME/.vst3/"
echo "Installed: $HOME/.vst3/Parametric EQ Designer.vst3"
if ! ldconfig -p 2>/dev/null | grep -q "libwebkit2gtk-4\.[01]"; then
  echo
  echo "Note: the plugin window needs WebKitGTK, which was not found. Install it, for example:"
  echo "  Debian / Ubuntu:  sudo apt install libwebkit2gtk-4.1-0"
  echo "  Fedora:           sudo dnf install webkit2gtk4.1"
  echo "  Arch:             sudo pacman -S webkit2gtk-4.1"
fi
echo "Rescan plug-ins in your DAW."
