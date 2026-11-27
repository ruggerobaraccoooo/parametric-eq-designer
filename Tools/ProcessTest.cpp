// PeqProcessTest: runs the real PeqProcessor on test signals and checks Stereo / Mid/Side / Left/Right routing,
// preamp, live band changes and state save/restore against the expected filter magnitudes.
#include <JuceHeader.h>
#include "../Source/PluginProcessor.h"

static double measure (PeqProcessor& p, double fs, double hz, double inL, double inR, double& outL, double& outR)
{
    // steady-state sine: run 1.5 s, measure the last 0.5 s (RMS ratio per channel, amplitude in → out)
    const int block = 512, total = (int) (fs * 1.5), from = (int) (fs * 1.0);
    juce::AudioBuffer<float> buf (2, block);
    juce::MidiBuffer midi;
    double eL = 0, eR = 0, cnt = 0;
    for (int pos = 0; pos < total; pos += block)
    {
        for (int i = 0; i < block; ++i)
        {
            const double s = std::sin (2 * peq::PI * hz * (pos + i) / fs);
            buf.setSample (0, i, (float) (inL * s)); buf.setSample (1, i, (float) (inR * s));
        }
        p.processBlock (buf, midi);
        for (int i = 0; i < block; ++i)
            if (pos + i >= from) { eL += buf.getSample (0, i) * buf.getSample (0, i); eR += buf.getSample (1, i) * buf.getSample (1, i); cnt++; }
    }
    outL = std::sqrt (2 * eL / cnt); outR = std::sqrt (2 * eR / cnt);
    return 0;
}

static double db (double v) { return 20 * std::log10 (std::max (v, 1e-12)); }
static double bandDb (const char* json, double hz, double fs, int placeWanted)
{
    double pre = 0; double sum = 0;
    for (auto& b : PeqProcessor::parseBands (juce::JSON::parse (json), pre))
        if (b.on && b.place == placeWanted) sum += peq::magDb (peq::filterSections (b, fs), hz, fs);
    return sum;
}

