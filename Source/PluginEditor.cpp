#include "PluginEditor.h"
#include "BinaryData.h"

static std::vector<std::byte> toBytes (const void* data, size_t size)
{
    std::vector<std::byte> v (size);
    std::memcpy (v.data(), data, size);
    return v;
}

PeqEditor::PeqEditor (PeqProcessor& p) : AudioProcessorEditor (&p), proc (p)
{
    lastDir = juce::File::getSpecialLocation (juce::File::userDesktopDirectory);

    auto opts = juce::WebBrowserComponent::Options{}
        .withBackend (juce::WebBrowserComponent::Options::Backend::webview2)   // Windows: Edge WebView2 (ignored elsewhere)
        .withWinWebView2Options (juce::WebBrowserComponent::Options::WinWebView2{}
                                     .withUserDataFolder (juce::File::getSpecialLocation (juce::File::tempDirectory).getChildFile ("ParametricEQDesigner"))
                                     .withStatusBarDisabled()
                                     .withBackgroundColour (juce::Colour (0xff0d0f12)))
        .withNativeIntegrationEnabled()
        .withKeepPageLoadedWhenBrowserIsHidden()
        .withResourceProvider ([this] (const juce::String& url) { return getResource (url); })
        .withEventListener ("peqDsp", [this] (const juce::var& v) { proc.setDspJson (v.toString()); })
        .withEventListener ("peqUi", [this] (const juce::var& v) { proc.setUiJson (v.toString()); })
        .withEventListener ("peqCopy", [] (const juce::var& v) { juce::SystemClipboard::copyTextToClipboard (v.toString()); })
        .withEventListener ("peqRefsGet", [this] (const juce::var&) {
            auto* o = new juce::DynamicObject();
            o->setProperty ("self", proc.getTrackName());
            o->setProperty ("list", proc.listReferences());
            emit ("peqRefs", juce::var (o));
        })
        .withEventListener ("peqCapStart", [this] (const juce::var& v) {
            capturing = proc.startCapture ((int) v.getProperty ("ref", PeqProcessor::sidechainSource));
            if (! capturing) emit ("peqCapError", "That track's plugin is gone. Pick the reference again.");
            else { emit ("peqCapStatus", proc.captureStatus()); startTimerHz (5); }
        })
        .withEventListener ("peqCapStop", [this] (const juce::var&) {
            capturing = false; stopTimer();
            proc.stopCapture();
            auto* o = new juce::DynamicObject();
            o->setProperty ("fsA", proc.capFsA);
            o->setProperty ("fsB", proc.capFsB);
            o->setProperty ("aLen", (int) proc.capA[0].size());
            o->setProperty ("bLen", (int) proc.capB[0].size());
            o->setProperty ("nameA", proc.getTrackName());
            o->setProperty ("nameB", proc.capNameB);
            emit ("peqCaptured", juce::var (o));
        })
        .withEventListener ("peqMonitor", [this] (const juce::var& v) {
            const auto m = v.getProperty ("mon", "st").toString();
            proc.setMonitor (m == "M" ? 1 : m == "S" ? 2 : m == "L" ? 3 : m == "R" ? 4 : 0, (bool) v.getProperty ("original", false));
        })
        .withEventListener ("peqSave", [this] (const juce::var& v) {
            juce::MemoryBlock mb;
            if (mb.fromBase64Encoding (v.getProperty ("b64", "").toString()))
                queueSave (v.getProperty ("name", "EQ.txt").toString(), std::move (mb));
        });

    web = std::make_unique<juce::WebBrowserComponent> (opts);
    addAndMakeVisible (*web);
    web->goToURL (juce::WebBrowserComponent::getResourceProviderRoot());

    proc.onStateRestored = [this] { if (web) web->goToURL (juce::WebBrowserComponent::getResourceProviderRoot()); };

    setResizable (true, true);
    setResizeLimits (720, 520, 3000, 2000);
    setSize (proc.editorW, proc.editorH);
}

PeqEditor::~PeqEditor()
{
    stopTimer();
    proc.onStateRestored = nullptr;
    proc.setMonitor (0, false);   // never leave the track bypassed or soloed when the window closes
}

void PeqEditor::timerCallback()
{
    if (capturing) emit ("peqCapStatus", proc.captureStatus());
}

void PeqEditor::resized()
{
    web->setBounds (getLocalBounds());
    proc.editorW = getWidth(); proc.editorH = getHeight();
}

std::optional<juce::WebBrowserComponent::Resource> PeqEditor::getResource (const juce::String& url)
{
    auto path = url.fromFirstOccurrenceOf ("/", false, false).upToFirstOccurrenceOf ("?", false, false);
    if (path.isEmpty()) path = "index.html";

    if (path == "state.json")
    {
        // the interface state saved with the session / preset
        auto ui = proc.getUiJson();
        auto s = (ui.isNotEmpty() ? ui : juce::String ("null")).toStdString();
        return juce::WebBrowserComponent::Resource { toBytes (s.data(), s.size()), "application/json" };
    }

    if (path == "capture.bin")
    {
        // captured audio, float32: this track L, R, then the reference L, R
        std::vector<std::byte> v;
        for (auto* c : { &proc.capA[0], &proc.capA[1], &proc.capB[0], &proc.capB[1] })
        {
            const auto* b = reinterpret_cast<const std::byte*> (c->data());
            v.insert (v.end(), b, b + c->size() * sizeof (float));
        }
        return juce::WebBrowserComponent::Resource { std::move (v), "application/octet-stream" };
    }

    for (int i = 0; i < BinaryData::namedResourceListSize; ++i)
        if (path == BinaryData::originalFilenames[i])
        {
            int size = 0;
            auto* data = BinaryData::getNamedResource (BinaryData::namedResourceList[i], size);
            const auto mime = path.endsWith (".html") ? "text/html" : path.endsWith (".css") ? "text/css" : "text/javascript";
            return juce::WebBrowserComponent::Resource { toBytes (data, (size_t) size), mime };
        }
    return std::nullopt;
}

void PeqEditor::queueSave (const juce::String& name, juce::MemoryBlock data)
{
    saves.push_back ({ name, std::move (data) });
    if (! chooser) nextSave();
}

void PeqEditor::nextSave()
{
    if (saves.empty()) { chooser.reset(); return; }
    const auto& s = saves.front();
    chooser = std::make_unique<juce::FileChooser> ("Save " + s.name, lastDir.getChildFile (juce::File::createLegalFileName (s.name)));
    juce::Component::SafePointer<PeqEditor> safe (this);   // made out here: MSVC reads `this` inside the nested lambda differently
    chooser->launchAsync (juce::FileBrowserComponent::saveMode | juce::FileBrowserComponent::canSelectFiles
                              | juce::FileBrowserComponent::warnAboutOverwriting,
                          [this, safe] (const juce::FileChooser& fc) {
                              auto f = fc.getResult();
                              if (f != juce::File() && ! saves.empty())
                              {
                                  f.replaceWithData (saves.front().data.getData(), saves.front().data.getSize());
                                  lastDir = f.getParentDirectory();
                              }
                              if (! saves.empty()) saves.pop_front();
                              juce::MessageManager::callAsync ([safe] { if (safe) safe->nextSave(); });
                          });
}
