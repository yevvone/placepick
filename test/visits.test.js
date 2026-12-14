const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const session = require('express-session');
const { open, migrate, isSamePlace } = require('../server/db');
const { createApp } = require('../server/app');

// 1x1 PNG
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

const SEARCH_DB = {
  온니앙: [{ name: '온니앙 성수', address: '서울특별시 성동구 연무장길 45', category: '음식점>카페,디저트', phone: '', link: 'https://naver.me/onni', lat: 37.5430, lng: 127.0560 }],
  '성동구 카페': [
    { name: '온니앙 성수', address: '서울특별시 성동구 연무장길 45', category: '음식점>카페,디저트', phone: '', link: 'https://naver.me/onni', lat: 37.5430, lng: 127.0560 },
    { name: '새카페', address: '서울특별시 성동구 아차산로 1', category: '음식점>카페,디저트', phone: '', link: '', lat: 37.5440, lng: 127.0570 },
    { name: '먼카페', address: '서울특별시 성동구 왕십리로 999', category: '음식점>카페,디저트', phone: '', link: '', lat: 37.60, lng: 127.10 },
  ],
};

async function boot() {
  const db = open(':memory:');
  await migrate(db);
  const photoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-photos-'));
  const search = async (q) => {
    const key = Object.keys(SEARCH_DB).find((k) => q.includes(k));
    return key ? SEARCH_DB[key] : [];
  };
  const app = createApp(db, {
    sessionStore: new session.MemoryStore(), search, photoDir,
    ocr: { recognize: async () => '📍온니앙 성수\n서울 성동구 연무장길 45' },
    weather: { current: async () => null },
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (p, opts = {}) => {
    const headers = { ...(opts.headers || {}), cookie };
    if (opts.json) { headers['content-type'] = 'application/json'; opts.body = JSON.stringify(opts.json); }
    const res = await fetch(base + p, { ...opts, headers, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, body: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()), headers: res.headers };
  };
  await call('/auth/register', { method: 'POST', json: { email: 'v@test.com', nickname: '예원', password: 'longenough1' } });
  return { call, photoDir, close: () => { server.close(); fs.rmSync(photoDir, { recursive: true, force: true }); return db.close(); } };
}

const place = (name, extra = {}) => ({ name, address: `서울 성동구 ${name}길 1`, category: '카페', lat: 37.544, lng: 127.056, ...extra });

test('같은 장소 판정: 링크 · 지점명 · 80m 이내', () => {
  assert.ok(isSamePlace({ name: 'A', link: 'x' }, { name: 'B', link: 'x' }));
  assert.ok(isSamePlace({ name: '온니앙', lat: 37.5430, lng: 127.0560 }, { name: '온니앙 성수점', lat: 37.5432, lng: 127.0561 }));
  assert.ok(isSamePlace({ name: '온니앙', address: '서울특별시 성동구 연무장길 45' }, { name: '온니앙', address: '서울 성동구 연무장길 45' }));
  assert.ok(!isSamePlace({ name: '온니앙', lat: 37.5430, lng: 127.0560 }, { name: '온니앙', lat: 37.5530, lng: 127.0560 }), '1km 떨어진 다른 지점');
  assert.ok(!isSamePlace({ name: '스타벅스', lat: 37.5430, lng: 127.0560 }, { name: '투썸', lat: 37.5430, lng: 127.0560 }));
});

test('링크·캡처·검색으로 저장해도 같은 곳은 하나로 관리된다', async () => {
  const { call, close } = await boot();
  try {
    let r = await call('/api/capture', { method: 'POST', json: { text: '📍온니앙 성수 비 오는 날 가기 좋은 카페' } });
    assert.strictEqual(r.body.status, 'saved');
    assert.strictEqual(r.body.place.sourceType, 'text');
    assert.match(r.body.place.sourceText, /비 오는 날/);
    const id = r.body.place.id;

    const fd = new FormData();
    fd.append('image', new Blob([PNG], { type: 'image/png' }), 'shot.png');
    r = await call('/api/capture', { method: 'POST', body: fd });
    assert.strictEqual(r.body.place.id, id);
    assert.strictEqual(r.body.created, false);

    // 검색 결과를 직접 저장: 이름이 조금 달라도(지점명) 같은 링크·좌표면 같은 곳
    r = await call('/api/places', { method: 'POST', json: { name: '온니앙', address: '서울 성동구 연무장길 45', category: '카페', lat: 37.5431, lng: 127.0560, sourceType: 'search' } });
    assert.strictEqual(r.body.duplicate, true);
    assert.strictEqual(r.body.place.id, id);
    r = await call('/api/places');
    assert.strictEqual(r.body.places.length, 1);
  } finally { await close(); }
});

test('방문 기록: 날짜·별점·후기·사진 남기고 보기, 지우기', async () => {
  const { call, photoDir, close } = await boot();
  try {
    const { body: { place: p } } = await call('/api/places', { method: 'POST', json: place('기록카페') });

    let r = await call(`/api/places/${p.id}/visits`, { method: 'POST', json: { visitedOn: '2099-01-01' } });
    assert.strictEqual(r.status, 400, '미래 날짜는 거절');

    const fd = new FormData();
    fd.append('visitedOn', '2026-12-01');
    fd.append('rating', '5');
    fd.append('review', '말차 라떼 최고');
    fd.append('photos', new Blob([PNG], { type: 'image/png' }), 'a.png');
    fd.append('photos', new Blob([Buffer.from('not an image at all')], { type: 'image/png' }), 'fake.png');
    r = await call(`/api/places/${p.id}/visits`, { method: 'POST', body: fd });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.visit.rating, 5);
    assert.strictEqual(r.body.visit.photos.length, 1, '가짜 이미지는 건너뜀');
    assert.strictEqual(r.body.skippedPhotos, 1);
    assert.strictEqual(r.body.place.visited, true);
    assert.strictEqual(r.body.place.visitCount, 1);
    assert.strictEqual(r.body.place.avgRating, 5);
    const visitId = r.body.visit.id;
    const photoUrl = r.body.visit.photos[0].url;

    r = await call(photoUrl);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('content-type'), 'image/png');
    assert.ok(r.body.equals(PNG));

    r = await call(`/api/visits/${visitId}`, { method: 'PATCH', json: { rating: 3, review: '두 번째엔 그냥 그랬어요' } });
    assert.strictEqual(r.body.visit.rating, 3);
    r = await call(`/api/visits/${visitId}`, { method: 'PATCH', json: { rating: 9 } });
    assert.strictEqual(r.status, 400);

    r = await call(`/api/places/${p.id}/visits`);
    assert.strictEqual(r.body.visits.length, 1);
    assert.strictEqual(r.body.visits[0].review, '두 번째엔 그냥 그랬어요');

    r = await call(`/api/visits/${visitId}`, { method: 'DELETE' });
    assert.strictEqual(r.body.place.visited, false, '마지막 기록을 지우면 안 가본 곳으로');
    assert.strictEqual(fs.readdirSync(photoDir).flatMap((d) => fs.readdirSync(path.join(photoDir, d))).length, 0, '사진 파일도 지움');
    assert.strictEqual((await call(photoUrl)).status, 404);
  } finally { await close(); }
});

