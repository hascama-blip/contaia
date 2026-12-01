@echo off
rem Levanta la copia LOCAL de Radar en Windows. Requiere Docker Desktop abierto.
rem   deploy\local\iniciar.bat            compila y arranca
rem   deploy\local\iniciar.bat detener    la apaga (los datos quedan en deploy\local\datos)
rem   deploy\local\iniciar.bat registro   muestra el registro de la app
setlocal
cd /d "%~dp0"
if /i "%1"=="detener" goto detener
if /i "%1"=="registro" goto registro
where docker >nul 2>nul
if errorlevel 1 goto sindocker
if exist .env goto arrancar
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0crear-env.ps1"
if errorlevel 1 goto fin
:arrancar
if not exist datos mkdir datos
echo == Compilando y arrancando: la primera vez tarda de 5 a 15 minutos...
docker compose -f docker-compose.yml up -d --build
if errorlevel 1 goto fin
echo == LISTO. Abre http://localhost:3000  - si aun no abre, espera un minuto y recarga.
goto fin
:detener
docker compose -f docker-compose.yml down
goto fin
:registro
docker compose -f docker-compose.yml logs -f --tail 100 web
goto fin
:sindocker
echo Falta Docker Desktop. Instalalo y abrelo: https://docs.docker.com/desktop/install/windows-install/
:fin
endlocal
