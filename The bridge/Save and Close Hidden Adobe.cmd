@echo off
setlocal
set "ROOT=%~dp0.."
"%ROOT%\Tools\In use\Python\python.exe" -I -B "%~dp0shared\quiet_launch.py" all --save-and-retire --manual-confirm
if errorlevel 1 echo Closure not confirmed. Check the reason above. Do not force quit or retry a pending request.
echo.
pause
