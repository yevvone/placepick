// 저장하지 않은 "근처 새 장소" 찾기.
//
// 네이버 지역 검색 API 는 좌표로 검색하는 기능이 없어요. 그래서
//   1) 지금 위치에서 가장 가까운 저장 장소의 구(region)나, 날씨 API 가 알려 준 지역 이름으로 동네를 정하고
//   2) 날씨·시간대·내 취향에 맞는 업종을 붙여 "성동구 카페" 처럼 검색한 뒤
//   3) 실제 좌표로 거리를 다시 재서 반경 안에 있는 곳만 남깁니다.
// 동네를 정할 수 없으면 억지로 결과를 만들지 않고 이유를 돌려줘요.

const { distanceKm, formatDistance, timeSlot } = require('./recommend');
const { placeSetting, SETTING_LABEL } = require('./placeKind');
const { shortCategory, inferRegion } = require('./places');
const { isSamePlace } = require('../db');

const KOREAN_AREA = /[가-힣]/;

function pickArea({ here, places, weather }) {
  let best = null;
  for (const p of places) {
    if (!Number.isFinite(p.lat) || !p.region) continue;
    const d = distanceKm(here, p);
    if (d <= 3 && (!best || d < best.d)) best = { d, region: p.region };
  }
  if (best) return { area: best.region, from: 'saved' };
  if (weather?.location && KOREAN_AREA.test(weather.location)) return { area: weather.location, from: 'weather' };
  return null;
}

function pickKeywords({ weather, hour, profile }) {
  const words = [];
  const slot = timeSlot(hour);
  const fav = profile?.categories?.find((c) => c.affinity > 0.15)?.key;
  if (fav) words.push(fav);
  const kind = weather?.kind;
  if (kind?.wet || kind?.snow) words.push(slot === 'lunch' || slot === 'dinner' ? '맛집' : '실내 데이트');
  else if (kind?.niceOutside) words.push('공원');
  if (slot === 'lunch' || slot === 'dinner') words.push('맛집');
  else if (slot === 'night') words.push('술집');
  else words.push('카페');
  return [...new Set(words)].slice(0, 2);
}

async function discoverNearby({ here, places, weather, hour, profile, search, radiusKm = 3, limit = 6 }) {
  const area = pickArea({ here, places, weather });
  if (!area) {
    return { ok: true, status: 'no_area', items: [], message: '근처에 저장한 곳이 없어 동네를 알 수 없어요. 이 근처 장소를 하나 저장하면 주변 새 장소도 찾아 드려요.' };
  }
  const keywords = pickKeywords({ weather, hour, profile });
  const seen = [];
  const items = [];
  for (const kw of keywords) {
    const query = `${area.area} ${kw}`;
    const found = await search(query, { display: 5 });
    for (const c of found) {
      if (!Number.isFinite(c.lat) || !Number.isFinite(c.lng)) continue;
      if (places.some((p) => isSamePlace(c, p)) || seen.some((s) => isSamePlace(c, s))) continue;
      const km = distanceKm(here, c);
      if (km > radiusKm) continue;
      seen.push(c);
      const category = shortCategory(c.category);
      const setting = placeSetting({ ...c, category });
      const reasons = [`'${query}' 검색 결과`];
      if (weather?.kind?.wet && setting === 'indoor') reasons.push('비 와도 실내라 괜찮아요');
      if (profile?.categories?.some((x) => x.key === category && x.affinity > 0.15)) reasons.push(`자주 가는 '${category}' 유형`);
      items.push({
        candidate: { ...c, category, region: inferRegion(c.address) },
        distanceKm: km,
        distanceText: formatDistance(km),
        setting,
        settingLabel: SETTING_LABEL[setting],
        reasons,
      });
    }
  }
  items.sort((a, b) => a.distanceKm - b.distanceKm);
  return { ok: true, status: items.length ? 'ok' : 'empty', area: area.area, keywords, items: items.slice(0, limit) };
}

module.exports = { discoverNearby, pickArea, pickKeywords };
