@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "REPO_ROOT=%%~fI"

where java >nul 2>nul
if errorlevel 1 (
    echo [graaljs] ERROR: Java 21 or newer is required. 1>&2
    exit /b 1
)
where mvn >nul 2>nul
if errorlevel 1 (
    echo [graaljs] ERROR: Maven 3.8 or newer is required. 1>&2
    exit /b 1
)

for /f "tokens=3" %%V in ('java -XshowSettings:properties -version 2^>^&1 ^| findstr /C:"java.specification.version"') do set "JAVA_SPEC_VERSION=%%V"
if not defined JAVA_SPEC_VERSION (
    echo [graaljs] ERROR: Could not determine the Java version. 1>&2
    exit /b 1
)
if %JAVA_SPEC_VERSION% LSS 21 (
    echo [graaljs] ERROR: Java 21 or newer is required. Detected Java %JAVA_SPEC_VERSION%. 1>&2
    exit /b 1
)

cd /d "%REPO_ROOT%"
call mvn --batch-mode --no-transfer-progress -q -DskipTests package
if errorlevel 1 exit /b %ERRORLEVEL%

if not exist "%REPO_ROOT%\target\classes\GraalJsRunner.class" (
    echo [graaljs] ERROR: GraalJsRunner.class was not generated. 1>&2
    exit /b 1
)
if not exist "%REPO_ROOT%\target\graaljs\lib" (
    echo [graaljs] ERROR: GraalJS runtime dependencies were not copied. 1>&2
    exit /b 1
)

echo [graaljs] Runtime ready: %REPO_ROOT%\target\graaljs\lib
endlocal