test('다른 사용자의 기록과 사진은 볼 수 없다', async () => {
  const a = await boot();
  try {
    const { body: { place: p } } = await a.call('/api/places', { method: 'POST', json: place('비밀카페') });
    const fd = new FormData();
    fd.append('photos', new Blob([PNG], { type: 'image/png' }), 'a.png');
    const { body: { visit } } = await a.call(`/api/places/${p.id}/visits`, { method: 'POST', body: fd });
    await a.call('/auth/logout', { method: 'POST' });
    await a.call('/auth/register', { method: 'POST', json: { email: 'other@test.com', nickname: '남', password: 'longenough1' } });
    assert.strictEqual((await a.call(visit.photos[0].url)).status, 404);
    assert.strictEqual((await a.call(`/api/places/${p.id}/visits`)).status, 404);
    assert.strictEqual((await a.call(`/api/visits/${visit.id}`, { method: 'DELETE' })).status, 404);
  } finally { await a.close(); }
});

test('방문 기록이 쌓이면 추천 순서가 바뀐다 (개인화)', async () => {
  const { call, close } = await boot();
  try {
    // 같은 거리에 카페 하나, 라멘집 하나 (둘 다 미방문)
    const save = async (p) => (await call('/api/places', { method: 'POST', json: p })).body.place;
    const cafe = await save(place('조용한카페', { category: '카페', lat: 37.5446, lng: 127.0569 }));
    const ramen = await save(place('라멘집', { category: '라멘', lat: 37.5446, lng: 127.0549 }));
    const q = '/api/recommend?lat=37.5446&lng=127.0559&hour=16';

    let r = await call(q);
    assert.strictEqual(r.body.usedProfile, false);
    assert.strictEqual(r.body.items[0].place.id, cafe.id, '오후엔 카페가 먼저');
    assert.ok(r.body.items[0].distanceText);
    assert.strictEqual(r.body.items[0].settingLabel, '실내');

    // 라멘집 여러 곳을 다녀오고 만족 → 라멘 유형 선호
    for (let i = 0; i < 3; i++) {
      const v = await save(place(`가본라멘${i}`, { category: '라멘', lat: 37.56 + i * 0.01, lng: 127.0 }));
      await call(`/api/places/${v.id}/visits`, { method: 'POST', json: { visitedOn: '2026-12-0' + (i + 1), rating: 5 } });
    }
    r = await call(q);
    assert.strictEqual(r.body.usedProfile, true);
    assert.strictEqual(r.body.items[0].place.id, ramen.id, '취향 반영 후 라멘집이 위로');
    assert.ok(r.body.items[0].reasons.some((x) => /라멘/.test(x)), r.body.items[0].reasons.join(','));
    assert.ok(!r.body.items.some((it) => /가본라멘/.test(it.place.name)), '가 본 곳은 미방문 추천에서 제외');
    assert.ok(r.body.profile.likes.includes('라멘'));

    r = await call('/api/profile');
    assert.strictEqual(r.body.profile.totalVisits, 3);
  } finally { await close(); }
});

