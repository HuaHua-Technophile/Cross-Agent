@echo off
setlocal
cd /d "%~dp0" || exit /b 1
call Chat-Install.cmd launch
exit /b %errorlevel%
