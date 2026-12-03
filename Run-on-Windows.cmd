@echo off
setlocal
rem Prefer Windows PowerShell's modules when launched from PowerShell 7.
set "PSModulePath=%SystemRoot%\System32\WindowsPowerShell\v1.0\Modules;%PSModulePath%"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0tools\Start-Preview.ps1"
exit /b %errorlevel%
