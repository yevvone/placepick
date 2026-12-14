const test = require('node:test');
const assert = require('node:assert');
const { recommend, placeKind, distanceKm } = require('../server/services/recommend');
const { classify } = require('../server/services/weather');

const here = { lat: 37.5446, lng: 127.0559 }; // 성수역 근처
const now = Date.parse('2026-11-30T12:00:00+09:00');
const places = [
  { id: 1, name: '서울숲', category: '공원', lat: 37.5444, lng: 127.0374, visited: false, createdAt: '2026-10-01T00:00:00Z' },
  { id: 2, name: '온니앙', category: '카페', lat: 37.5430, lng: 127.0560, visited: false, createdAt: '2026-11-29T00:00:00Z' },
  { id: 3, name: '성수 국밥', category: '한식', lat: 37.5450, lng: 127.0570, visited: true, createdAt: '2026-09-01T00:00:00Z' },
  { id: 4, name: '해운대 횟집', category: '일식', lat: 35.1587, lng: 129.1604, visited: false, createdAt: '2026-11-01T00:00:00Z' },
];

test('거리 계산', () => {
  assert.ok(Math.abs(distanceKm(here, { lat: 37.5444, lng: 127.0374 }) - 1.63) < 0.1);
});

test('비 오는 날엔 공원보다 실내가 위', () => {
  const rainy = { kind: classify({ condition: { code: 1189, text: '비' }, temp_c: 12, is_day: 1 }) };
  const r = recommend(places, { ...here, weather: rainy, hour: 15, now });
  const ids = r.items.map((i) => i.place.id);
  assert.ok(ids.indexOf(2) < ids.indexOf(1));
  assert.ok(!ids.includes(4), '멀리 있는 곳은 반경 밖');
});

test('맑고 선선한 낮엔 야외도 추천', () => {
  const nice = { kind: classify({ condition: { code: 1000, text: '맑음' }, temp_c: 20, is_day: 1 }) };
  const r = recommend(places, { ...here, weather: nice, hour: 10, now });
  const park = r.items.find((i) => i.place.id === 1);
  assert.ok(park.reasons.includes('날씨 좋은 날 가기 좋아요'));
});

test('가 본 곳은 뒤로, 위치 없으면 거리 없이 동작', () => {
  const r = recommend(places, { weather: null, hour: 12, now });
  assert.strictEqual(r.usedLocation, false);
  assert.notStrictEqual(r.items[0].place.id, 3);
});

test('근처에 없으면 가까운 순으로 넓혀서 보여준다', () => {
  const r = recommend([places[3]], { ...here, now });
  assert.strictEqual(r.widened, true);
  assert.strictEqual(r.items.length, 1);
});

test('업종 분류', () => {
  assert.ok(placeKind({ category: '카페,디저트' }).indoor);
  assert.ok(placeKind({ category: '공원' }).outdoor);
});

test('메모·게시물 맥락을 반영한다', () => {
  const rainy = { kind: classify({ condition: { code: 1189, text: '비' }, temp_c: 12, is_day: 1 }) };
  const list = [
    { id: 10, name: '카페A', category: '카페', lat: 37.5446, lng: 127.0560, visited: false, createdAt: '2026-11-29T00:00:00Z' },
    { id: 11, name: '카페B', category: '카페', lat: 37.5446, lng: 127.0560, visited: false, createdAt: '2026-11-29T00:00:00Z', memo: '비 오는 날 꼭 가기' },
  ];
  const r = recommend(list, { ...here, weather: rainy, hour: 15, now });
  assert.strictEqual(r.items[0].place.id, 11);
  assert.ok(r.items[0].reasons.includes('비 오는 날 가려고 저장한 곳'));
});

test('가 본 곳은 미방문 추천에서 빠지고, 만족한 곳은 "다시 가기"로 따로', () => {
  const list = [
    { id: 20, name: '단골집', category: '한식', lat: 37.5446, lng: 127.0560, visited: true, avgRating: 5, lastVisitedOn: '2026-09-01' },
    { id: 21, name: '새집', category: '한식', lat: 37.5446, lng: 127.0560, visited: false, createdAt: '2026-11-29T00:00:00Z' },
  ];
  const r = recommend(list, { ...here, hour: 12, now });
  assert.deepStrictEqual(r.items.map((i) => i.place.id), [21]);
  assert.deepStrictEqual(r.revisit.map((i) => i.place.id), [20]);
});

test('점수기를 바꿔 끼울 수 있다', () => {
  const r = recommend(places, { ...here, now, scorers: [(ctx, p) => ({ score: p.id === 4 ? 100 : 0, reasons: ['테스트'] })], radiusKm: 1000 });
  assert.strictEqual(r.items[0].place.id, 4);
});
