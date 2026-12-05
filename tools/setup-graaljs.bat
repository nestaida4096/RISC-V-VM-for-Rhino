@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "REPO_ROOT=%%~fI"
set "COMPILER_CLASSPATH_FILE=%REPO_ROOT%\target\graaljs\compiler-classpath.txt"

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

call mvn --batch-mode --no-transfer-progress -q dependency:build-classpath -DincludeScope=runtime -DincludeTypes=jar -DincludeGroupIds=org.graalvm.compiler,org.graalvm.truffle,org.graalvm.sdk,org.graalvm.polyglot -Dmdep.outputFile="%COMPILER_CLASSPATH_FILE%"
if errorlevel 1 exit /b %ERRORLEVEL%

if not exist "%REPO_ROOT%\target\classes\GraalJsRunner.class" (
    echo [graaljs] ERROR: GraalJsRunner.class was not generated. 1>&2
    exit /b 1
)
if not exist "%REPO_ROOT%\target\graaljs\lib" (
    echo [graaljs] ERROR: GraalJS runtime dependencies were not copied. 1>&2
    exit /b 1
)
if not exist "%COMPILER_CLASSPATH_FILE%" (
    echo [graaljs] ERROR: Graal compiler module path was not generated. 1>&2
    exit /b 1
)

for %%A in ("%COMPILER_CLASSPATH_FILE%") do if %%~zA EQU 0 (
    echo [graaljs] ERROR: Graal compiler module path is empty. 1>&2
    exit /b 1
)

findstr /I /C:".pom" "%COMPILER_CLASSPATH_FILE%" >nul
if not errorlevel 1 (
    echo [graaljs] ERROR: Non-JAR artifact found in compiler module path. 1>&2
    exit /b 1
)

echo [graaljs] Runtime ready: %REPO_ROOT%\target\graaljs\lib
echo [graaljs] Compiler module path ready: %COMPILER_CLASSPATH_FILE%
endlocal & exit /b 0
