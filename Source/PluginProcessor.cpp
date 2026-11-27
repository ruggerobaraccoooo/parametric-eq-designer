#include "PluginProcessor.h"
#include "PluginEditor.h"

// every instance in this process (DAWs normally host all plugins in one process), so one instance can
// capture another's track as the match reference
namespace
{
    juce::CriticalSection registryLock;
    std::vector<PeqProcessor*> registry;
    int nextInstanceId = 1;
}

PeqProcessor::PeqProcessor()
    : AudioProcessor (BusesProperties().withInput ("Input", juce::AudioChannelSet::stereo(), true)
                                       .withOutput ("Output", juce::AudioChannelSet::stereo(), true)
                                       .withInput ("Sidechain", juce::AudioChannelSet::stereo(), false))
{
    {
        const juce::ScopedLock sl (registryLock);
        instanceId = nextInstanceId++;
        registry.push_back (this);
    }
    nets[0] = std::make_unique<EqNetwork>();
    nets[1] = std::make_unique<EqNetwork>();
    for (auto& zz : z) for (auto& v : zz) v.assign (EqNetwork::maxSections * 2, 0.0);
    startTimerHz (60);
}

PeqProcessor::~PeqProcessor()
{
    stopTimer();
    const juce::ScopedLock sl (registryLock);
    registry.erase (std::remove (registry.begin(), registry.end(), this), registry.end());
}

bool PeqProcessor::isBusesLayoutSupported (const BusesLayout& l) const
{
    const auto in = l.getMainInputChannelSet(), out = l.getMainOutputChannelSet();
    if (! (in == out && (out == juce::AudioChannelSet::mono() || out == juce::AudioChannelSet::stereo()))) return false;
    if (l.inputBuses.size() > 1)
    {
        const auto sc = l.getChannelSet (true, 1);
        if (! (sc.isDisabled() || sc == juce::AudioChannelSet::mono() || sc == juce::AudioChannelSet::stereo())) return false;
    }
    return true;
}

juce::String PeqProcessor::getTrackName() const
{
    const juce::ScopedLock sl (stateLock);
    return trackName.isNotEmpty() ? trackName : "EQ Designer " + juce::String (instanceId);
}

juce::var PeqProcessor::listReferences() const
{
    juce::Array<juce::var> out;
    {
        const juce::ScopedLock sl (registryLock);
        for (auto* p : registry)
            if (p != this)
            {
                auto* o = new juce::DynamicObject();
                o->setProperty ("id", p->instanceId);
                o->setProperty ("name", p->getTrackName());
                out.add (juce::var (o));
            }
    }
    auto* sc = new juce::DynamicObject();
    sc->setProperty ("id", sidechainSource);
    sc->setProperty ("name", "Sidechain input");
    sc->setProperty ("enabled", getBusCount (true) > 1 && getBus (true, 1)->isEnabled());
    out.add (juce::var (sc));
    return out;
}

bool PeqProcessor::startCapture (int refSource)
{
    capRef = refSource;
    if (refSource == sidechainSource) scRec.start (maxCaptureSamples());
    else
    {
        const juce::ScopedLock sl (registryLock);
        auto it = std::find_if (registry.begin(), registry.end(), [&] (PeqProcessor* p) { return p->instanceId == refSource && p != this; });
        if (it == registry.end()) return false;
        (*it)->mainRec.start ((*it)->maxCaptureSamples());
    }
    mainRec.start (maxCaptureSamples());
    return true;
}

static void takeRecording (Recorder& r, std::vector<float> (&dst)[2])
{
    r.on = false;
    const int n = r.pos.load (std::memory_order_acquire);
    for (int c = 0; c < 2; ++c) dst[c].assign (r.ch[c].begin(), r.ch[c].begin() + n);
}

void PeqProcessor::stopCapture()
{
    takeRecording (mainRec, capA);
    capFsA = fs;
    for (auto& c : capB) c.clear();
    if (capRef == sidechainSource) { takeRecording (scRec, capB); capFsB = fs; capNameB = "Sidechain input"; }
    else
    {
        const juce::ScopedLock sl (registryLock);
        for (auto* p : registry)
            if (p->instanceId == capRef && p != this) { takeRecording (p->mainRec, capB); capFsB = p->fs; capNameB = p->getTrackName(); }
    }
    // free the recording buffers
    for (auto* r : { &mainRec, &scRec }) for (auto& c : r->ch) { std::vector<float>().swap (c); }
}

