// PeqCoefTest <bands.json> <fs>: prints the C++ filter sections per band as JSON,
// to compare against the web tool's filterSections().
#include <JuceHeader.h>
#include "../Source/EqMath.h"

int main (int argc, char** argv)
{
    if (argc < 3) { std::cerr << "usage: PeqCoefTest bands.json fs\n"; return 1; }
    const auto v = juce::JSON::parse (juce::File (juce::String (argv[1])).loadFileAsString());
    const double fs = juce::String (argv[2]).getDoubleValue();
    juce::Array<juce::var> out;
    for (auto& b : *v.getArray())
    {
        peq::Band band;
        band.type = peq::typeFromString (b["type"].toString().toStdString());
        band.f = b["f"]; band.g = b["g"]; band.q = b["q"]; band.slope = b["slope"];
        juce::Array<juce::var> secs;
        for (auto& c : peq::filterSections (band, fs))
            secs.add (juce::Array<juce::var> { c.b0, c.b1, c.b2, c.a1, c.a2 });
        out.add (secs);
    }
    std::cout << juce::JSON::toString (out, true, 15) << "\n";
    return 0;
}
