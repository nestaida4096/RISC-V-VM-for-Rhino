@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "REPO_ROOT=%%~fI"
cd /d "%REPO_ROOT%"

for %%T in (tests\rv32-smoke.js tests\linux-boot-prepare-smoke.js tests\linux-machine-init-smoke.js) do (
    echo.
    echo ===== Rhino: %%T =====
    call tools\run-rhino.bat "%%T"
    if errorlevel 1 exit /b %ERRORLEVEL%
)

for %%T in (tests\rv32-smoke.js tests\linux-boot-prepare-smoke.js tests\linux-machine-init-smoke.js) do (
    echo.
    echo ===== GraalJS: %%T =====
    call tools\run-graaljs.bat "%%T"
    if errorlevel 1 exit /b %ERRORLEVEL%
)

echo.
echo PASS: all smoke/integration tests completed on Rhino and GraalJS.
endlocal