juce::var PeqProcessor::captureStatus() const
{
    auto* o = new juce::DynamicObject();
    o->setProperty ("recording", mainRec.on.load());
    o->setProperty ("a", mainRec.pos.load() / fs);
    o->setProperty ("aSignal", mainRec.signal.load() / fs);
    double b = 0, bSig = 0;
    if (capRef == sidechainSource) { b = scRec.pos.load() / fs; bSig = scRec.signal.load() / fs; }
    else
    {
        const juce::ScopedLock sl (registryLock);
        for (auto* p : registry)
            if (p->instanceId == capRef && p != this) { b = p->mainRec.pos.load() / p->fs; bSig = p->mainRec.signal.load() / p->fs; }
    }
    o->setProperty ("b", b);
    o->setProperty ("bSignal", bSig);
    o->setProperty ("max", maxCaptureSamples() / fs);
    return juce::var (o);
}

std::vector<peq::Band> PeqProcessor::parseBands (const juce::var& v, double& pre)
{
    std::vector<peq::Band> out;
    pre = (double) v.getProperty ("pre", 0.0);
    if (auto* arr = v.getProperty ("bands", juce::var()).getArray())
        for (auto& b : *arr)
        {
            const int t = peq::typeFromString (b.getProperty ("type", "PK").toString().toStdString());
            if (t < 0) continue;
            peq::Band band;
            band.type = t;
            band.f = (double) b.getProperty ("f", 1000.0);
            band.g = (double) b.getProperty ("g", 0.0);
            band.q = juce::jmax (0.01, (double) b.getProperty ("q", 1.0));
            band.slope = (int) b.getProperty ("slope", 12);
            band.place = peq::placeFromString (b.getProperty ("place", "ST").toString().toStdString());
            band.on = (bool) b.getProperty ("on", true);
            if (std::isfinite (band.f) && std::isfinite (band.g) && std::isfinite (band.q)) out.push_back (band);
        }
    if (! std::isfinite (pre)) pre = 0;
    return out;
}

void PeqProcessor::buildNetwork (EqNetwork& net, const std::vector<peq::Band>& bands, double pre, double rate)
{
    for (auto& c : net.chain) c.n = 0;
    for (const auto& b : bands)
    {
        if (! b.on) continue;
        auto& c = net.chain[b.place];
        for (const auto& s : peq::filterSections (b, rate))
            if (c.n < EqNetwork::maxSections) c.c[c.n++] = s;
    }
    net.hasMS = net.chain[peq::PM].n || net.chain[peq::PS].n;
    net.hasLR = net.chain[peq::PL].n || net.chain[peq::PR].n;
    net.preampGain = std::pow (10.0, juce::jlimit (-60.0, 24.0, pre) / 20);
}

void PeqProcessor::setDspJson (const juce::String& json)
{
    double pre = 0;
    auto parsed = parseBands (juce::JSON::parse (json), pre);
    {
        const juce::ScopedLock sl (stateLock);
        dspJson = json; bands = std::move (parsed); preDb = pre;
    }
    dirty = true;
    if (juce::MessageManager::getInstance()->isThisTheMessageThread()) timerCallback();
}

void PeqProcessor::rebuild()
{
    std::vector<peq::Band> b; double pre;
    { const juce::ScopedLock sl (stateLock); b = bands; pre = preDb; }
    buildNetwork (*nets[1 - active.load()], b, pre, fs);
    pending.store (true, std::memory_order_release);
}

void PeqProcessor::timerCallback()
{
    // only write the inactive network once the audio thread has picked up the previous one
    if (dirty && ! pending.load (std::memory_order_acquire)) { dirty = false; rebuild(); }
}

