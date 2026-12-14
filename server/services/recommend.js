// 지금 위치·날씨·시간·내 취향에 맞춰 "저장만 하고 안 간" 곳을 골라 줍니다.
//
// 구조
//   recommend() 는 후보를 거르고(filter) → 점수기(scorer)들을 차례로 돌려 점수와 이유를 모은 뒤 → 정렬합니다.
//   점수기는 (ctx, place, features) => { score, reasons[] } 모양의 함수예요.
//   새 규칙이나 학습 모델을 붙이고 싶으면 SCORERS 에 함수를 추가하거나 opts.scorers 로 바꿔 끼우면 돼요.

const { placeKind, placeSetting, placeGroup, SETTING_LABEL } = require('./placeKind');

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

// 가중치는 한곳에 모아 두면 나중에 조정·실험하기 쉬워요.
const WEIGHTS = {
  distance: 40, // 가까울수록 최대 40점
  distanceScaleKm: 1.5,
  unvisited: 15,
  staleSaved: 5, // 저장한 지 오래된 곳 살짝 올림
  weatherIndoor: 18,
  weatherOutdoorPenalty: 30,
  niceOutside: 20,
  tempIndoor: 10,
  tempOutdoorPenalty: 12,
  timeSlot: 10,
  context: 8,
  wish: 6,
  personalCategory: 16,
  personalGroup: 10,
  personalRegion: 8,
  likedSimilar: 6,
};

// ───────── 점수기들 ─────────

function distanceScorer(ctx, p, f) {
  if (!ctx.here) return null;
  const km = f.distanceKm;
  const reasons = [km <= 1 ? `걸어갈 수 있어요 (${formatDistance(km)})` : `${formatDistance(km)} 거리`];
  return { score: WEIGHTS.distance * Math.exp(-km / WEIGHTS.distanceScaleKm), reasons };
}

function unvisitedScorer(ctx, p) {
  if (p.visited) return { score: -10, reasons: [] };
  const days = Math.floor((ctx.now - Date.parse(p.createdAt || ctx.now)) / 86400000);
  if (days >= 14) return { score: WEIGHTS.unvisited + WEIGHTS.staleSaved, reasons: [`저장한 지 ${days}일째 안 가봤어요`] };
  return { score: WEIGHTS.unvisited, reasons: ['아직 안 가본 곳'] };
}

function weatherScorer(ctx, p, f) {
  const kind = ctx.weather?.kind;
  if (!kind) return null;
  const k = f.kind;
  if (kind.wet || kind.snow) {
    if (f.setting === 'outdoor') return { score: -WEIGHTS.weatherOutdoorPenalty, reasons: [] };
    if (k.indoor) return { score: WEIGHTS.weatherIndoor, reasons: [kind.snow ? '눈 와도 실내라 괜찮아요' : '비 와도 실내라 괜찮아요'] };
    return null;
  }
  if (kind.niceOutside && k.outdoor) return { score: WEIGHTS.niceOutside, reasons: ['날씨 좋은 날 가기 좋아요'] };
  if ((kind.feel === 'hot' || kind.feel === 'cold') && k.indoor && f.setting !== 'outdoor') {
    return { score: WEIGHTS.tempIndoor, reasons: [kind.feel === 'hot' ? '더운 날엔 실내로' : '추운 날엔 실내로'] };
  }
  if ((kind.feel === 'hot' || kind.feel === 'cold') && k.outdoor) return { score: -WEIGHTS.tempOutdoorPenalty, reasons: [] };
  return null;
}

function timeScorer(ctx, p, f) {
  const k = f.kind;
  const s = ctx.slot;
  if ((s === 'lunch' || s === 'dinner') && k.meal) return { score: WEIGHTS.timeSlot, reasons: [s === 'lunch' ? '점심 먹기 좋아요' : '저녁 먹기 좋아요'] };
  if (s === 'afternoon' && k.cafe) return { score: WEIGHTS.timeSlot, reasons: ['오후 카페 타임'] };
  if (s === 'night' && k.night) return { score: WEIGHTS.timeSlot, reasons: ['밤에 한잔하기 좋아요'] };
  if (s === 'morning' && k.cafe) return { score: 6, reasons: ['아침 커피 한잔'] };
  return null;
}

