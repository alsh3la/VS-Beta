@echo off
rem Builds app\VideoStudio.exe. Needs Node 22.12+ and Go 1.24+.
setlocal
cd /d "%~dp0editor" || exit /b 1
call npm ci || exit /b 1
call npm run build || exit /b 1
if exist "..\app\dist" rmdir /s /q "..\app\dist"
xcopy /e /i /q dist "..\app\dist" >nul || exit /b 1
cd ..\app || exit /b 1
go build -trimpath -ldflags "-s -w -H windowsgui -X main.version=local" -o VideoStudio.exe . || exit /b 1
echo Ready: %cd%\VideoStudio.exe