test('근처 새 장소: 저장한 곳과 멀리 있는 곳은 빼고 보여준다', async () => {
  const { call, close } = await boot();
  try {
    let r = await call('/api/discover?lat=37.5446&lng=127.0559&hour=15');
    assert.strictEqual(r.body.status, 'no_area', '근처 저장 장소가 없으면 동네를 지어내지 않음');

    await call('/api/capture', { method: 'POST', json: { text: '📍온니앙 성수' } });
    r = await call('/api/discover?lat=37.5446&lng=127.0559&hour=15');
    assert.strictEqual(r.body.area, '성동구');
    const names = r.body.items.map((i) => i.candidate.name);
    assert.deepStrictEqual(names, ['새카페']);
    assert.ok(r.body.items[0].distanceText);
  } finally { await close(); }
});

test('태그·버킷리스트 저장과 추천 반영', async () => {
  const { call, close } = await boot();
  try {
    const save = async (p) => (await call('/api/places', { method: 'POST', json: p })).body.place;
    const a = await save(place('카페하나', { lat: 37.5446, lng: 127.0560, tags: ['#데이트', '데이트', '  비오는날 '] }));
    assert.deepStrictEqual(a.tags, ['데이트', '비오는날']);
    const b = await save(place('카페둘', { lat: 37.5446, lng: 127.0560 }));
    let r = await call(`/api/places/${b.id}`, { method: 'PATCH', json: { bucket: true, tags: ['버킷'] } });
    assert.strictEqual(r.body.place.bucket, true);
    assert.deepStrictEqual(r.body.place.tags, ['버킷']);
    r = await call('/api/recommend?lat=37.5446&lng=127.0559&hour=16');
    assert.strictEqual(r.body.items[0].place.id, b.id);
    assert.ok(r.body.items[0].reasons.includes('버킷리스트에 담은 곳'));
  } finally { await close(); }
});
