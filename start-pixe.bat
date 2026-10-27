@echo off
setlocal

rem Starts Pixe for everyday use: Ollama if it is installed and not running
rem (the local provider talks to it on localhost:11434), then a production
rem build of the web server plus the worker process that runs builds - see
rem scripts/start-pixe.mjs. The first start, and any start after the code
rem changed, builds first and takes a few minutes.

cd /d "%~dp0"

echo ===============================
echo  Starting Pixe
echo ===============================

where ollama >nul 2>nul
if %errorlevel%==0 (
    tasklist /fi "imagename eq ollama.exe" 2>nul | find /i "ollama.exe" >nul
    if errorlevel 1 (
        echo Starting Ollama...
        start "Ollama" /min cmd /c "ollama serve"
        timeout /t 2 /nobreak >nul
    ) else (
        echo Ollama is already running.
    )
) else (
    echo Ollama not found on PATH - skipping ^(install from https://ollama.com if you want local models^).
)

echo Starting Pixe on http://localhost:3001 (web server + worker) ...
start "Pixe" cmd /k "npm run pixe"

rem Wait for the server to answer before opening the browser - a build can take minutes.
:wait
timeout /t 3 /nobreak >nul
curl -s -o nul http://localhost:3001 || goto wait
start "" http://localhost:3001

endlocal
