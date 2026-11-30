// 글(캡션·OCR 결과)에서 가게 이름 후보를 뽑고, 네이버 검색 결과 중 가장 그럴듯한 곳을 고릅니다.
const jaro = require('jaro-winkler');
const stringSimilarity = require('string-similarity');

const CATEGORY_WORDS = ['카페', '베이커리', '브런치', '라멘', '스시', '와인바', '와인', '디저트', '펍', '바', '버거',
  '피자', '파스타', '한식', '중식', '양식', '일식', '맛집', '술집', '이자카야', '고기', '국밥', '빵집', '전시', '팝업'];
const MENU_WORDS = ['말차', '크루아상', '티라미수', '라떼', '규동', '와인', '스콘', '케이크', '파스타', '피자', '버거',
  '커피', '빙수', '돈까스', '라멘', '초밥', '냉면', '삼겹살', '도넛', '베이글', '소금빵'];
const NOISE = /^(광고|협찬|내돈내산|좋아요|댓글|팔로우|follow|like|instagram|reels?|게시물|더\s?보기|저장|공유)$/i;

const CHO = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
function cho(str = '') {
  let out = '';
  for (const ch of str.normalize('NFC')) {
    const code = ch.charCodeAt(0) - 0xac00;
    if (code >= 0 && code <= 11171) out += CHO[Math.floor(code / 588)];
    else if (/[A-Za-z]/.test(ch)) out += ch.toLowerCase();
  }
  return out;
}

const normalize = (s = '') => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}]/gu, '');
const tokenSet = (s = '') => new Set(s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean));
function jaccard(a = '', b = '') {
  const A = tokenSet(a); const B = tokenSet(b);
  const inter = [...A].filter((x) => B.has(x)).length;
  return inter / (new Set([...A, ...B]).size || 1);
}

