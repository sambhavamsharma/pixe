@echo off
setlocal

rem Pixe has no separate backend process to start - Next.js serves the UI,
rem the API (tRPC), and the agent pipeline all from one process. The one
rem thing that genuinely runs outside it is Ollama, which the default local
rem provider (Settings > Provider > Ollama) talks to on localhost:11434. This
rem script makes sure that is up, then starts the app itself.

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

echo Starting the Pixe dev server on http://localhost:3001 ...
start "Pixe dev server" cmd /k "npm run dev -- -p 3001"

timeout /t 5 /nobreak >nul
start "" http://localhost:3001

endlocal
