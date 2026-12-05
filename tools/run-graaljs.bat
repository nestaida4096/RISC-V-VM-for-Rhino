@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "REPO_ROOT=%%~fI"
set "COMPILER_CLASSPATH_FILE=%REPO_ROOT%\target\graaljs\compiler-classpath.txt"

call "%SCRIPT_DIR%setup-graaljs.bat"
if errorlevel 1 exit /b %ERRORLEVEL%

if not exist "%COMPILER_CLASSPATH_FILE%" (
    echo [graaljs] ERROR: Graal compiler module path is missing. 1>&2
    exit /b 1
)
set /p "COMPILER_MODULE_PATH="<"%COMPILER_CLASSPATH_FILE%"
if not defined COMPILER_MODULE_PATH (
    echo [graaljs] ERROR: Graal compiler module path is empty. 1>&2
    exit /b 1
)

cd /d "%REPO_ROOT%"
java ^
    -XX:+UnlockExperimentalVMOptions ^
    -XX:+EnableJVMCI ^
    -XX:+UseJVMCICompiler ^
    --upgrade-module-path="%COMPILER_MODULE_PATH%" ^
    -Dgraal.ShowConfiguration=info ^
    -cp "%REPO_ROOT%\target\classes;%REPO_ROOT%\target\graaljs\lib\*" ^
    GraalJsRunner %*
set "EXIT_CODE=%ERRORLEVEL%"
endlocal & exit /b %EXIT_CODE%
