@echo off
setlocal
title Grab helper
cd /d "%~dp0"

echo.
echo  Grab helper
echo  -----------
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo  ERROR: Node.js was not found in PATH.
  echo  Install Node.js 20 or newer, then run this file again.
  echo.
  pause
  exit /b 1
)

where yt-dlp >nul 2>nul
if errorlevel 1 (
  echo  WARNING: yt-dlp was not found in PATH.
  echo  The extension will open, but downloads cannot start.
  echo.
)

where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo  WARNING: FFmpeg was not found in PATH.
  echo  Video and audio may not merge into an MP4.
  echo.
)

echo  Starting on http://127.0.0.1:8787
echo  Downloads go to %%USERPROFILE%%\Downloads\Grab by default.
echo  Keep this window open while using Grab.
echo.

node helper\server.mjs
set "GRAB_EXIT=%ERRORLEVEL%"

echo.
if not "%GRAB_EXIT%"=="0" (
  echo  The helper stopped with exit code %GRAB_EXIT%.
  echo  If the port is already in use, another helper window is probably open.
) else (
  echo  Helper stopped.
)
echo.
pause
