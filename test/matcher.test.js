const test = require('node:test');
const assert = require('node:assert');
const { buildContext, buildQueries, findBestPlace, extractAddresses, nameSimilarity } = require('../server/services/matcher');

const caption = `성수 카페 투어 ☕️
📍온니앙 성수
서울 성동구 연무장길 45 1층
말차 라떼가 진짜 맛있어요
#성수카페 #온니앙 #내돈내산`;

test('캡션에서 이름·주소·동네 힌트를 뽑는다', () => {
  const ctx = buildContext({ text: caption });
  assert.ok(ctx.strongNames.includes('온니앙 성수'));
  assert.ok(ctx.addresses.some((a) => a.includes('연무장길 45')));
  assert.ok(ctx.areaHints.includes('성동구'));
  assert.ok(ctx.menuHints.includes('말차'));
  assert.ok(!ctx.names.includes('내돈내산'));
  const qs = buildQueries(ctx);
  assert.ok(qs.length > 0 && qs.length <= 8);
});

test('주소 추출', () => {
  assert.deepStrictEqual(extractAddresses('위치: 서울 마포구 와우산로 21 2층'), ['서울 마포구 와우산로 21']);
});

test('이름 유사도: 지점명 포함은 높게', () => {
  assert.ok(nameSimilarity('온니앙', '온니앙 성수점') > 0.9);
  assert.ok(nameSimilarity('온니앙', '스타벅스 성수점') < 0.6);
});

test('확실한 후보는 ok, 비슷한 후보끼리는 ambiguous', async () => {
  const search = async () => [
    { name: '온니앙 성수', address: '서울 성동구 연무장길 45', category: '카페,디저트', lat: 37.54, lng: 127.05 },
    { name: '어니언 성수', address: '서울 성동구 아차산로9길 8', category: '카페', lat: 37.54, lng: 127.05 },
  ];
  const r = await findBestPlace({ text: caption }, search);
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(r.place.name, '온니앙 성수');

  const vague = await findBestPlace({ text: '오늘 간 카페 너무 좋았다' }, async () => [
    { name: '카페 A', address: '서울 중구', category: '카페' },
    { name: '카페 B', address: '서울 종로구', category: '카페' },
  ]);
  assert.notStrictEqual(vague.status, 'ok');
});

test('키가 없으면 missing_key 에러를 그대로 올린다', async () => {
  const err = Object.assign(new Error('no key'), { code: 'missing_key' });
  await assert.rejects(findBestPlace({ text: caption }, async () => { throw err; }), /no key/);
});
