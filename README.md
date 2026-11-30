# PlacePick

인스타에서 저장만 해 두고 정작 안 가게 되는 곳들, 이제 지도에 모아 두고 가 봐요.

- **캡처나 링크를 붙여 넣으면 자동 저장**: 인스타 게시물 캡처를 Ctrl+V(또는 끌어다 놓기)하거나 링크를 붙여 넣으면, 글자를 읽고(OCR) 네이버 장소 검색으로 가게를 찾아 바로 지도에 저장해요. 애매하면 후보를 보여 주고 고르게 해요.
- **지금 가기 좋은 곳 추천**: 내 위치, 현재 날씨, 시간대를 보고 저장한 곳 중에서 골라 줘요. 비 오면 실내, 맑고 선선하면 공원 같은 야외, 점심·저녁엔 식당, 오후엔 카페를 먼저 보여 주고, 아직 안 가 본 곳을 우선해요.
- **내 장소 관리**: 가 본 곳 체크, 안 가 본 곳만 보기, 가까운순 정렬, 원본 게시물 링크.

## 실행하기

Node.js 20 이상이 필요해요.

```bash
npm install
cp .env.example .env   # 그다음 .env 에 키를 채워 주세요
npm start              # http://localhost:3000
```

Windows 에서는 `start.bat` 을 더블클릭해도 돼요.

### 필요한 키 (.env)

| 이름 | 어디서 받나요 | 없으면 |
| --- | --- | --- |
| `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET` | [네이버 개발자센터](https://developers.naver.com/apps) 애플리케이션 등록 → 검색 API | 장소 찾기·저장이 안 돼요 |
| `NAVER_MAP_CLIENT_ID` | [네이버 클라우드 플랫폼](https://console.ncloud.com) → Maps → Application (서비스 URL 에 `http://localhost:3000` 추가) | 지도가 안 보여요 (목록·추천은 동작) |
| `WEATHERAPI_KEY` | [weatherapi.com](https://www.weatherapi.com) 무료 가입 | 날씨 없이 위치·시간만으로 추천해요 |
| `SESSION_SECRET` | 아무 긴 랜덤 문자열 | 서버를 껐다 켜면 로그인이 풀려요 |

예전에 쓰던 `key.env` 가 프로젝트 폴더에 있으면 그대로 읽으니, 키를 다시 옮길 필요는 없어요. 지도 Client ID 는 예전 값이 기본으로 들어가 있어요.

`.env`, `key.env`, `data/` 폴더(DB, 세션)는 git 에 올라가지 않아요. **키를 코드나 커밋에 넣지 마세요.**

### 예전 데이터 이어 쓰기

예전 버전의 `auth.db` 가 있다면 `data/placepick.db` 로 복사해 두세요. 처음 켤 때 필요한 칸만 추가하고 그대로 써요.

## 구조

```
server/
  index.js          서버 시작
  app.js            Express 앱 (public/ 폴더만 공개)
  config.js         .env 읽기
  db.js             SQLite (users, places)
  routes/auth.js    회원가입·로그인
  routes/api.js     /api/capture, /api/places, /api/recommend, /api/weather ...
  services/
    scrape.js       링크에서 게시물 글 가져오기 (내부망 주소 차단)
    ocr.js          캡처 이미지 글자 인식 (tesseract.js)
    matcher.js      글에서 가게 이름·주소 뽑고 검색 결과 순위 매기기
    naver.js        네이버 지역 검색
    weather.js      현재 날씨와 실내/야외 판단
    recommend.js    위치·날씨·시간 기반 추천 점수
public/             화면 (index.html, login.html, css, js)
test/               npm test
```

## 알아 두면 좋은 점

- 인스타그램은 로그인 없이 보이는 미리보기만 읽을 수 있어서, 링크로 안 되는 게시물이 있어요. 그럴 땐 캡처를 붙여 넣으면 돼요.
- 캡처 글자 인식은 처음 한 번 언어 데이터(약 15MB)를 받아서 `data/tesseract` 에 저장해요. 첫 인식은 10초쯤 걸려요.

## 테스트

```bash
npm test
```
