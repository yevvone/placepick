# PlacePick

인스타에서 저장만 해 두고 정작 안 가게 되는 곳들, 이제 지도에 모아 두고 가 봐요.

화면은 하단 탭 4개로 나뉘어요: **탐색 · 지도 · 저장 · 마이**

- **장소 저장 (3가지 방법, 3단계)**: ① SNS 링크(인스타·블로그) ② 캡처 이미지(OCR) ③ 이름·주소 검색 중 하나로 가져오고 → 장소를 확인하고(검색 결과는 저장 전에 지도에서 미리 보기) → 태그·메모·버킷리스트를 붙여요. 어느 방법으로 저장해도 같은 데이터 구조로 저장돼요.
- **중복 저장 방지**: 네이버 장소 링크가 같거나, 이름이 같고(지점명 제외) 주소가 같거나 80m 안이면 같은 곳으로 보고 하나로 합쳐요.
- **탐색 (추천)**: 내 위치·날씨·시간대·메모/게시물 글·버킷리스트·방문 기록으로 점수를 매겨 **아직 안 가 본 곳**을 골라요. 카드마다 거리, 실내/야외, 업종, 추천 이유를 보여 줘요. 날씨별(비 오면 실내, 맑으면 야외) 추천, 미방문 장소 그리드, 별점 높았던 곳의 "다시 가고 싶은 곳"도 따로 보여요.
- **근처 새로운 곳**: 저장 안 한 근처 장소를 네이버 지역 검색으로 찾아요. 네이버 검색 API에는 좌표 검색이 없어서, 근처에 저장한 곳의 구 이름(또는 날씨 API의 지역명)으로 검색한 뒤 실제 거리로 3km 안만 남겨요. 근처에 저장한 곳이 없으면 지어내지 않고 안내만 해요.
- **방문 기록**: 장소마다 방문 날짜, 별점(1~5), 후기, 사진(한 번에 5장, 기록당 10장)을 여러 번 남길 수 있어요. 사진은 `data/uploads/` 에 저장되고 본인만 볼 수 있어요.
- **개인화**: 방문 기록으로 선호 업종·분류·지역을 계산해(별점, 최근성 가중) 추천 점수에 반영해요. 가 본 곳은 미방문 추천에서 빠지고, 기록이 쌓일수록 순서가 달라져요.
- **마이**: 방문 타임라인, 사진 다이어리, 취향 리포트(통계, 유형별 방문 횟수, 인사이트).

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
  db.js             SQLite (users, places, visits, visit_photos)
  routes/auth.js    회원가입·로그인
  routes/api.js     /api/capture, /api/places, /api/recommend, /api/weather ...
  services/
    scrape.js       링크에서 게시물 글 가져오기 (내부망 주소 차단)
    ocr.js          캡처 이미지 글자 인식 (tesseract.js)
    matcher.js      글에서 가게 이름·주소 뽑고 검색 결과 순위 매기기
    naver.js        네이버 지역 검색
    weather.js      현재 날씨와 실내/야외 판단
    placeKind.js    업종으로 실내/야외·큰 분류(카페/식당/…) 판단
    recommend.js    추천 엔진: 후보 거르기 → 점수기(거리·미방문·날씨·시간·맥락·개인화) 합산 → 정렬
    profile.js      방문 기록 → 취향 프로필 (추천 엔진은 이 결과 모양만 알아요)
    discover.js     저장 안 한 근처 새 장소 찾기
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