void PeqProcessor::prepareToPlay (double sampleRate, int samplesPerBlock)
{
    // audio is stopped here: build both networks directly
    fs = sampleRate;
    std::vector<peq::Band> b; double pre;
    { const juce::ScopedLock sl (stateLock); b = bands; pre = preDb; }
    buildNetwork (*nets[0], b, pre, fs);
    buildNetwork (*nets[1], b, pre, fs);
    active = 0; pending = false; dirty = false;
    for (auto& zz : z) for (auto& v : zz) std::fill (v.begin(), v.end(), 0.0);
    tmp.setSize (2, juce::jmax (1, samplesPerBlock));
    dry.setSize (2, juce::jmax (1, samplesPerBlock));
    wetGain = listenOriginal ? 0.0f : 1.0f;
    prepared = true;
}

void PeqProcessor::processChain (int place, float* x, int n, int ch)
{
    const auto& c = nets[active.load (std::memory_order_relaxed)]->chain[place];
    double* st = z[place][ch].data();
    for (int s = 0; s < c.n; ++s)
    {
        const auto k = c.c[s];
        double z1 = st[2 * s], z2 = st[2 * s + 1];
        for (int i = 0; i < n; ++i)
        {
            const double in = x[i], y = k.b0 * in + z1;
            z1 = k.b1 * in - k.a1 * y + z2;
            z2 = k.b2 * in - k.a2 * y;
            x[i] = (float) y;
        }
        if (! (std::isfinite (z1) && std::isfinite (z2)))   // a NaN / inf from the host must not lock the filter up
        {
            z1 = z2 = 0;
            for (int i = 0; i < n; ++i) if (! std::isfinite (x[i])) x[i] = 0.0f;
        }
        st[2 * s] = z1; st[2 * s + 1] = z2;
    }
}

void PeqProcessor::processBlock (juce::AudioBuffer<float>& buf, juce::MidiBuffer&)
{
    juce::ScopedNoDenormals nd;
    // sidechain: only recorded (reference for the match), never heard
    if (getBusCount (true) > 1 && getBus (true, 1)->isEnabled() && scRec.on.load())
    {
        auto sc = getBusBuffer (buf, true, 1);
        if (sc.getNumChannels() > 0)
            scRec.write (sc.getReadPointer (0), sc.getReadPointer (juce::jmin (1, sc.getNumChannels() - 1)), sc.getNumSamples());
    }
    auto mainIn = getBusBuffer (buf, true, 0);
    if (mainRec.on.load() && mainIn.getNumChannels() > 0)
        mainRec.write (mainIn.getReadPointer (0), mainIn.getReadPointer (juce::jmin (1, mainIn.getNumChannels() - 1)), mainIn.getNumSamples());

    auto out = getBusBuffer (buf, false, 0);
    const int n = out.getNumSamples(), chans = juce::jmin (out.getNumChannels(), 2);
    const float wetTarget = listenOriginal.load() ? 0.0f : 1.0f;
    const bool needDry = wetTarget < 1.0f || wetGain < 1.0f;
    if (needDry)
    {
        if (dry.getNumSamples() < n) dry.setSize (2, n, false, false, true);
        for (int c = 0; c < chans; ++c) dry.copyFrom (c, 0, out, c, 0, n);
    }
    processMain (out);   // always runs, so the filters stay warm while listening to the original
    if (needDry)
        for (int c = 0; c < chans; ++c)
        {
            float* y = out.getWritePointer (c);
            const float* d = dry.getReadPointer (c);
            for (int i = 0; i < n; ++i)
            {
                const float g = wetGain + (wetTarget - wetGain) * (float) (i + 1) / (float) n;   // one-block crossfade
                y[i] = g * y[i] + (1.0f - g) * d[i];
            }
        }
    wetGain = wetTarget;

    // monitor: hear Mid, Side, or one side only (out of its own speaker)
    if (chans == 2 && monitor.load() != 0)
    {
        float* l = out.getWritePointer (0);
        float* r = out.getWritePointer (1);
        switch (monitor.load())
        {
            case 1: for (int i = 0; i < n; ++i) { const float m = 0.5f * (l[i] + r[i]); l[i] = r[i] = m; } break;
            case 2: for (int i = 0; i < n; ++i) { const float sd = 0.5f * (l[i] - r[i]); l[i] = sd; r[i] = sd; } break;
            case 3: std::fill (r, r + n, 0.0f); break;
            case 4: std::fill (l, l + n, 0.0f); break;
            default: break;
        }
    }
    for (int c = getMainBusNumOutputChannels(); c < buf.getNumChannels(); ++c) buf.clear (c, 0, buf.getNumSamples());
}

