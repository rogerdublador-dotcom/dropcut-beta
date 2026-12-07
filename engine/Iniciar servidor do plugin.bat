@echo off
setlocal
cd /d "%~dp0"

title Servidor do Plugin
echo Iniciando o servidor do plugin...
echo Pasta do projeto: %CD%
echo.

where node >nul 2>&1
if errorlevel 1 (
    echo [ERRO] Node.js nao foi encontrado. Instale o Node.js e tente novamente.
    pause
    exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
    echo [ERRO] npm nao foi encontrado. Verifique a instalacao do Node.js.
    pause
    exit /b 1
)

if not exist "package.json" (
    echo [ERRO] package.json nao encontrado nesta pasta.
    echo Salve este inicializador na pasta raiz do projeto Node.js.
    pause
    exit /b 1
)

npm start
set "serverExitCode=%ERRORLEVEL%"

if not "%serverExitCode%"=="0" (
    echo.
    echo [ERRO] O servidor foi encerrado com codigo %serverExitCode%.
    pause
)

exit /b %serverExitCode%
