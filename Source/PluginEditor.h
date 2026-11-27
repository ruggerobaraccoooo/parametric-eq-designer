#pragma once
#include <JuceHeader.h>
#include <deque>
#include "PluginProcessor.h"

// The plugin window shows the web tool itself (bundled HTML/CSS/JS) in a WebView.
// The page sends its bands to the processor; downloads and clipboard go through native calls.
class PeqEditor : public juce::AudioProcessorEditor, private juce::Timer
{
public:
    explicit PeqEditor (PeqProcessor&);
    ~PeqEditor() override;
    void resized() override;
    void paint (juce::Graphics& g) override { g.fillAll (juce::Colour (0xff0d0f12)); }

private:
    std::optional<juce::WebBrowserComponent::Resource> getResource (const juce::String& url);
    void queueSave (const juce::String& name, juce::MemoryBlock data);
    void nextSave();
    void timerCallback() override;
    void emit (const char* id, const juce::var& v) { if (web) web->emitEventIfBrowserIsVisible (id, v); }
    bool capturing = false;

    PeqProcessor& proc;
    std::unique_ptr<juce::WebBrowserComponent> web;
    struct PendingSave { juce::String name; juce::MemoryBlock data; };
    std::deque<PendingSave> saves;
    std::unique_ptr<juce::FileChooser> chooser;
    juce::File lastDir;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (PeqEditor)
};