function nameSimilarity(a, b) {
  const na = normalize(a); const nb = normalize(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  // 한쪽이 다른 쪽을 포함하면(예: "온니앙" vs "온니앙 성수점") 높게 봅니다.
  if (na.length >= 2 && nb.length >= 2 && (na.includes(nb) || nb.includes(na))) {
    return 0.88 + 0.1 * (Math.min(na.length, nb.length) / Math.max(na.length, nb.length));
  }
  const base = Math.max(jaro(na, nb), stringSimilarity.compareTwoStrings(na, nb), jaccard(a, b));
  const ca = cho(a); const cb = cho(b);
  const choScore = ca && cb ? stringSimilarity.compareTwoStrings(ca, cb) * 0.9 : 0;
  return Math.max(base, choScore);
}

const SIDO = '(서울|경기|인천|부산|대전|대구|광주|울산|세종|강원|충북|충남|전북|전남|경북|경남|제주)[가-힣]*';
const ADDRESS_RE = new RegExp(`${SIDO}\\s+[가-힣]+(시|군|구)(\\s+[가-힣]+(구|읍|면))?\\s+[가-힣0-9.]+(로|길|동|가)(\\s*\\d+(-\\d+)?)?(\\s*(번길|길)\\s*\\d+(-\\d+)?)?`, 'g');
const SHORT_ADDRESS_RE = /[가-힣]+(구|군)\s+[가-힣0-9.]+(로|길)\s*\d+(-\d+)?/g;

function extractAddresses(text = '') {
  const found = new Set();
  for (const re of [ADDRESS_RE, SHORT_ADDRESS_RE]) {
    for (const m of text.matchAll(re)) found.add(m[0].replace(/\s+/g, ' ').trim());
  }
  const all = [...found];
  // "서울 마포구 와우산로 21" 이 있으면 그 안에 든 "마포구 와우산로 21" 은 뺍니다.
  return all.filter((a) => !all.some((b) => b !== a && b.includes(a)));
}

function extractAreaHints(text = '') {
  const hints = new Set();
  const re = /(서울|경기|인천|부산|대전|대구|광주|울산|세종|제주)|([가-힣]{1,5}(구|군))(?![가-힣])|([A-Za-z가-힣]{1,8}역)|([가-힣]{2,4}동)(?![가-힣])|(성수|연남|망원|합정|을지로|익선|한남|이태원|압구정|가로수길|서촌|북촌|해방촌|문래|용리단길|송리단길|망리단길)/g;
  for (const m of text.matchAll(re)) hints.add(m[0]);
  return [...hints].slice(0, 6);
}

function extractPhones(text = '') {
  return [...new Set(text.match(/0\d{1,2}[-.\s]?\d{3,4}[-.\s]?\d{4}/g) || [])];
}

function cleanName(s = '') {
  return s
    .replace(/[\u{1F300}-\u{1FAFF}☀-➿️]/gu, ' ')
    .replace(/["“”'‘’「」『』\[\]<>]/g, '')
    .replace(/^(상호|가게|가게명|매장|매장명|장소|위치|place|store)\s*[:：-]\s*/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// 이름 후보를 신뢰도 순으로 모읍니다.
function extractNames(text = '', hashtags = []) {
  const strong = [];
  const weak = [];
  const push = (list, raw) => {
    const s = cleanName(raw);
    if (s.length < 2 || s.length > 30 || NOISE.test(s) || /^\d+$/.test(s)) return;
    list.push(s);
    const trimmed = s.replace(/\s*(본점|[가-힣]+역점|[가-힣]+점)$/, '').trim();
    if (trimmed !== s && trimmed.length >= 2) list.push(trimmed);
  };
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);

  for (const line of lines) {
    // 📍가게이름, 📍 가게이름 / 주소
    const pin = line.match(/📍\s*([^\n/|,·]+)/u);
    if (pin && !extractAddresses(pin[1]).length) push(strong, pin[1]);
    const labeled = line.match(/(상호|가게명?|매장명?|장소|store|place)\s*[:：]\s*([^\n/|,]+)/i);
    if (labeled) push(strong, labeled[2]);
  }
  for (const m of text.matchAll(/@([A-Za-z0-9._]{3,30})/g)) {
    push(weak, m[1].replace(/[._]+/g, ' '));
  }
  for (const tag of hashtags) {
    const t = tag.replace(/^#/, '');
    push(weak, t);
    const stripped = t.replace(/(맛집|카페|추천|투어|데이트|여행|탐방|일상|스타그램)+$/, '');
    if (stripped !== t) push(weak, stripped);
  }
  for (const line of lines.slice(0, 40)) {
    if (extractAddresses(line).length) continue;
    if (CATEGORY_WORDS.some((w) => line.includes(w)) && line.length <= 25) push(weak, line);
    const head = line.split(/[(:\-|·•,]/)[0];
    if (head && head.length >= 2 && head.length <= 15) push(weak, head);
  }
  const uniq = (arr) => [...new Set(arr)];
  const strongU = uniq(strong);
  return { strong: strongU, weak: uniq(weak).filter((n) => !strongU.includes(n)) };
}

function buildContext({ text = '', title = '' } = {}) {
  const all = [title, text].filter(Boolean).join('\n');
  const hashtags = all.match(/#[\p{L}\p{N}_]+/gu) || [];
  const body = all.replace(/#[\p{L}\p{N}_]+/gu, ' ');
  const names = extractNames(body, hashtags);
  return {
    strongNames: names.strong,
    weakNames: names.weak,
    names: [...names.strong, ...names.weak].slice(0, 12),
    addresses: extractAddresses(body),
    areaHints: extractAreaHints(all),
    phoneHints: extractPhones(all),
    textKeywords: CATEGORY_WORDS.filter((w) => all.includes(w)),
    menuHints: MENU_WORDS.filter((w) => all.includes(w)),
  };
}

function buildQueries(ctx, max = 8) {
  const q = [];
  ctx.addresses.slice(0, 2).forEach((a) => {
    // 주소만으로는 가게를 못 찾으니, 이름 후보와 함께 검색합니다.
    if (ctx.names[0]) q.push(`${ctx.names[0]} ${a.split(' ').slice(0, 2).join(' ')}`);
  });
  const area = ctx.areaHints.find((h) => /(구|동|역)$/.test(h)) || ctx.areaHints[0];
  for (const name of ctx.names.slice(0, 6)) {
    if (area && !name.includes(area)) q.push(`${name} ${area}`);
    q.push(name);
  }
  return [...new Set(q.map((s) => s.trim()).filter((s) => s.length >= 2))].slice(0, max);
}

function scoreCandidate(c, ctx) {
  const reasons = [];
  let score = 0;
  const strongSim = Math.max(0, ...ctx.strongNames.map((n) => nameSimilarity(n, c.name)));
  const weakSim = Math.max(0, ...ctx.weakNames.map((n) => nameSimilarity(n, c.name)));
  const nameScore = Math.max(strongSim, weakSim * 0.92);
  score += nameScore * 50;
  if (nameScore > 0.85) reasons.push('가게 이름이 거의 같아요');
  else if (nameScore > 0.7) reasons.push('가게 이름이 비슷해요');

  const addr = (c.address || '').replace(/\s+/g, ' ');
  if (ctx.addresses.some((a) => addr.includes(a.split(' ').slice(-2).join(' ')))) { score += 25; reasons.push('주소가 일치해요'); } else if (ctx.areaHints.some((h) => addr.includes(h.replace(/역$/, '')))) { score += 10; reasons.push('동네가 일치해요'); }

  const digits = (c.phone || '').replace(/\D/g, '');
  if (digits && ctx.phoneHints.some((p) => p.replace(/\D/g, '') === digits)) { score += 15; reasons.push('전화번호가 일치해요'); }

  if (ctx.textKeywords.some((k) => (c.category || '').includes(k))) { score += 6; reasons.push('업종이 맞아요'); }
  return { score: Math.round(score * 10) / 10, reasons };
}

function rank(candidates, ctx) {
  const ranked = candidates.map((c) => ({ ...c, ...scoreCandidate(c, ctx) })).sort((a, b) => b.score - a.score);
  const [a, b] = ranked;
  let pick = null;
  if (a && a.score >= 45 && (!b || (a.score - b.score) / Math.max(b.score, 1) >= 0.12 || a.score >= 70)) pick = a;
  return { pick, ranked };
}

function dedupe(cands) {
  const seen = new Set();
  return cands.filter((c) => {
    const key = `${normalize(c.name)}|${(c.address || '').trim()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// search(query) => Promise<candidate[]> 를 받아서 테스트에서도 바꿔 끼울 수 있게 했어요.
async function findBestPlace(input, search) {
  const ctx = buildContext(input);
  const queries = buildQueries(ctx);
  if (!queries.length) return { status: 'no_text', ctx, queries };
  const results = await Promise.allSettled(queries.map((q) => search(q)));
  const missingKey = results.find((r) => r.status === 'rejected' && r.reason?.code === 'missing_key');
  if (missingKey) throw missingKey.reason;
  const candidates = dedupe(results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])));
  if (!candidates.length) return { status: 'no_candidates', ctx, queries };
  const { pick, ranked } = rank(candidates, ctx);
  return {
    status: pick ? 'ok' : 'ambiguous',
    place: pick,
    candidates: ranked.slice(0, 5),
    ctx,
    queries,
  };
}

module.exports = { buildContext, buildQueries, extractNames, extractAddresses, extractAreaHints, nameSimilarity, rank, findBestPlace, cho };
