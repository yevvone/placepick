const test = require('node:test');
const assert = require('node:assert');
const { assertPublicUrl, isPrivateIp, cleanInstagram } = require('../server/services/scrape');

test('내부망 주소는 막는다', async () => {
  for (const u of ['http://127.0.0.1/', 'http://localhost:3000/', 'http://192.168.0.1', 'http://[::1]/', 'file:///etc/passwd', 'not a url']) {
    await assert.rejects(assertPublicUrl(u), { code: 'bad_url' }, u);
  }
  assert.ok(isPrivateIp('10.1.2.3'));
  assert.ok(!isPrivateIp('8.8.8.8'));
});

test('인스타 og:description 앞부분 정리', () => {
  const raw = '좋아요 120개, 댓글 4개 - cafe_onion님, 2026년 11월 3일: "📍온니앙 성수\n말차 맛집". ';
  assert.strictEqual(cleanInstagram(raw), '📍온니앙 성수\n말차 맛집');
});
