@echo off
chcp 65001 >nul
setlocal EnableExtensions
title NAI RICE Docker 업데이트 빌드
cd /d "%~dp0"

where docker >nul 2>&1
if errorlevel 1 goto :no_docker

docker info >nul 2>&1
if errorlevel 1 goto :docker_stopped

if not exist ".env" goto :no_env

echo [NAI RICE] 최신 코드로 Docker 이미지를 다시 빌드하고 서버를 시작합니다...
echo.
docker compose up -d --build
if errorlevel 1 goto :failed

echo.
echo [NAI RICE] 업데이트 빌드를 완료했습니다.
docker compose ps
echo.
docker compose exec -T tailscale tailscale serve status 2>nul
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
echo [오류] Docker 업데이트 빌드에 실패했습니다. 위 메시지를 확인하십시오.
echo.
pause
exit /b 1