int main()
{
    juce::ScopedJuceInitialiser_GUI gui;
    int fails = 0;
    auto check = [&] (const char* what, double got, double want, double tol = 0.05) {
        const bool ok = std::abs (got - want) <= tol;
        if (! ok) fails++;
        std::printf ("%-46s got %8.3f dB  want %8.3f dB  %s\n", what, got, want, ok ? "ok" : "FAIL");
    };

    const double fs = 48000;
    PeqProcessor p;
    p.setPlayConfigDetails (2, 2, fs, 512);
    p.prepareToPlay (fs, 512);

    const char* json = R"({"pre":-2,"bands":[
        {"type":"PK","f":1000,"g":6,"q":1,"slope":12,"place":"ST","on":true},
        {"type":"LS","f":200,"g":-4,"q":0.7,"slope":24,"place":"M","on":true},
        {"type":"HP","f":150,"g":0,"q":0.707,"slope":24,"place":"S","on":true},
        {"type":"HS","f":6000,"g":5,"q":0.7,"slope":12,"place":"L","on":true},
        {"type":"PK","f":3000,"g":-8,"q":2,"slope":48,"place":"R","on":true},
        {"type":"PK","f":500,"g":12,"q":1,"slope":12,"place":"ST","on":false}]})";
    p.setDspJson (json);
    {
        juce::AudioBuffer<float> warm (2, 512); warm.clear(); juce::MidiBuffer m;   // a new AudioBuffer is not zeroed
        p.processBlock (warm, m);   // picks up the network
    }

    double oL, oR;
    // Mid-only input (L = R): passes ST, Mid, then L / R
    for (double hz : { 100.0, 1000.0, 3000.0, 8000.0 })
    {
        measure (p, fs, hz, 0.25, 0.25, oL, oR);
        const double common = bandDb (json, hz, fs, peq::ST) + bandDb (json, hz, fs, peq::PM) - 2;
        check (("mid in, L @ " + std::to_string ((int) hz) + " Hz").c_str(), db (oL / 0.25), common + bandDb (json, hz, fs, peq::PL));
        check (("mid in, R @ " + std::to_string ((int) hz) + " Hz").c_str(), db (oR / 0.25), common + bandDb (json, hz, fs, peq::PR));
    }
    // Side-only input (R = -L): passes ST, Side, then L / R
    for (double hz : { 80.0, 1000.0, 3000.0 })
    {
        measure (p, fs, hz, 0.25, -0.25, oL, oR);
        const double common = bandDb (json, hz, fs, peq::ST) + bandDb (json, hz, fs, peq::PS) - 2;
        check (("side in, L @ " + std::to_string ((int) hz) + " Hz").c_str(), db (oL / 0.25), common + bandDb (json, hz, fs, peq::PL));
        check (("side in, R @ " + std::to_string ((int) hz) + " Hz").c_str(), db (oR / 0.25), common + bandDb (json, hz, fs, peq::PR));
    }

    // live change: only a stereo band now
    const char* json2 = R"({"pre":0,"bands":[{"type":"PK","f":2000,"g":-6,"q":1.5,"slope":24,"place":"ST","on":true}]})";
    p.setDspJson (json2);
    measure (p, fs, 2000, 0.3, 0.1, oL, oR);
    check ("after change, L @ 2 kHz", db (oL / 0.3), bandDb (json2, 2000, fs, peq::ST));
    check ("after change, R @ 2 kHz", db (oR / 0.1), bandDb (json2, 2000, fs, peq::ST));

    // state save → new instance restore
    p.setUiJson (R"({"v":1,"mode":"draw"})");
    juce::MemoryBlock mb; p.getStateInformation (mb);
    PeqProcessor q;
    q.setStateInformation (mb.getData(), (int) mb.getSize());
    q.setPlayConfigDetails (2, 2, 96000, 256);
    q.prepareToPlay (96000, 256);
    measure (q, 96000, 2000, 0.3, 0.3, oL, oR);
    check ("restored at 96 kHz, L @ 2 kHz", db (oL / 0.3), bandDb (json2, 2000, 96000, peq::ST));
    const bool uiOk = q.getUiJson().contains ("\"draw\"");
    if (! uiOk) fails++;
    std::printf ("%-46s %s\n", "interface state restored", uiOk ? "ok" : "FAIL");

    // listening aids: Original bypasses the EQ (after a one-block fade); monitor Mid / Side / Left / Right
    {
        PeqProcessor a;
        a.setPlayConfigDetails (2, 2, fs, 256); a.prepareToPlay (fs, 256);
        a.setDspJson (R"({"pre":-3,"bands":[{"type":"PK","f":1000,"g":9,"q":1,"slope":12,"place":"ST","on":true}]})");
        juce::AudioBuffer<float> b (2, 256); juce::MidiBuffer m;
        auto run = [&] (float l, float r) { for (int k = 0; k < 3; ++k) { for (int i = 0; i < 256; ++i) { b.setSample (0, i, l); b.setSample (1, i, r); } a.processBlock (b, m); } };
        a.setMonitor (0, true); run (0.4f, 0.1f);
        const bool orig = std::abs (b.getSample (0, 200) - 0.4f) < 1e-6 && std::abs (b.getSample (1, 200) - 0.1f) < 1e-6;
        a.setMonitor (2, true); run (0.4f, 0.1f);
        const bool side = std::abs (b.getSample (0, 200) - 0.15f) < 1e-6 && std::abs (b.getSample (1, 200) - 0.15f) < 1e-6;
        a.setMonitor (1, true); run (0.4f, 0.1f);
        const bool mid = std::abs (b.getSample (0, 200) - 0.25f) < 1e-6 && std::abs (b.getSample (1, 200) - 0.25f) < 1e-6;
        a.setMonitor (3, true); run (0.4f, 0.1f);
        const bool left = std::abs (b.getSample (0, 200) - 0.4f) < 1e-6 && b.getSample (1, 200) == 0.0f;
        a.setMonitor (4, true); run (0.4f, 0.1f);
        const bool right = b.getSample (0, 200) == 0.0f && std::abs (b.getSample (1, 200) - 0.1f) < 1e-6;
        a.setMonitor (0, false); run (0.4f, 0.1f);
        const bool back = std::abs (b.getSample (0, 200) - 0.4f * std::pow (10.0f, -3.0f / 20)) < 1e-4;   // DC: bell is 0 dB, preamp -3 dB
        for (auto [ok, what] : { std::pair { orig, "Original = untouched input" }, { side, "listen Side" }, { mid, "listen Mid" },
                                 { left, "listen Left only" }, { right, "listen Right only" }, { back, "back to With EQ (EQ + gain)" } })
        { if (! ok) fails++; std::printf ("%-46s %s\n", what, ok ? "ok" : "FAIL"); }
    }
    // a NaN from the host: the filters recover on the next block instead of staying broken
    {
        PeqProcessor a;
        a.setPlayConfigDetails (2, 2, fs, 256); a.prepareToPlay (fs, 256);
        a.setDspJson (R"({"pre":0,"bands":[{"type":"PK","f":1000,"g":6,"q":1,"slope":24,"place":"M","on":true},{"type":"LS","f":100,"g":3,"q":0.7,"slope":12,"place":"ST","on":true}]})");
        juce::AudioBuffer<float> b (2, 256); juce::MidiBuffer m;
        b.clear(); a.processBlock (b, m);
        b.clear(); b.setSample (0, 10, std::numeric_limits<float>::quiet_NaN()); a.processBlock (b, m);
        bool ok = true;
        for (int k = 0; k < 4; ++k)
        {
            for (int i = 0; i < 256; ++i) { b.setSample (0, i, 0.1f); b.setSample (1, i, 0.1f); }
            a.processBlock (b, m);
        }
        for (int c = 0; c < 2; ++c) for (int i = 0; i < 256; ++i) ok = ok && std::isfinite (b.getSample (c, i));
        if (! ok) fails++;
        std::printf ("%-46s %s\n", "recovers after a NaN input", ok ? "ok" : "FAIL");
    }
    // capture: instance A records its own input, instance B (another track) is the reference
    {
        PeqProcessor a, b;
        for (auto* x : { &a, &b }) { x->setPlayConfigDetails (2, 2, fs, 256); x->prepareToPlay (fs, 256); }
        b.updateTrackProperties ({ "Reference Mix", {} });
        auto refs = a.listReferences();
        bool listed = false;
        for (auto& r : *refs.getArray()) if (r["name"].toString() == "Reference Mix" && (int) r["id"] == b.getInstanceId()) listed = true;
        if (! listed) fails++;
        std::printf ("%-46s %s\n", "other instance listed by track name", listed ? "ok" : "FAIL");

        a.startCapture (b.getInstanceId());
        juce::AudioBuffer<float> ba (2, 256), bb (2, 256); juce::MidiBuffer m;
        for (int k = 0; k < 100; ++k)
        {
            for (int i = 0; i < 256; ++i) { const float t = (float) (k * 256 + i); ba.setSample (0, i, 0.1f); ba.setSample (1, i, -0.1f); bb.setSample (0, i, 0.01f * std::sin (t)); bb.setSample (1, i, 0.2f); }
            a.processBlock (ba, m); b.processBlock (bb, m);
        }
        a.stopCapture();
        const bool okA = a.capA[0].size() == 25600 && std::abs (a.capA[0][100] - 0.1f) < 1e-6 && std::abs (a.capA[1][100] + 0.1f) < 1e-6;
        const bool okB = a.capB[0].size() == 25600 && std::abs (a.capB[1][5000] - 0.2f) < 1e-6 && std::abs (a.capB[0][7] - 0.01f * std::sin (7.0f)) < 1e-6 && a.capNameB == "Reference Mix";
        if (! okA) fails++;
        if (! okB) fails++;
        std::printf ("%-46s %s\n", "captured this track (pre-EQ)", okA ? "ok" : "FAIL");
        std::printf ("%-46s %s\n", "captured the reference instance", okB ? "ok" : "FAIL");
    }
    // capture from the sidechain input
    {
        PeqProcessor a;
        auto layout = a.getBusesLayout();
        layout.inputBuses.getReference (1) = juce::AudioChannelSet::stereo();
        const bool set = a.setBusesLayout (layout);
        a.setRateAndBufferSizeDetails (fs, 256);
        std::printf ("  sidechain layout set=%d enabled=%d ins=%d\n", (int) set, (int) a.getBus (true, 1)->isEnabled(), a.getTotalNumInputChannels());
        a.prepareToPlay (fs, 256);
        a.startCapture (PeqProcessor::sidechainSource);
        juce::AudioBuffer<float> buf (4, 256); juce::MidiBuffer m;
        for (int k = 0; k < 10; ++k)
        {
            for (int i = 0; i < 256; ++i) { buf.setSample (0, i, 0.1f); buf.setSample (1, i, 0.1f); buf.setSample (2, i, 0.3f); buf.setSample (3, i, -0.3f); }
            a.processBlock (buf, m);
        }
        a.stopCapture();
        const bool ok = set && a.capB[0].size() == 2560 && std::abs (a.capB[0][10] - 0.3f) < 1e-6 && std::abs (a.capB[1][10] + 0.3f) < 1e-6;
        if (! ok) fails++;
        std::printf ("%-46s %s\n", "captured the sidechain input", ok ? "ok" : "FAIL");
    }

    std::printf (fails ? "\n%d FAILED\n" : "\nall passed\n", fails);
    return fails ? 1 : 0;
}
