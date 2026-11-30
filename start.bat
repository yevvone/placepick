@echo off
chcp 65001 > nul
echo PlacePick 서버를 시작합니다...
if not exist .env (
  copy .env.example .env > nul
  echo .env 파일을 만들었어요. 키를 채운 뒤 다시 실행해 주세요.
  notepad .env
  pause
  exit /b
)
if not exist node_modules (
  echo 의존성을 설치합니다...
  call npm install
)
call npm start
pause
