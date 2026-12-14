const test = require('node:test');
const assert = require('node:assert');
const session = require('express-session');
const { open, migrate } = require('../server/db');
const { createApp } = require('../server/app');

async function boot() {
  const db = open(':memory:');
  await migrate(db);
  const fakeSearch = async (q) => (q.includes('온니앙')
    ? [{ name: '온니앙 성수', address: '서울 성동구 연무장길 45', category: '음식점>카페,디저트', phone: '', link: '', lat: 37.543, lng: 127.056 }]
    : []);
  const fakeOcr = { recognize: async () => '📍온니앙 성수\n서울 성동구 연무장길 45' };
  const app = createApp(db, { sessionStore: new session.MemoryStore(), search: fakeSearch, ocr: fakeOcr, weather: { current: async () => null } });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (path, opts = {}) => {
    const headers = { ...(opts.headers || {}), cookie };
    if (opts.json) { headers['content-type'] = 'application/json'; opts.body = JSON.stringify(opts.json); }
    const res = await fetch(base + path, { ...opts, headers, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, body: ct.includes('json') ? await res.json() : await res.text(), headers: res.headers };
  };
  return { call, close: () => { server.close(); return db.close(); } };
}

test('회원가입 → 캡처 저장 → 방문 표시 → 추천 → 삭제', async () => {
  const { call, close } = await boot();
  try {
    assert.strictEqual((await call('/api/places')).status, 401);
    assert.strictEqual((await call('/')).status, 302);

    let r = await call('/auth/register', { method: 'POST', json: { email: 'A@test.com', nickname: '예', password: 'short' } });
    assert.strictEqual(r.status, 400);
    r = await call('/auth/register', { method: 'POST', json: { email: 'A@test.com', nickname: '예', password: 'longenough1' } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await call('/')).status, 200);

    r = await call('/api/capture', { method: 'POST', json: { text: '📍온니앙 성수 #성수카페' } });
    assert.strictEqual(r.body.status, 'saved');
    assert.strictEqual(r.body.place.category, '카페');
    assert.strictEqual(r.body.place.region, '성동구');
    const id = r.body.place.id;

    const fd = new FormData();
    fd.append('image', new Blob([Buffer.from('fake')], { type: 'image/png' }), 'shot.png');
    r = await call('/api/capture', { method: 'POST', body: fd });
    assert.strictEqual(r.body.status, 'saved');
    assert.strictEqual(r.body.created, false, '같은 곳은 중복 저장하지 않음');

    r = await call('/api/capture', { method: 'POST', json: { url: 'http://127.0.0.1:1/' } });
    assert.strictEqual(r.status, 400);

    r = await call(`/api/places/${id}`, { method: 'PATCH', json: { visited: true } });
    assert.strictEqual(r.body.place.visited, true);

    // 가 본 곳은 미방문 추천에서 빠지고, 체크만 해도 방문 기록이 하나 생겨요.
    r = await call('/api/recommend?lat=37.5446&lng=127.0559&hour=15');
    assert.strictEqual(r.body.items.length, 0);
    assert.strictEqual(r.body.excludedVisited, 1);
    assert.strictEqual(r.body.weather, null);
    r = await call('/api/recommend?lat=37.5446&lng=127.0559&hour=15&includeVisited=1');
    assert.strictEqual(r.body.items.length, 1);
    r = await call(`/api/places/${id}/visits`);
    assert.strictEqual(r.body.visits.length, 1);

    r = await call(`/api/places/${id}`, { method: 'DELETE' });
    assert.strictEqual(r.body.deleted, 1);

    // 프로젝트 파일은 공개되지 않아야 함
    for (const p of ['/package.json', '/.env', '/server/config.js', '/data/placepick.db']) {
      assert.strictEqual((await call(p)).status, 404, p);
    }
    assert.strictEqual((await call('/css/app.css')).status, 200);

    await call('/auth/logout', { method: 'POST' });
    r = await call('/auth/login', { method: 'POST', json: { email: 'a@test.com', password: 'wrong-password' } });
    assert.strictEqual(r.status, 401);
    r = await call('/auth/login', { method: 'POST', json: { email: 'a@test.com', password: 'longenough1' } });
    assert.strictEqual(r.status, 200);
  } finally { await close(); }
});

test('예전 auth.db 스키마도 그대로 열린다', async () => {
  const db = open(':memory:');
  await db.run(`CREATE TABLE users(id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL, nickname TEXT)`);
  await db.run(`CREATE TABLE places(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, name TEXT, address TEXT, lat REAL, lng REAL, region TEXT, category TEXT, created_at TEXT NOT NULL, UNIQUE(user_id, name, address))`);
  await db.run(`INSERT INTO places(user_id,name,address,lat,lng,created_at) VALUES(1,'옛날집','서울',37.5,127,'2025-01-01')`);
  await migrate(db);
  const row = await db.get(`SELECT visited, source_url FROM places`);
  assert.strictEqual(row.visited, 0);
  await db.close();
});
