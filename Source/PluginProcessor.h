#pragma once
#include <JuceHeader.h>
#include <atomic>
#include "EqMath.h"

// The EQ network for one sample rate: per channel group a cascade of biquad sections.
// Processing order (same as the web tool): Stereo bands → Mid/Side bands → Left/Right bands → preamp.
struct EqNetwork
{
    static constexpr int maxSections = 512;
    struct Chain { int n = 0; peq::Coef c[maxSections]; };
    Chain chain[peq::NUM_PLACES];
    double preampGain = 1.0;
    bool hasMS = false, hasLR = false;
};

// Records input audio (pre-EQ) for the Audio mode's match. Written by the audio thread, read after stopping.
struct Recorder
{
    std::vector<float> ch[2];
    std::atomic<int> pos { 0 }, signal { 0 };   // samples written / samples with signal
    std::atomic<bool> on { false };
    void start (int maxSamples)       // message thread, not recording
    {
        on = false;
        for (auto& c : ch) { if ((int) c.size() != maxSamples) c.assign ((size_t) maxSamples, 0.0f); }
        pos = 0; signal = 0; on = true;
    }
    void write (const float* l, const float* r, int n)   // audio thread
    {
        if (! on.load (std::memory_order_acquire)) return;
        const int p = pos.load(), cap = (int) ch[0].size(), m = std::min (n, cap - p);
        float peak = 0;
        for (int i = 0; i < m; ++i) { ch[0][(size_t) (p + i)] = l[i]; ch[1][(size_t) (p + i)] = r[i]; peak = std::max (peak, std::max (std::abs (l[i]), std::abs (r[i]))); }
        pos.store (p + m, std::memory_order_release);
        if (peak > 3.0e-4f) signal += m;          // about -70 dBFS
        if (p + m >= cap) on = false;             // full
    }
};

class PeqProcessor : public juce::AudioProcessor, private juce::Timer
{
public:
    PeqProcessor();
    ~PeqProcessor() override;

    void prepareToPlay (double sampleRate, int samplesPerBlock) override;
    void releaseResources() override {}
    bool isBusesLayoutSupported (const BusesLayout&) const override;
    void processBlock (juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return JucePlugin_Name; }
    bool acceptsMidi() const override { return false; }
    bool producesMidi() const override { return false; }
    double getTailLengthSeconds() const override { return 0.5; }
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}

    void getStateInformation (juce::MemoryBlock&) override;
    void setStateInformation (const void*, int) override;

    // from the editor (message thread)
    void setDspJson (const juce::String& json);          // { bands: [...], pre: dB }
    void setUiJson (const juce::String& json) { const juce::ScopedLock sl (stateLock); uiJson = json; }
    juce::String getUiJson() const { const juce::ScopedLock sl (stateLock); return uiJson; }
    juce::String getDspJson() const { const juce::ScopedLock sl (stateLock); return dspJson; }

    int editorW = 1280, editorH = 820;

    // listening aids (Audio mode, not saved): Original = EQ and gain bypassed; monitor 0 Stereo, 1 Mid, 2 Side, 3 Left only, 4 Right only
    void setMonitor (int mode, bool original) { monitor = juce::jlimit (0, 4, mode); listenOriginal = original; }

    // ----- Audio mode capture: this track (main input) + a reference (another instance, or the sidechain input)
    static constexpr int sidechainSource = -1;
    int getInstanceId() const { return instanceId; }
    juce::String getTrackName() const;
    juce::var listReferences() const;                 // other instances [{ id, name }] (+ sidechain)
    bool startCapture (int refSource);
    void stopCapture();                               // keeps the result (capA / capB) for the interface
    juce::var captureStatus() const;
    std::vector<float> capA[2], capB[2];
    double capFsA = 48000, capFsB = 48000;
    juce::String capNameB;
    void updateTrackProperties (const TrackProperties& p) override { const juce::ScopedLock sl (stateLock); trackName = p.name; }
    std::function<void()> onStateRestored;   // the editor reloads the interface (preset / session recall)

    // parsing + building, public for tests
    static std::vector<peq::Band> parseBands (const juce::var& v, double& preDb);
    static void buildNetwork (EqNetwork& net, const std::vector<peq::Band>& bands, double preDb, double fs);

private:
    void timerCallback() override;
    void rebuild();                       // builds into the inactive network and flags it for the audio thread
    void processChain (int place, float* x, int n, int ch);
    void processMain (juce::AudioBuffer<float>& buf);

    int instanceId = 0, capRef = sidechainSource;
    juce::String trackName;
    Recorder mainRec, scRec;
    int maxCaptureSamples() const { return (int) (fs * (fs > 96000 ? 45 : 90)); }

    juce::CriticalSection stateLock;
    juce::String uiJson, dspJson;
    std::vector<peq::Band> bands;
    double preDb = 0;

    std::unique_ptr<EqNetwork> nets[2];
    std::atomic<int> active { 0 };
    std::atomic<bool> pending { false }, dirty { false };
    double fs = 48000;
    bool prepared = false;

    // filter state per chain, per channel (Stereo uses 2 channels, the others 1), TDF-II z1/z2
    std::vector<double> z[peq::NUM_PLACES][2];
    juce::AudioBuffer<float> tmp, dry;
    std::atomic<int> monitor { 0 };
    std::atomic<bool> listenOriginal { false };
    float wetGain = 1.0f;   // ramps between Original (0) and With EQ (1)

    JUCE_DECLARE_WEAK_REFERENCEABLE (PeqProcessor)
    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (PeqProcessor)
};
