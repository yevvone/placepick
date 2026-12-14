// 방문 기록으로 "내 취향"을 계산합니다.
// 지금은 단순한 규칙(별점·횟수·최근성 가중 평균)이지만, 추천 엔진은 이 결과의 모양만 알면 되므로
// 나중에 협업 필터링이나 임베딩 기반 모델로 바꿔도 recommend.js 를 건드릴 필요가 없어요.

const { placeGroup, GROUP_LABEL } = require('./placeKind');

const HALF_LIFE_DAYS = 180; // 반년 지난 기록은 절반만 반영

// 별점 → -1 ~ +1. 별점 없이 다녀오기만 한 기록은 살짝 긍정(+0.25)으로 봐요.
function visitSignal(rating) {
  if (rating === null || rating === undefined) return 0.25;
  return Math.max(-1, Math.min(1, (Number(rating) - 3) / 2));
}

function recencyWeight(visitedOn, now) {
  const days = Math.max(0, (now - Date.parse(visitedOn || now)) / 86400000);
  return 0.5 ** (days / HALF_LIFE_DAYS);
}

// 기록이 적을 때 한두 번의 방문으로 과하게 쏠리지 않도록 0 쪽으로 당겨 줍니다.
const PRIOR = 1.5;
function affinity(sumSignal, sumWeight) {
  return sumSignal / (sumWeight + PRIOR);
}

function bump(map, key, signal, weight) {
  if (!key) return;
  const e = map.get(key) || { key, visits: 0, sumSignal: 0, sumWeight: 0, ratings: [] };
  e.visits += 1;
  e.sumSignal += signal * weight;
  e.sumWeight += weight;
  map.set(key, e);
  return e;
}

function finalize(map) {
  return [...map.values()]
    .map((e) => ({
      key: e.key,
      visits: e.visits,
      avgRating: e.ratings.length ? Math.round((e.ratings.reduce((a, b) => a + b, 0) / e.ratings.length) * 10) / 10 : null,
      affinity: Math.round(affinity(e.sumSignal, e.sumWeight) * 100) / 100,
    }))
    .sort((a, b) => b.affinity - a.affinity || b.visits - a.visits);
}

/**
 * @param visits [{ visitedOn, rating, place: { name, category, region }, placeId }]
 * @returns profile — recommend() 의 opts.profile 로 넘겨요.
 */
function buildProfile(visits = [], { now = Date.now() } = {}) {
  const categories = new Map();
  const groups = new Map();
  const regions = new Map();
  const liked = []; // 만족한 곳 (별점 4 이상)
  const placeIds = new Set();

  for (const v of visits) {
    const signal = visitSignal(v.rating);
    const w = recencyWeight(v.visitedOn, now);
    const p = v.place || {};
    placeIds.add(v.placeId);
    for (const [map, key] of [[categories, p.category], [groups, placeGroup(p)], [regions, p.region]]) {
      const e = bump(map, key, signal, w);
      if (e && v.rating) e.ratings.push(Number(v.rating));
    }
    if (Number(v.rating) >= 4) liked.push({ placeId: v.placeId, name: p.name, category: p.category, group: placeGroup(p), rating: Number(v.rating) });
  }

  const totalVisits = visits.length;
  const regionList = finalize(regions).map((r) => ({ ...r, share: totalVisits ? Math.round((r.visits / totalVisits) * 100) / 100 : 0 }));

  return {
    totalVisits,
    visitedPlaces: placeIds.size,
    ratedVisits: visits.filter((v) => v.rating).length,
    categories: finalize(categories),
    groups: finalize(groups).map((g) => ({ ...g, label: GROUP_LABEL[g.key] || g.key })),
    regions: regionList,
    liked: liked.sort((a, b) => b.rating - a.rating),
  };
}

// 화면에 보여 줄 짧은 요약
function summarizeProfile(profile) {
  if (!profile || !profile.totalVisits) {
    return { level: 0, message: '방문 기록을 남기면 취향에 맞춰 추천이 달라져요.', likes: [], areas: [] };
  }
  const likes = profile.groups.filter((g) => g.affinity > 0.1).slice(0, 3).map((g) => g.label);
  const cats = profile.categories.filter((c) => c.affinity > 0.15).slice(0, 3).map((c) => c.key);
  const areas = profile.regions.filter((r) => r.visits >= 2).slice(0, 2).map((r) => r.key);
  const level = profile.totalVisits >= 10 ? 3 : profile.totalVisits >= 4 ? 2 : 1;
  return {
    level,
    message: level === 1 ? '기록이 조금 더 쌓이면 취향이 더 뚜렷해져요.' : '방문 기록을 바탕으로 추천하고 있어요.',
    likes: [...new Set([...cats, ...likes])].slice(0, 4),
    areas,
    totalVisits: profile.totalVisits,
    ratedVisits: profile.ratedVisits,
  };
}

module.exports = { buildProfile, summarizeProfile, visitSignal, recencyWeight };
