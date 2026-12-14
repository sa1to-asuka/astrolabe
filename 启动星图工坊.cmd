@echo off
cd /d "%~dp0"
if exist "release\portable\astrolabe.exe" (
    start "" "release\portable\astrolabe.exe"
) else if exist "src-tauri\target\release\astrolabe.exe" (
    start "" "src-tauri\target\release\astrolabe.exe"
) else if exist "src-tauri\target\debug\astrolabe.exe" (
    start "" "src-tauri\target\debug\astrolabe.exe"
) else (
    echo Astrolabe executable not found. Run scripts\build-desktop.cmd first.
    pause
)
