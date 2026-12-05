@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "REPO_ROOT=%%~fI"

call "%SCRIPT_DIR%setup-graaljs.bat"
if errorlevel 1 exit /b %ERRORLEVEL%

cd /d "%REPO_ROOT%"
java -cp "%REPO_ROOT%\target\classes;%REPO_ROOT%\target\graaljs\lib\*" GraalJsRunner %*
set "EXIT_CODE=%ERRORLEVEL%"
endlocal & exit /b %EXIT_CODE%
