@echo off
REM DATA GURU — Windows convenience wrapper for the cross-platform launcher
cd /d "%~dp0"
node scripts\start.mjs %*
