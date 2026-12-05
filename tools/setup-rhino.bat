@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "REPO_ROOT=%%~fI"
if not defined RHINO_VERSION set "RHINO_VERSION=1.9.2"

set "RUNTIME_DIR=%REPO_ROOT%\.runtime\rhino"
set "JAR_PATH=%RUNTIME_DIR%\rhino-all-%RHINO_VERSION%.jar"
set "DOWNLOAD_URL=https://repo.maven.apache.org/maven2/org/mozilla/rhino-all/%RHINO_VERSION%/rhino-all-%RHINO_VERSION%.jar"

where java >nul 2>nul
if errorlevel 1 (
    echo [rhino] ERROR: Java 17 or newer is required. 1>&2
    exit /b 1
)

rem Do not launch a separate JVM for "java -version" on every run.
rem The actual Rhino invocation below is the authoritative Java runtime check.

if not exist "%JAR_PATH%" (
    if not exist "%RUNTIME_DIR%" mkdir "%RUNTIME_DIR%"
    echo [rhino] Downloading Rhino %RHINO_VERSION%...
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
      "$ErrorActionPreference = 'Stop'; Invoke-WebRequest -Uri '%DOWNLOAD_URL%' -OutFile '%JAR_PATH%.part'"
    if errorlevel 1 (
        if exist "%JAR_PATH%.part" del "%JAR_PATH%.part"
        exit /b 1
    )
    if not exist "%JAR_PATH%.part" (
        echo [rhino] ERROR: Download did not create the JAR. 1>&2
        exit /b 1
    )
    move /Y "%JAR_PATH%.part" "%JAR_PATH%" >nul
    if errorlevel 1 exit /b 1
)

echo %JAR_PATH%
endlocal
