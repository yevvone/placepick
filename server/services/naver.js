// 네이버 지역 검색 API (https://developers.naver.com/docs/serviceapi/search/local/local.md)
const axios = require('axios');
const config = require('../config');

class MissingKeyError extends Error {
  constructor(what) {
    super(`${what} 키가 설정되지 않았어요. .env 파일을 확인해 주세요.`);
    this.code = 'missing_key';
  }
}

const decode = (s = '') => s
  .replace(/<[^>]+>/g, '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .trim();

function toCandidate(it) {
  // mapx/mapy 는 WGS84 좌표에 1e7 을 곱한 정수입니다.
  const lng = Number(it.mapx) / 1e7;
  const lat = Number(it.mapy) / 1e7;
  return {
    name: decode(it.title),
    category: it.category || '',
    address: it.roadAddress || it.address || '',
    phone: it.telephone || '',
    link: it.link || '',
    lat: Number.isFinite(lat) && lat !== 0 ? lat : null,
    lng: Number.isFinite(lng) && lng !== 0 ? lng : null,
  };
}

async function localSearch(query, { display = 5 } = {}) {
  const { clientId, clientSecret } = config.naver;
  if (!clientId || !clientSecret) throw new MissingKeyError('네이버 검색 API');
  const { data } = await axios.get('https://openapi.naver.com/v1/search/local.json', {
    params: { query, display, start: 1, sort: 'random' },
    headers: { 'X-Naver-Client-Id': clientId, 'X-Naver-Client-Secret': clientSecret },
    timeout: 7000,
  });
  return (data?.items || []).map(toCandidate);
}

module.exports = { localSearch, MissingKeyError, toCandidate };
