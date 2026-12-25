@echo off
chcp 65001 >nul
setlocal EnableExtensions
title NAI RICE Docker 켜기 / 끄기
cd /d "%~dp0"

where docker >nul 2>&1
if errorlevel 1 goto :no_docker

docker info >nul 2>&1
if errorlevel 1 goto :docker_stopped

if not exist ".env" goto :no_env

set "RUNNING="
for /f "usebackq delims=" %%S in (`docker compose ps --status running --services 2^>nul`) do (
  if /i "%%S"=="nai-rice" set "RUNNING=1"
)

if defined RUNNING goto :do_stop

set "IMAGE_ID="
for /f "usebackq delims=" %%I in (`docker compose images -q nai-rice 2^>nul`) do (
  set "IMAGE_ID=%%I"
)

if defined IMAGE_ID goto :do_start

echo [NAI RICE] 첫 실행입니다. 이미지를 빌드하고 서버를 시작합니다...
docker compose up -d --build
if errorlevel 1 goto :failed
goto :started

:do_start
echo [NAI RICE] Docker 서버를 시작합니다...
docker compose up -d
if errorlevel 1 goto :failed
goto :started

:started
echo.
echo [NAI RICE] 서버를 시작했습니다.
echo 평소 Windows 작업 폴더를 공유 중이라면 Windows 데스크톱 앱은 종료해 두십시오.
echo.
docker compose exec -T tailscale tailscale serve status 2>nul
echo.
pause
exit /b 0

:do_stop
echo [NAI RICE] Docker 서버를 중지합니다...
docker compose stop
if errorlevel 1 goto :failed
echo.
echo [NAI RICE] 서버를 중지했습니다. 이제 Windows 데스크톱 앱을 실행할 수 있습니다.
echo.
pause
exit /b 0

:no_docker
echo [오류] Docker 명령을 찾을 수 없습니다. Docker Desktop을 먼저 설치하십시오.
echo.
pause
exit /b 1

:docker_stopped
echo [오류] Docker Desktop이 실행 중이지 않습니다. Docker Desktop을 먼저 실행하십시오.
echo.
pause
exit /b 1

:no_env
echo [오류] .env 파일이 없습니다. .env.example을 복사해 .env로 저장한 뒤 TS_AUTHKEY를 입력하십시오.
echo.
pause
exit /b 1

:failed
echo.
echo [오류] Docker 명령 실행에 실패했습니다. 위 메시지를 확인하십시오.
echo.
pause
exit /b 1
