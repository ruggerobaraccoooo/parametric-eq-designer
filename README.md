# Parametric EQ Designer

**Design an EQ curve any way you like, then take it anywhere.** Add bands by hand, draw the curve you want, trace it
from a screenshot, or match your track to a reference. The tool fits real parametric filters to it and exports them for
FabFilter Pro-Q, Equalizer APO or DSP code, or you run it directly on a track as a **VST3 / AU plugin**.

- **Use it in your browser:** https://ruggerobaraccoooo.github.io/parametric-eq-designer/
- **Download the plugins:** [latest release](https://github.com/ruggerobaraccoooo/parametric-eq-designer/releases/latest): macOS (VST3 + AU), Windows (VST3) and Linux (VST3), each with a standalone app

Free and open source (AGPL-3.0). Everything runs locally: nothing is uploaded.

![Classic mode: five bands on the graph, the filter table and a Pro-Q 4 preset ready to export](screenshots/classic.jpg)

## Screenshots

**Draw a curve, get the filters.** A drawn target fitted with 8 filters (0.08 dB RMS error), light theme.

![Draw mode in light theme: a drawn target fitted with 8 filters](screenshots/draw.jpg)

**Match a reference on Mid/Side.** Your track and a reference compared on Mid and Side, with 5 + 5 fitted filters.

![Audio mode: a track matched to a reference on Mid and Side, with the two spectra and the fitted filters](screenshots/audio-match.jpg)

**The plugin.** Capture another track in the DAW as the reference, then listen Original / With EQ and Stereo / Mid / Side / Left / Right. Output on Auto gain.

![Plugin interface: this track and a reference track captured from the DAW, the Listen controls and Auto gain](screenshots/plugin.jpg)

**On a phone.** The browser version works on phones too.

<p align="center"><img src="screenshots/phone.jpg" alt="The browser version on a phone" width="320"></p>

## What it does

- **Classic**: add, drag and edit bands on the graph.
- **Draw**: draw a target curve; it is fitted with 2–24 filters.
- **Image**: drop a screenshot or photo of an EQ curve; it is traced and fitted.
- **Audio**: match your track to a reference, or recover the EQ between a before/after pair; on Stereo, Mid/Side or Left/Right,
  over the whole spectrum or only a frequency range you choose (e.g. 200 Hz – 10 kHz, with no EQ outside it).
- Filter shapes: peak, low/high shelf, low/high cut, notch, band pass, each with slopes from 12 to 96 dB/oct and its own
  channel (Stereo, Left, Right, Mid, Side).
- Output: FabFilter Pro-Q 3 / Pro-Q 4 presets, Equalizer APO, CSV/JSON, GraphicEQ, and biquad coefficients
  (normalised, miniDSP, C array, SciPy SOS) at any sample rate. Output gain: Auto gain, Preamp (no clipping), Unity, or manual.

## The plugin

The plugin window is the same interface, and the EQ runs on your track with exactly the filters the tool shows and exports.

- Every band shape, slope and channel works on the track. The whole state is saved with your DAW session.
- **Output**: Auto gain (default, keeps the loudness), Preamp, Unity or Manual.
- **Audio matching inside the DAW**: A is the track the plugin is on. B is the reference: any other track with the
  plugin on it (picked by track name), or the sidechain input. Press **Capture**, play the song, press **Stop & match**.
  The reference track can be muted (the plugin records it before the mute), except in DAWs that stop processing muted tracks.
- **Listen**: Original / With EQ and Stereo / Mid / Side / Left / Right, while you compare.

### Install

Download the package for your system from the [latest release](https://github.com/ruggerobaraccoooo/parametric-eq-designer/releases/latest).

**macOS 11 or later** (Apple silicon and Intel): `Parametric-EQ-Designer-macOS.zip`, with VST3, AU and a standalone app

1. Unzip, then right-click **Install.command** → **Open** (confirm once). It copies the VST3 and AU into your user plug-in
   folders and clears the download flag. Or do it by hand:
   - `Parametric EQ Designer.vst3` → `~/Library/Audio/Plug-Ins/VST3/`
   - `Parametric EQ Designer.component` → `~/Library/Audio/Plug-Ins/Components/`
   - then in Terminal: `xattr -dr com.apple.quarantine ~/Library/Audio/Plug-Ins/VST3/"Parametric EQ Designer.vst3" ~/Library/Audio/Plug-Ins/Components/"Parametric EQ Designer.component"`
2. Rescan plug-ins in your DAW (in Logic, the AU appears under *RB → Parametric EQ Designer*).

The macOS builds are not notarised by Apple (no paid developer account), which is why the download flag has to be cleared.
The standalone app works the same way (right-click → Open the first time).

**Windows 10 / 11** (64-bit): `Parametric-EQ-Designer-Windows.zip`, with VST3 and a standalone `.exe`

1. Unzip, then double-click **Install.bat** (it asks for administrator rights once). It copies the VST3 to
   `C:\Program Files\Common Files\VST3`; you can also copy `Parametric EQ Designer.vst3` there yourself.
2. Rescan plug-ins in your DAW.

The window uses Microsoft Edge WebView2, which is part of Windows 10 and 11. The app isn't code-signed, so Windows may show
a SmartScreen notice the first time you start the standalone `.exe` (More info → Run anyway).

**Linux** (x86_64, glibc 2.35+, e.g. Ubuntu 22.04 or newer): `Parametric-EQ-Designer-Linux.tar.gz`, with VST3 and a standalone app

1. Extract, then run `./install.sh` (copies the VST3 to `~/.vst3`).
2. The plugin window needs **WebKitGTK** (Debian/Ubuntu: `sudo apt install libwebkit2gtk-4.1-0`, Fedora: `webkit2gtk4.1`,
   Arch: `webkit2gtk-4.1`); the installer tells you if it's missing.
3. Rescan plug-ins in your DAW (REAPER, Bitwig, Ardour…).

## Build from source

Needs CMake 3.22+ and a C++17 compiler (Xcode command line tools, Visual Studio 2022, or GCC/Clang). JUCE 8.0.4 is
downloaded automatically (or pass `-DJUCE_DIR=/path/to/JUCE`). On Windows, also pass
`-DJUCE_WEBVIEW2_PACKAGE_LOCATION=<folder>` with the `Microsoft.Web.WebView2` NuGet package in it; on Linux, install the
packages listed in `.github/workflows/build.yml`.

```bash
cmake -S . -B build -G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Release
cmake --build build -j8
```

The plugins are copied to your user plug-in folders after building. The browser version is plain HTML/CSS/JS in
`docs/` (no build step); the plugin bundles those same files plus `web/bridge.js`. `scripts/package.sh` makes the release
package for the current system. GitHub Actions builds and tests all three on every push, and publishes them when a `v*` tag is pushed.

### Tests

- `node Tools/coeftest/compare.js build/PeqCoefTest_artefacts/Release/PeqCoefTest`: the C++ filters against the web tool's
- `build/PeqProcessTest_artefacts/Release/PeqProcessTest`: routing, output gain, listening, state, capture
- `scripts/make-webtest.sh`: the plugin interface with a fake plugin backend, for testing in a browser
- `node scripts/screenshots.mjs`: re-takes the README screenshots with headless Chrome (run `make-webtest.sh` first)

## License

AGPL-3.0. Built with [JUCE](https://juce.com) (AGPLv3 option). VST is a trademark of Steinberg Media Technologies GmbH.
FabFilter and Pro-Q are trademarks of FabFilter; this project is not affiliated with them.
