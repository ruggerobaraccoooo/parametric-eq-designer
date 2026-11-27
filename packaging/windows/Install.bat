@echo off
rem Installs the Parametric EQ Designer VST3 into C:\Program Files\Common Files\VST3 (asks for administrator rights once).
net session >nul 2>&1
if %errorlevel% neq 0 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
set "DEST=%CommonProgramFiles%\VST3"
if not exist "%DEST%" mkdir "%DEST%"
if exist "%DEST%\Parametric EQ Designer.vst3" rmdir /s /q "%DEST%\Parametric EQ Designer.vst3"
xcopy /e /i /q /y "%~dp0Parametric EQ Designer.vst3" "%DEST%\Parametric EQ Designer.vst3" >nul
echo.
echo Installed: %DEST%\Parametric EQ Designer.vst3
echo Rescan plug-ins in your DAW.
echo.
pause
