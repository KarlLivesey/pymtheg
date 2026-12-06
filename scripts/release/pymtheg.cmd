@echo off
rem SPDX-License-Identifier: MIT
rem Standalone launcher: runs the app with the Node.js runtime in this bundle.
setlocal
for %%I in ("%~dp0..") do set "PYMTHEG_BUNDLE=%%~fI"
"%PYMTHEG_BUNDLE%\node\node.exe" "%PYMTHEG_BUNDLE%\app\dist\cli\main.js" %*
exit /b %ERRORLEVEL%