void PeqProcessor::processMain (juce::AudioBuffer<float>& buf)
{
    const int n = buf.getNumSamples(), chans = juce::jmin (buf.getNumChannels(), 2);
    if (n == 0 || chans == 0) return;

    if (pending.load (std::memory_order_acquire))
    {
        // swap in the new network; keep filter state where a chain keeps its section count (no clicks while dragging)
        const int old = active.load(), nu = 1 - old;
        for (int p = 0; p < peq::NUM_PLACES; ++p)
            if (nets[nu]->chain[p].n != nets[old]->chain[p].n)
                for (auto& v : z[p]) std::fill (v.begin(), v.end(), 0.0);
        active.store (nu);
        pending.store (false, std::memory_order_release);
    }
    const auto& net = *nets[active.load()];
    if (tmp.getNumSamples() < n) tmp.setSize (2, n, false, false, true);   // only if the host exceeds its block size

    float* L = buf.getWritePointer (0);
    float* R = chans > 1 ? buf.getWritePointer (1) : nullptr;

    processChain (peq::ST, L, n, 0);
    if (R) processChain (peq::ST, R, n, 1);

    if (net.hasMS || net.hasLR)
    {
        float* l = tmp.getWritePointer (0);
        float* r = tmp.getWritePointer (1);
        for (int i = 0; i < n; ++i) { l[i] = L[i]; r[i] = R ? R[i] : L[i]; }   // mono: L = R
        if (net.hasMS)
        {
            for (int i = 0; i < n; ++i) { const float m = 0.5f * (l[i] + r[i]), s = 0.5f * (l[i] - r[i]); l[i] = m; r[i] = s; }
            processChain (peq::PM, l, n, 0);
            processChain (peq::PS, r, n, 0);
            for (int i = 0; i < n; ++i) { const float m = l[i], s = r[i]; l[i] = m + s; r[i] = m - s; }
        }
        if (net.hasLR) { processChain (peq::PL, l, n, 0); processChain (peq::PR, r, n, 0); }
        if (R) { std::copy (l, l + n, L); std::copy (r, r + n, R); }
        else for (int i = 0; i < n; ++i) L[i] = 0.5f * (l[i] + r[i]);
    }

    if (net.preampGain != 1.0)
        for (int c = 0; c < chans; ++c) buf.applyGain (c, 0, n, (float) net.preampGain);
}

juce::AudioProcessorEditor* PeqProcessor::createEditor() { return new PeqEditor (*this); }

void PeqProcessor::getStateInformation (juce::MemoryBlock& dest)
{
    juce::ValueTree t ("PEQ");
    t.setProperty ("version", 1, nullptr);
    {
        const juce::ScopedLock sl (stateLock);
        t.setProperty ("dsp", dspJson, nullptr);
        t.setProperty ("ui", uiJson, nullptr);
    }
    t.setProperty ("w", editorW, nullptr);
    t.setProperty ("h", editorH, nullptr);
    juce::MemoryOutputStream os (dest, false);
    t.writeToStream (os);
}

void PeqProcessor::setStateInformation (const void* data, int size)
{
    auto t = juce::ValueTree::readFromData (data, (size_t) size);
    if (! t.hasType ("PEQ")) return;
    editorW = t.getProperty ("w", editorW);
    editorH = t.getProperty ("h", editorH);
    setUiJson (t.getProperty ("ui", "").toString());
    setDspJson (t.getProperty ("dsp", "").toString());
    if (! prepared)
    {
        const juce::ScopedLock sl (stateLock);
        buildNetwork (*nets[0], bands, preDb, fs); buildNetwork (*nets[1], bands, preDb, fs); pending = false; dirty = false;
    }
    juce::MessageManager::callAsync ([safe = juce::WeakReference<PeqProcessor> (this)] { if (safe != nullptr && safe->onStateRestored) safe->onStateRestored(); });
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new PeqProcessor(); }
