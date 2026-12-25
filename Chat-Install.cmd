@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
set "CHANGED="
set "ACTION=install"
if /I "%~1"=="launch" set "ACTION=launch"
call :need node.exe OpenJS.NodeJS.LTS || goto fail
call :need pwsh.exe Microsoft.PowerShell || goto fail
call :need pnpm pnpm.pnpm || goto fail
call :need uv.exe astral-sh.uv || goto fail
if defined CHANGED (
  powershell.exe -NoProfile -Command "$env:Path=[Environment]::GetEnvironmentVariable('Path','Machine')+';'+[Environment]::GetEnvironmentVariable('Path','User')+';'+$env:Path; if(-not (Get-Command node.exe -ErrorAction SilentlyContinue)){exit 1}; node.exe setup.cjs chat %ACTION%; exit $LASTEXITCODE" || goto fail
  goto done
)
node setup.cjs chat %ACTION% || goto fail
:done
if "%ACTION%"=="launch" exit /b 0
echo Next: Chat-Configure.cmd then Chat-Start.cmd
pause
exit /b 0

:fail
echo Check integrations\openagents\README.md for troubleshooting.
pause
exit /b 1

:need
where.exe /q "%~1"
if not errorlevel 1 exit /b 0
where.exe /q winget.exe
if errorlevel 1 (
  echo Missing %~2. Install it or enable Windows App Installer.
  exit /b 1
)
winget show --source winget --exact --id "%~2" || exit /b 1
choice /C YN /N /M "Install the prerequisite %~2 with WinGet? [Y/N] "
if errorlevel 2 exit /b 1
winget install --source winget --exact --id "%~2" || exit /b 1
winget list --exact --id "%~2" || exit /b 1
set "CHANGED=1"
exit /b 0
