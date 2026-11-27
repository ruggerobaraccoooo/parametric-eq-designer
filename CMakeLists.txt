cmake_minimum_required(VERSION 3.22)
project(ParametricEQDesigner VERSION 1.0.0)

if(APPLE)
    set(CMAKE_OSX_ARCHITECTURES "arm64;x86_64" CACHE STRING "" FORCE)
    set(CMAKE_OSX_DEPLOYMENT_TARGET "11.0" CACHE STRING "" FORCE)
endif()
if(MSVC)
    set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")   # no VC++ runtime install needed
endif()
option(PEQ_COPY_PLUGINS "Copy the plugins to the user plug-in folders after building" ON)
set(PEQ_FORMATS VST3 Standalone)
if(APPLE)
    list(APPEND PEQ_FORMATS AU)   # Audio Units only exist on macOS
endif()

# JUCE 8: a local checkout (-DJUCE_DIR=...) or downloaded at configure time
set(JUCE_DIR "" CACHE PATH "Path to a JUCE 8 checkout (empty = download JUCE 8.0.4)")
if(JUCE_DIR AND EXISTS "${JUCE_DIR}/CMakeLists.txt")
    add_subdirectory(${JUCE_DIR} JUCE)
else()
    include(FetchContent)
    FetchContent_Declare(JUCE GIT_REPOSITORY https://github.com/juce-framework/JUCE.git GIT_TAG 8.0.4 GIT_SHALLOW TRUE)
    FetchContent_MakeAvailable(JUCE)
endif()

# The interface is the browser version in docs/ (also served by GitHub Pages).
# The plugin's index.html is generated from it: cache tags removed, plugin bridge added.
file(READ ${CMAKE_SOURCE_DIR}/docs/index.html PEQ_INDEX)
string(REGEX REPLACE "(style\\.css|app\\.js)\\?v=[0-9]+" "\\1" PEQ_INDEX "${PEQ_INDEX}")
string(REPLACE "<script src=\"app.js\"></script>" "<script src=\"app.js\"></script>\n<script src=\"bridge.js\"></script>" PEQ_INDEX "${PEQ_INDEX}")
file(WRITE ${CMAKE_BINARY_DIR}/web/index.html "${PEQ_INDEX}")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS ${CMAKE_SOURCE_DIR}/docs/index.html)
juce_add_binary_data(PeqWeb SOURCES ${CMAKE_BINARY_DIR}/web/index.html docs/style.css docs/app.js web/bridge.js)

juce_add_plugin(ParametricEQDesigner
    COMPANY_NAME "RB"
    BUNDLE_ID "com.rb.parametriceqdesigner"
    PLUGIN_MANUFACTURER_CODE Rbau
    PLUGIN_CODE Peqd
    FORMATS ${PEQ_FORMATS}
    PRODUCT_NAME "Parametric EQ Designer"
    IS_SYNTH FALSE
    NEEDS_MIDI_INPUT FALSE
    NEEDS_MIDI_OUTPUT FALSE
    AU_MAIN_TYPE kAudioUnitType_Effect
    VST3_CATEGORIES Fx EQ
    NEEDS_WEB_BROWSER TRUE        # Linux: WebKitGTK
    NEEDS_WEBVIEW2 TRUE           # Windows: WebView2, linked statically
    COPY_PLUGIN_AFTER_BUILD ${PEQ_COPY_PLUGINS})

juce_generate_juce_header(ParametricEQDesigner)
target_sources(ParametricEQDesigner PRIVATE Source/PluginProcessor.cpp Source/PluginEditor.cpp)
target_compile_features(ParametricEQDesigner PRIVATE cxx_std_17)
target_compile_definitions(ParametricEQDesigner PUBLIC
    JUCE_WEB_BROWSER=1
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
    JUCE_USE_WIN_WEBVIEW2_WITH_STATIC_LINKING=1)
target_link_libraries(ParametricEQDesigner
    PRIVATE PeqWeb juce::juce_audio_utils juce::juce_gui_extra
    PUBLIC juce::juce_recommended_config_flags juce::juce_recommended_lto_flags juce::juce_recommended_warning_flags)

# test tool: prints the C++ filter sections for a band list (compared against the web tool)
juce_add_console_app(PeqCoefTest PRODUCT_NAME "PeqCoefTest")
juce_generate_juce_header(PeqCoefTest)
target_sources(PeqCoefTest PRIVATE Tools/CoefTest.cpp)
target_compile_definitions(PeqCoefTest PRIVATE JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0)
target_link_libraries(PeqCoefTest PRIVATE juce::juce_core juce::juce_recommended_config_flags)

# test tool: runs the real processor on sine tests (routing, preamp, live changes, state)
juce_add_console_app(PeqProcessTest PRODUCT_NAME "PeqProcessTest" NEEDS_WEB_BROWSER TRUE NEEDS_WEBVIEW2 TRUE)
juce_generate_juce_header(PeqProcessTest)
target_sources(PeqProcessTest PRIVATE Tools/ProcessTest.cpp Source/PluginProcessor.cpp Source/PluginEditor.cpp)
target_compile_definitions(PeqProcessTest PRIVATE JUCE_WEB_BROWSER=1 JUCE_USE_CURL=0 JUCE_USE_WIN_WEBVIEW2_WITH_STATIC_LINKING=1 JucePlugin_Name="Parametric EQ Designer")
target_link_libraries(PeqProcessTest PRIVATE PeqWeb juce::juce_audio_utils juce::juce_gui_extra juce::juce_recommended_config_flags)
