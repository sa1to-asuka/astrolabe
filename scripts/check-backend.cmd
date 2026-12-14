@echo off
call C:\BuildTools\VC\Auxiliary\Build\vcvars64.bat
cd /d "%~dp0..\src-tauri"
cargo test
