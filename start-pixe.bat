@echo off
setlocal

rem Runs Pixe end to end, from a fresh clone or an existing one. Double-click it.
rem
rem   1. checks Node.js is installed
rem   2. creates .env from .env.example if there is none
rem   3. installs packages if they are missing or package.json changed
rem   4. creates or updates the database (prisma db push)
rem   5. starts Ollama and makes Pixe's local models if they are missing
rem      (asks first - they are a few GB to download)
rem   6. starts Pixe (web server + worker, see scripts/start-pixe.mjs) in its own
rem      window, waits until it answers, and opens http://localhost:3001
rem
rem The first start, and any start after the code changed, builds Pixe first and
rem takes a few minutes. Close the "Pixe" window to stop it.
rem
rem   start-pixe.bat dev   runs the development server instead (no production
rem                        build, starts faster, reloads when code changes)

cd /d "%~dp0"
set "PIXE_URL=http://localhost:3001"
set "PIXE_CMD=npm run pixe"
if /i "%~1"=="dev" set "PIXE_CMD=npm run dev -- -p 3001"

echo ===============================
echo  Starting Pixe
echo ===============================
echo.

rem --- Already running? Just open it. ----------------------------------------
curl -s -o nul "%PIXE_URL%" && (
    echo Pixe is already running.
    start "" "%PIXE_URL%"
    goto :done
)

rem --- 1. Node.js ------------------------------------------------------------
where node >nul 2>nul || (
    echo Node.js is not installed. Install the LTS version from https://nodejs.org and run this again.
    goto :fail
)
for /f "delims=" %%v in ('node -v') do echo [1/6] Node.js %%v found.

rem --- 2. .env ---------------------------------------------------------------
if exist ".env" (
    echo [2/6] .env found.
) else (
    copy /y ".env.example" ".env" >nul || goto :fail
    echo [2/6] Created .env from .env.example ^(local models, no keys needed^).
)

rem --- 3. Packages -----------------------------------------------------------
rem npm writes node_modules\.package-lock.json on every install, so a
rem package.json newer than it means the packages are out of date.
set "NEED_INSTALL="
if not exist "node_modules\.package-lock.json" set "NEED_INSTALL=1"
if not defined NEED_INSTALL (
    node -e "const s=require('fs').statSync;process.exit(s('package.json').mtimeMs>s('node_modules/.package-lock.json').mtimeMs?1:0)" || set "NEED_INSTALL=1"
)
if defined NEED_INSTALL (
    echo [3/6] Installing packages - this takes a few minutes the first time...
    call npm install || goto :fail
) else (
    echo [3/6] Packages are installed.
)

rem --- 4. Database -----------------------------------------------------------
echo [4/6] Updating the database...
call npx prisma db push --skip-generate >nul 2>&1 || (
    echo Database update failed. Running it again to show the error:
    call npx prisma db push --skip-generate
    goto :fail
)

rem --- 5. Ollama and local models -------------------------------------------
where ollama >nul 2>nul || (
    echo [5/6] Ollama is not installed - skipping local models.
    echo       Install it from https://ollama.com, or add a cloud key in Pixe's Settings.
    goto :start
)
curl -s -o nul http://127.0.0.1:11434/api/tags && (
    echo [5/6] Ollama is already running.
    goto :models
)
echo [5/6] Starting Ollama...
start "Ollama" /min cmd /c "ollama serve"
set /a TRIES=0
:wait_ollama
timeout /t 1 /nobreak >nul
curl -s -o nul http://127.0.0.1:11434/api/tags && goto :models
set /a TRIES+=1
if %TRIES% lss 20 goto :wait_ollama
echo       Ollama did not start - continuing without it.
goto :start

:models
call :ensure_model pixe-qwen3:4b ollama\pixe-qwen3-4b.Modelfile "chat and websites, about 2.5 GB"
call :ensure_model pixe-qwen2.5-coder:7b ollama\pixe-qwen2.5-coder-7b.Modelfile "editing repos, about 4.7 GB"

rem --- 6. Pixe ---------------------------------------------------------------
:start
echo [6/6] Starting Pixe ^(web server + worker^) in its own window...
start "Pixe" cmd /k "%PIXE_CMD%"

echo       Waiting for %PIXE_URL% - a build can take a few minutes.
echo       If the "Pixe" window shows an error, close this one and fix that first.
set /a TRIES=0
:wait_pixe
timeout /t 3 /nobreak >nul
curl -s -o nul "%PIXE_URL%" && goto :open
set /a TRIES+=1
rem 200 tries x 3 s = 10 minutes.
if %TRIES% lss 200 goto :wait_pixe
echo Pixe did not answer after 10 minutes. Check the "Pixe" window for errors.
goto :fail

:open
echo.
echo Pixe is running at %PIXE_URL%
start "" "%PIXE_URL%"
goto :done

rem --- Makes one of Pixe's local models if Ollama does not have it yet. -----
rem %1 model name, %2 Modelfile, %3 what it is for.
:ensure_model
ollama list 2>nul | findstr /b /i /c:"%~1 " >nul && (
    echo       %~1 is ready.
    exit /b 0
)
echo       %~1 is missing ^(%~3^).
choice /c YN /n /m "      Download and set it up now? [Y/N] "
if errorlevel 2 (
    echo       Skipped. Pixe will offer the models Ollama does have.
    exit /b 0
)
rem The Modelfile's FROM line names the base model to download.
for /f "tokens=2" %%m in ('findstr /b /i "FROM" "%~2"') do ollama pull %%m
ollama create %~1 -f "%~2" || echo       Could not create %~1 - continuing without it.
exit /b 0

:fail
echo.
echo Pixe did not start. See the message above.
pause
endlocal
exit /b 1

:done
endlocal
exit /b 0