// 저장할 때 남긴 메모나 게시물 글에서 "언제 가면 좋은지" 힌트를 읽어요.
const CONTEXT_RULES = [
  { re: /비\s?(오는|올|내리는)\s?날|비오는날|우천|비\s?올\s?때/, when: (c) => c.weather?.kind?.wet, reason: '비 오는 날 가려고 저장한 곳' },
  { re: /(맑은|화창한)\s?날|날\s?좋을\s?때|날씨\s?좋은\s?날/, when: (c) => c.weather?.kind?.niceOutside, reason: '날 좋을 때 가려고 저장한 곳' },
  { re: /브런치|아침|모닝/, when: (c) => c.slot === 'morning' || c.slot === 'lunch', reason: '메모에 브런치·아침이라고 적어 둔 곳' },
  { re: /점심|런치/, when: (c) => c.slot === 'lunch', reason: '메모에 점심이라고 적어 둔 곳' },
  { re: /저녁|디너|야경|노을|일몰/, when: (c) => c.slot === 'dinner' || c.slot === 'night', reason: '저녁에 가기 좋다고 적어 둔 곳' },
  { re: /술|한잔|와인|칵테일|맥주/, when: (c) => c.slot === 'night' || c.slot === 'dinner', reason: '한잔하려고 저장한 곳' },
  { re: /벚꽃|봄/, when: (c) => [3, 4].includes(c.month), reason: '봄에 가려고 저장한 곳' },
  { re: /단풍|가을/, when: (c) => [9, 10, 11].includes(c.month), reason: '가을에 가려고 저장한 곳' },
  { re: /크리스마스|연말|트리/, when: (c) => c.month === 12, reason: '연말에 가려고 저장한 곳' },
  { re: /빙수|여름|시원/, when: (c) => [6, 7, 8].includes(c.month) || c.weather?.kind?.feel === 'hot', reason: '더울 때 가려고 저장한 곳' },
];
const WISH_RE = /(꼭|무조건|가\s?보고\s?싶|가야\s?(지|함|해)|위시|저장각|버킷)/;

function contextScorer(ctx, p) {
  const memo = `${p.memo || ''} ${(p.tags || []).join(' ')}`;
  const text = `${memo} ${p.sourceText || ''}`;
  if (p.bucket) {
    const r = text.trim() ? contextScorer(ctx, { ...p, bucket: false }) : null;
    return { score: WEIGHTS.wish + 4 + (r?.score || 0), reasons: [...(r?.reasons || []), '버킷리스트에 담은 곳'] };
  }
  if (!text.trim()) return null;
  let score = 0;
  const reasons = [];
  for (const rule of CONTEXT_RULES) {
    if (rule.re.test(text) && rule.when(ctx)) { score += WEIGHTS.context; reasons.push(rule.reason); break; }
  }
  if (WISH_RE.test(memo)) { score += WEIGHTS.wish; reasons.push('꼭 가 보고 싶다고 메모한 곳'); }
  return score ? { score, reasons } : null;
}

// 방문 기록으로 만든 취향(profile.js)을 반영해요.
function personalScorer(ctx, p, f) {
  const pr = ctx.profile;
  if (!pr || !pr.totalVisits) return null;
  let score = 0;
  const reasons = [];

  const cat = pr.categories.find((c) => c.key && c.key === p.category);
  if (cat) {
    score += WEIGHTS.personalCategory * cat.affinity;
    if (cat.affinity >= 0.2) reasons.push(cat.avgRating >= 4 ? `만족도 높았던 '${cat.key}' 유형` : `자주 가는 '${cat.key}' 유형`);
  }
  const grp = pr.groups.find((g) => g.key === f.group);
  if (grp) {
    score += WEIGHTS.personalGroup * grp.affinity;
    if (!cat && grp.affinity >= 0.2) reasons.push(`좋아하는 ${grp.label} 쪽이에요`);
  }
  const reg = pr.regions.find((r) => r.key && r.key === p.region);
  if (reg && pr.totalVisits >= 2 && reg.affinity > 0) {
    score += WEIGHTS.personalRegion * reg.share;
    if (reg.share >= 0.3 && reg.visits >= 2) reasons.push(`자주 가는 ${reg.key}에 있어요`);
  }
  const twin = pr.liked.find((l) => l.placeId !== p.id && ((l.category && l.category === p.category) || l.group === f.group));
  if (twin && f.group !== 'etc') {
    score += WEIGHTS.likedSimilar;
    if (reasons.length < 2) reasons.push(`'${twin.name}'(★${twin.rating})와 비슷한 곳`);
  }
  return { score, reasons };
}

