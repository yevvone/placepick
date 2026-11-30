// 지금 위치·날씨·시간에 맞춰 "저장만 하고 안 간" 곳을 골라 줍니다.

const OUTDOOR = /(공원|산책|한강|정원|수목원|숲|해수욕장|해변|바다|산$|등산|전망|캠핑|야외|테라스|루프탑|유원지|놀이공원|동물원|식물원|호수|계곡|둘레길|광장)/;
const INDOOR = /(카페|디저트|베이커리|빵|음식점|식당|한식|중식|일식|양식|술집|바$|이자카야|펍|와인|전시|미술관|박물관|갤러리|서점|책방|쇼핑|백화점|영화|공방|팝업|소품|만화|보드게임|방탈출|찜질방|스파)/;
const MEAL = /(음식점|식당|한식|중식|일식|양식|고기|국밥|라멘|스시|초밥|파스타|피자|버거|분식|냉면|돈까스|브런치)/;
const CAFE = /(카페|디저트|베이커리|빵|케이크|도넛)/;
const NIGHT = /(술집|바$|바,|이자카야|펍|와인|포차|호프|칵테일)/;

function placeKind(p) {
  const s = `${p.category || ''} ${p.name || ''}`;
  return {
    outdoor: OUTDOOR.test(s),
    indoor: INDOOR.test(s) && !OUTDOOR.test(p.category || ''),
    meal: MEAL.test(s),
    cafe: CAFE.test(s),
    night: NIGHT.test(s),
  };
}

function distanceKm(a, b) {
  const R = 6371;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function formatDistance(km) {
  if (km < 1) return `${Math.max(10, Math.round(km * 100) * 10)}m`;
  return `${km.toFixed(km < 10 ? 1 : 0)}km`;
}

function timeSlot(hour) {
  if (hour >= 11 && hour < 14) return 'lunch';
  if (hour >= 14 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 21) return 'dinner';
  if (hour >= 21 || hour < 3) return 'night';
  return 'morning';
}

/**
 * @param places 저장된 장소 목록
 * @param opts { lat, lng, weather: weather.current() 결과 또는 null, hour: 0-23, radiusKm, limit, now }
 */
function recommend(places, opts = {}) {
  const { weather = null, radiusKm = 5, limit = 5, now = Date.now() } = opts;
  const hasLocation = Number.isFinite(opts.lat) && Number.isFinite(opts.lng);
  const here = hasLocation ? { lat: opts.lat, lng: opts.lng } : null;
  const hour = Number.isFinite(opts.hour) ? opts.hour : new Date(now).getHours();
  const slot = timeSlot(hour);
  const kind = weather?.kind || null;

  const scored = [];
  for (const p of places) {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) continue;
    const reasons = [];
    let score = 0;
    let km = null;

    if (here) {
      km = distanceKm(here, p);
      score += 40 * Math.exp(-km / 1.5);
      if (km <= 1) reasons.push(`걸어갈 수 있어요 (${formatDistance(km)})`);
      else reasons.push(`${formatDistance(km)} 거리`);
    }

    if (!p.visited) {
      score += 15;
      const days = Math.floor((now - Date.parse(p.createdAt || now)) / 86400000);
      if (days >= 14) { score += 5; reasons.push(`저장한 지 ${days}일째 안 가봤어요`); } else reasons.push('아직 안 가본 곳');
    } else {
      score -= 10;
    }

    const k = placeKind(p);
    if (kind) {
      if (kind.wet || kind.snow) {
        if (k.outdoor) score -= 30;
        else if (k.indoor) { score += 18; reasons.push(kind.snow ? '눈 와도 실내라 괜찮아요' : '비 와도 실내라 괜찮아요'); }
      } else if (kind.niceOutside && k.outdoor) {
        score += 20; reasons.push('날씨 좋은 날 가기 좋아요');
      } else if ((kind.feel === 'hot' || kind.feel === 'cold') && k.indoor) {
        score += 10; reasons.push(kind.feel === 'hot' ? '더운 날엔 실내로' : '추운 날엔 실내로');
      } else if ((kind.feel === 'hot' || kind.feel === 'cold') && k.outdoor) {
        score -= 12;
      }
    }

    if ((slot === 'lunch' || slot === 'dinner') && k.meal) { score += 10; reasons.push(slot === 'lunch' ? '점심 먹기 좋아요' : '저녁 먹기 좋아요'); } else if (slot === 'afternoon' && k.cafe) { score += 10; reasons.push('오후 카페 타임'); } else if (slot === 'night' && k.night) { score += 10; reasons.push('밤에 한잔하기 좋아요'); } else if (slot === 'morning' && k.cafe) { score += 6; reasons.push('아침 커피 한잔'); }

    scored.push({ place: p, score: Math.round(score * 10) / 10, distanceKm: km, reasons: reasons.slice(0, 3) });
  }

  scored.sort((a, b) => b.score - a.score);
  let pool = scored;
  let widened = false;
  if (here) {
    pool = scored.filter((s) => s.distanceKm <= radiusKm);
    if (!pool.length) {
      // 근처에 저장한 곳이 없으면 가까운 순으로라도 보여줍니다.
      pool = [...scored].sort((a, b) => a.distanceKm - b.distanceKm);
      widened = true;
    }
  }
  return { items: pool.slice(0, limit), widened, slot, usedWeather: !!kind, usedLocation: !!here };
}

module.exports = { recommend, placeKind, distanceKm, timeSlot, formatDistance };
