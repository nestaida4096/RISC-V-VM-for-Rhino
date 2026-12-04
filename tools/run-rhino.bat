@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "REPO_ROOT=%%~fI"

call "%SCRIPT_DIR%setup-rhino.bat"
if errorlevel 1 exit /b 1

set "JAR_PATH=%REPO_ROOT%\.runtime\rhino\rhino-all-%RHINO_VERSION%.jar"
if not defined RHINO_VERSION set "JAR_PATH=%REPO_ROOT%\.runtime\rhino\rhino-all-1.9.2.jar"

cd /d "%REPO_ROOT%"
java -jar "%JAR_PATH%" %*
set "EXIT_CODE=%ERRORLEVEL%"
endlocal & exit /b %EXIT_CODE%
