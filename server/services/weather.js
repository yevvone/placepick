// WeatherAPI.com 현재 날씨. 키가 없거나 실패하면 null 을 돌려주고, 가짜 날씨는 만들지 않아요.
const axios = require('axios');
const config = require('../config');

const cache = new Map(); // 좌표 ~1km 단위로 10분 캐시
const TTL = 10 * 60 * 1000;

// 1063 이상은 비·눈·뇌우 계열 코드입니다. 1135/1147 은 안개라 제외.
const FOG = new Set([1135, 1147]);
function classify(current) {
  if (!current) return null;
  const code = Number(current.condition?.code) || 0;
  const temp = Number(current.temp_c);
  const wet = (code >= 1063 && !FOG.has(code)) || Number(current.precip_mm) > 0.2;
  const snow = /눈|snow|sleet|blizzard/i.test(current.condition?.text || '') ||
    [1066, 1069, 1114, 1117, 1210, 1213, 1216, 1219, 1222, 1225, 1255, 1258, 1279, 1282].includes(code);
  let feel = 'mild';
  if (temp >= 30) feel = 'hot';
  else if (temp <= 3) feel = 'cold';
  return {
    wet,
    snow,
    feel,
    isDay: current.is_day !== 0,
    // 바깥 활동하기 좋은 날: 비 안 오고 너무 덥거나 춥지 않은 낮
    niceOutside: !wet && feel === 'mild' && current.is_day !== 0,
  };
}

function summarize(data) {
  const c = data.current;
  return {
    location: data.location?.name || '',
    tempC: Math.round(c.temp_c),
    feelsLikeC: Math.round(c.feelslike_c ?? c.temp_c),
    humidity: c.humidity,
    windMs: Math.round(((c.wind_kph || 0) / 3.6) * 10) / 10,
    text: c.condition?.text || '',
    icon: c.condition?.icon ? `https:${c.condition.icon}`.replace('https:https:', 'https:') : '',
    code: c.condition?.code,
    kind: classify(c),
  };
}

async function current({ lat, lng, city }) {
  if (!config.weatherApiKey) return null;
  const q = Number.isFinite(lat) && Number.isFinite(lng) ? `${lat.toFixed(2)},${lng.toFixed(2)}` : (city || 'Seoul');
  const hit = cache.get(q);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  try {
    const { data } = await axios.get('https://api.weatherapi.com/v1/current.json', {
      params: { key: config.weatherApiKey, q, lang: 'ko' },
      timeout: 5000,
    });
    const value = summarize(data);
    cache.set(q, { at: Date.now(), value });
    return value;
  } catch (err) {
    console.error('날씨 API 오류:', err.response?.status || err.message);
    return null;
  }
}

module.exports = { current, classify, summarize };
