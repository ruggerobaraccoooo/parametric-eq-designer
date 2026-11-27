# Parametric EQ Designer

Design parametric EQ curves by hand, by drawing, from a screenshot, or by matching audio, then export them to
FabFilter Pro-Q, Equalizer APO or DSP biquads, or use them directly as a **VST3 / AU plugin**.

- **Use it in your browser:** https://ruggerobaraccoooo.github.io/parametric-eq-designer/
- **Download the plugins (macOS, VST3 + AU + standalone app):** [latest release](https://github.com/ruggerobaraccoooo/parametric-eq-designer/releases/latest)

Free and open source (AGPL-3.0). Everything runs locally: nothing is uploaded.

## What it does

- **Classic**: add, drag and edit bands on the graph.
- **Draw**: draw a target curve; it is fitted with 2–24 filters.
- **Image**: drop a screenshot or photo of an EQ curve; it is traced and fitted.
- **Audio**: match your track to a reference, or recover the EQ between a before/after pair; on Stereo, Mid/Side or Left/Right.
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

### Install (macOS 11 or later, Apple silicon and Intel)

1. Download `Parametric-EQ-Designer-macOS.zip` from the [latest release](https://github.com/ruggerobaraccoooo/parametric-eq-designer/releases/latest) and unzip it.
2. Right-click **Install.command** → **Open** (confirm once). It copies the VST3 and AU into your user plug-in folders and
   clears the download flag. Or do it by hand:
   - `Parametric EQ Designer.vst3` → `~/Library/Audio/Plug-Ins/VST3/`
   - `Parametric EQ Designer.component` → `~/Library/Audio/Plug-Ins/Components/`
   - then in Terminal: `xattr -dr com.apple.quarantine ~/Library/Audio/Plug-Ins/VST3/"Parametric EQ Designer.vst3" ~/Library/Audio/Plug-Ins/Components/"Parametric EQ Designer.component"`
3. Rescan plug-ins in your DAW (in Logic, the AU appears under *RB → Parametric EQ Designer*).

The builds are not notarised by Apple (no paid developer account), which is why macOS needs the download flag cleared.
The standalone app works the same way (right-click → Open the first time).

## Build from source

Needs CMake 3.22+ and the Xcode command line tools. JUCE 8.0.4 is downloaded automatically
(or pass `-DJUCE_DIR=/path/to/JUCE`).

```bash
cmake -S . -B build -G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Release
cmake --build build -j8
```

The plugins are copied to your user plug-in folders after building. The browser version is plain HTML/CSS/JS in
`docs/` (no build step); the plugin bundles those same files plus `web/bridge.js`. `scripts/package.sh` makes the release zip.

### Tests

- `node Tools/coeftest/compare.js build/PeqCoefTest_artefacts/Release/PeqCoefTest`: the C++ filters against the web tool's
- `build/PeqProcessTest_artefacts/Release/PeqProcessTest`: routing, output gain, listening, state, capture
- `scripts/make-webtest.sh`: the plugin interface with a fake plugin backend, for testing in a browser

## License

AGPL-3.0. Built with [JUCE](https://juce.com) (AGPLv3 option). VST is a trademark of Steinberg Media Technologies GmbH.
FabFilter and Pro-Q are trademarks of FabFilter; this project is not affiliated with them.