const REASON_ORDER = ['context', 'personal', 'weather', 'time', 'distance', 'unvisited'];
const SCORERS = [distanceScorer, unvisitedScorer, weatherScorer, timeScorer, contextScorer, personalScorer];

/**
 * @param places 저장된 장소 목록 (visitCount, avgRating 포함 가능)
 * @param opts {
 *   lat, lng, weather: weather.current() 결과 또는 null, hour: 0-23, radiusKm, limit, now,
 *   profile: profile.buildProfile() 결과, includeVisited: 가 본 곳도 후보로 쓸지 (기본 false),
 *   scorers: 점수기 목록 바꿔 끼우기
 * }
 */
function recommend(places, opts = {}) {
  const { weather = null, radiusKm = 5, limit = 5, now = Date.now(), profile = null, includeVisited = false } = opts;
  const hasLocation = Number.isFinite(opts.lat) && Number.isFinite(opts.lng);
  const here = hasLocation ? { lat: opts.lat, lng: opts.lng } : null;
  const hour = Number.isFinite(opts.hour) ? opts.hour : new Date(now).getHours();
  const ctx = {
    here, weather, now, profile, slot: timeSlot(hour), month: new Date(now).getMonth() + 1,
  };
  const scorers = opts.scorers || SCORERS;

  const located = places.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  const candidates = includeVisited ? located : located.filter((p) => !p.visited);

  const scored = candidates.map((p) => {
    const setting = placeSetting(p);
    const f = { kind: placeKind(p), setting, group: placeGroup(p), distanceKm: here ? distanceKm(here, p) : null };
    let score = 0;
    const tagged = [];
    const breakdown = {};
    for (const s of scorers) {
      const r = s(ctx, p, f);
      if (!r) continue;
      const name = s.name.replace(/Scorer$/, '') || 'custom';
      score += r.score;
      breakdown[name] = Math.round(r.score * 10) / 10;
      for (const reason of r.reasons || []) tagged.push({ reason, order: REASON_ORDER.indexOf(name) });
    }
    // 나만의 이유(메모·취향)를 먼저, 누구에게나 같은 이유(거리·미방문)는 뒤에 보여 줘요.
    const reasons = tagged
      .sort((a, b) => (a.order < 0 ? 99 : a.order) - (b.order < 0 ? 99 : b.order))
      .map((t) => t.reason);
    return {
      place: p,
      score: Math.round(score * 10) / 10,
      distanceKm: f.distanceKm,
      distanceText: f.distanceKm === null ? null : formatDistance(f.distanceKm),
      setting,
      settingLabel: SETTING_LABEL[setting],
      reasons: dedupe(reasons).slice(0, 4),
      breakdown,
    };
  });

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

  // 다시 가고 싶은 곳: 별점 4 이상이고 최근 30일 안에 안 간 곳 (미방문 추천과는 따로 보여 줘요)
  const revisit = includeVisited ? [] : located
    .filter((p) => p.visited && Number(p.avgRating) >= 4 && (!p.lastVisitedOn || now - Date.parse(p.lastVisitedOn) > 30 * 86400000))
    .map((p) => ({
      place: p,
      distanceKm: here ? distanceKm(here, p) : null,
      distanceText: here ? formatDistance(distanceKm(here, p)) : null,
      reasons: [`★${p.avgRating} 만족했던 곳`],
    }))
    .filter((r) => !here || r.distanceKm <= radiusKm)
    .sort((a, b) => Number(b.place.avgRating) - Number(a.place.avgRating))
    .slice(0, 2);

  return {
    items: pool.slice(0, limit),
    revisit,
    widened,
    slot: ctx.slot,
    usedWeather: !!weather?.kind,
    usedLocation: !!here,
    usedProfile: !!profile?.totalVisits,
    excludedVisited: includeVisited ? 0 : located.length - candidates.length,
  };
}

const dedupe = (arr) => [...new Set(arr)];

module.exports = {
  recommend, placeKind, distanceKm, timeSlot, formatDistance, SCORERS, WEIGHTS,
  scorers: { distanceScorer, unvisitedScorer, weatherScorer, timeScorer, contextScorer, personalScorer },
};
