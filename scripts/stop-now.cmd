@echo off
setlocal
set "PYTHONUTF8=1"
for %%I in ("%~dp0..") do set "MAAPETIT_ROOT=%%~fI"
if exist "%MAAPETIT_ROOT%\python\python.exe" (
    "%MAAPETIT_ROOT%\python\python.exe" "%MAAPETIT_ROOT%\scripts\stop_now.py" %*
    exit /b %ERRORLEVEL%
)
python "%MAAPETIT_ROOT%\scripts\stop_now.py" %*
exit /b %ERRORLEVEL%
