@echo off
if exist C:\BuildTools\VC\Auxiliary\Build\vcvars64.bat call C:\BuildTools\VC\Auxiliary\Build\vcvars64.bat
cd /d "%~dp0.."
call npm run tauri build
