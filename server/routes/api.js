const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const config = require('../config');
const naver = require('../services/naver');
const weatherService = require('../services/weather');
const scrape = require('../services/scrape');
const { findBestPlace } = require('../services/matcher');
const { recommend } = require('../services/recommend');
const { buildProfile, summarizeProfile } = require('../services/profile');
const { discoverNearby } = require('../services/discover');
const { inferRegion, shortCategory } = require('../services/places');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

// 방문 사진: 장당 10MB, 한 번에 5장까지
const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 5 },
  fileFilter: (_req, file, cb) => cb(null, /^image\/(jpeg|png|webp|gif|heic|heif)$/.test(file.mimetype)),
});
const MAX_PHOTOS_PER_VISIT = 10;

// 확장자만 믿지 않고 파일 앞부분으로 진짜 이미지인지 확인해요.
function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', mime: 'image/png' };
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return { ext: 'gif', mime: 'image/gif' };
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp' && /^(heic|heix|mif1|msf1|heif)/.test(buf.subarray(8, 12).toString('ascii'))) return { ext: 'heic', mime: 'image/heic' };
  return null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function parseVisitInput(body = {}, { partial = false } = {}) {
  const out = {};
  if (!partial || 'visitedOn' in body) {
    const d = String(body.visitedOn || '').trim();
    if (!DATE_RE.test(d) || Number.isNaN(Date.parse(d))) return { error: '방문 날짜를 YYYY-MM-DD 로 알려 주세요.' };
    if (Date.parse(d) > Date.now() + 36 * 3600 * 1000) return { error: '미래 날짜로는 기록할 수 없어요.' };
    out.visitedOn = d;
  }
  if ('rating' in body) {
    const r = body.rating === '' || body.rating === null ? null : Number(body.rating);
    if (r !== null && !(Number.isInteger(r) && r >= 1 && r <= 5)) return { error: '별점은 1~5 사이로 골라 주세요.' };
    out.rating = r;
  }
  if ('review' in body) out.review = String(body.review || '').trim().slice(0, 1000);
  return { value: out };
}

const today = () => new Date().toISOString().slice(0, 10);

const num = (v) => (v === undefined || v === null || v === '' ? NaN : Number(v));

function toSavable(c, extra = {}) {
  return {
    name: c.name,
    address: c.address,
    lat: c.lat,
    lng: c.lng,
    category: shortCategory(c.category),
    region: inferRegion(c.address),
    phone: c.phone,
    link: c.link,
    ...extra,
  };
}

function sourceTypeOf(source) {
  if (source === 'image' || source === 'text') return source;
  return 'link';
}

function apiRouter({ places, visits, ocr, search = naver.localSearch, weather = weatherService, photoDir }) {
  const r = express.Router();

  async function savePhotos(userId, visitId, files = []) {
    const dir = path.join(photoDir, String(userId));
    await fs.promises.mkdir(dir, { recursive: true });
    const saved = [];
    let skipped = 0;
    let count = await visits.countPhotos(userId, visitId);
    for (const f of files) {
      const kind = sniffImage(f.buffer);
      if (!kind || count >= MAX_PHOTOS_PER_VISIT) { skipped += 1; continue; }
      const name = `${crypto.randomUUID()}.${kind.ext}`;
      await fs.promises.writeFile(path.join(dir, name), f.buffer);
      saved.push(await visits.addPhoto(userId, visitId, `${userId}/${name}`, kind.mime));
      count += 1;
    }
    return { saved, skipped };
  }

  async function deleteFiles(files) {
    await Promise.all(files.map((f) => fs.promises.unlink(path.join(photoDir, f)).catch(() => {})));
  }

  async function loadProfile(userId) {
    return buildProfile(await visits.listAll(userId));
  }

  // 프론트가 쓰는 공개 설정 (지도 Client ID 는 원래 브라우저에 노출되는 값이에요)
  r.get('/config', (_req, res) => {
    res.json({ naverMapClientId: config.naver.mapClientId, missing: config.missingKeys() });
  });

  r.get('/weather', async (req, res) => {
    const data = await weather.current({ lat: num(req.query.lat), lng: num(req.query.lng), city: req.query.city });
    res.json({ ok: !!data, weather: data });
  });

  r.get('/places', async (req, res) => {
    res.json({ ok: true, places: await places.list(req.session.user.id) });
  });

  // 직접 고른 후보를 저장하거나, 손으로 추가할 때
  r.post('/places', async (req, res) => {
    const p = req.body || {};
    if (!p.name || !Number.isFinite(Number(p.lat)) || !Number.isFinite(Number(p.lng))) {
      return res.status(400).json({ ok: false, error: '이름과 좌표가 필요해요.' });
    }
    const sourceType = ['link', 'image', 'text', 'search'].includes(p.sourceType) ? p.sourceType : 'search';
    const saved = await places.upsert(req.session.user.id, toSavable({ ...p, lat: Number(p.lat), lng: Number(p.lng) }, {
      sourceUrl: p.sourceUrl, memo: p.memo, sourceType, sourceText: p.sourceText, tags: p.tags, bucket: p.bucket,
    }));
    res.json({ ok: true, ...saved, duplicate: !saved.created, place: await places.get(req.session.user.id, saved.id) });
  });

  r.get('/places/:id', async (req, res) => {
    const place = await places.get(req.session.user.id, Number(req.params.id));
    if (!place) return res.status(404).json({ ok: false, error: '장소를 찾을 수 없어요.' });
    res.json({ ok: true, place });
  });

  r.patch('/places/:id', async (req, res) => {
    const userId = req.session.user.id;
    const id = Number(req.params.id);
    const body = req.body || {};
    const before = await places.get(userId, id);
    if (!before) return res.status(404).json({ ok: false, error: '장소를 찾을 수 없어요.' });
    await places.update(userId, id, body);
    // "가 봤어요"를 체크하면 오늘 날짜로 방문 기록을 하나 만들어 둬요. (나중에 별점·사진을 채울 수 있게)
    if (body.visited === true && !before.visitCount) {
      const d = DATE_RE.test(body.visitedOn || '') ? body.visitedOn : today();
      await visits.add(userId, id, { visitedOn: d });
    }
    // 체크를 풀면, 내용 없이 체크만 해서 생긴 기록은 같이 지워요. 후기·별점·사진이 있는 기록은 남겨요.
    if (body.visited === false) {
      for (const v of await visits.listForPlace(userId, id)) {
        if (!v.rating && !v.review && !v.photos.length) await visits.remove(userId, v.id);
      }
      await places.update(userId, id, { visited: false });
    }
    res.json({ ok: true, place: await places.get(userId, id) });
  });

  r.delete('/places/:id', async (req, res) => {
    const userId = req.session.user.id;
    const id = Number(req.params.id);
    const deleted = await places.remove(userId, id);
    if (deleted) await deleteFiles(await visits.removeForPlace(userId, id));
    res.json({ ok: true, deleted });
  });

  // ───── 방문 기록 ─────
  r.get('/places/:id/visits', async (req, res) => {
    const userId = req.session.user.id;
    const id = Number(req.params.id);
    if (!(await places.get(userId, id))) return res.status(404).json({ ok: false, error: '장소를 찾을 수 없어요.' });
    res.json({ ok: true, visits: await visits.listForPlace(userId, id) });
  });

  // multipart: visitedOn, rating, review, photos(여러 장)
  r.post('/places/:id/visits', photoUpload.array('photos', 5), async (req, res) => {
    const userId = req.session.user.id;
    const id = Number(req.params.id);
    if (!(await places.get(userId, id))) return res.status(404).json({ ok: false, error: '장소를 찾을 수 없어요.' });
    const body = { visitedOn: today(), ...(req.body || {}) };
    const { value, error } = parseVisitInput(body);
    if (error) return res.status(400).json({ ok: false, error });
    const visitId = await visits.add(userId, id, value);
    const { skipped } = await savePhotos(userId, visitId, req.files);
    res.json({ ok: true, visit: await visits.get(userId, visitId), skippedPhotos: skipped, place: await places.get(userId, id) });
  });

  r.patch('/visits/:id', async (req, res) => {
    const userId = req.session.user.id;
    const id = Number(req.params.id);
    const { value, error } = parseVisitInput(req.body || {}, { partial: true });
    if (error) return res.status(400).json({ ok: false, error });
    const changed = await visits.update(userId, id, value);
    if (!changed) return res.status(404).json({ ok: false, error: '방문 기록을 찾을 수 없어요.' });
    const visit = await visits.get(userId, id);
    res.json({ ok: true, visit, place: await places.get(userId, visit.placeId) });
  });

  r.delete('/visits/:id', async (req, res) => {
    const userId = req.session.user.id;
    const visit = await visits.get(userId, Number(req.params.id));
    if (!visit) return res.status(404).json({ ok: false, error: '방문 기록을 찾을 수 없어요.' });
    const { files } = await visits.remove(userId, visit.id);
    await deleteFiles(files);
    // 마지막 기록을 지우면 "안 가본 곳"으로 돌려놔요.
    const left = await visits.listForPlace(userId, visit.placeId);
    if (!left.length) await places.update(userId, visit.placeId, { visited: false });
    res.json({ ok: true, deleted: 1, place: await places.get(userId, visit.placeId) });
  });

  r.post('/visits/:id/photos', photoUpload.array('photos', 5), async (req, res) => {
    const userId = req.session.user.id;
    const visit = await visits.get(userId, Number(req.params.id));
    if (!visit) return res.status(404).json({ ok: false, error: '방문 기록을 찾을 수 없어요.' });
    if (!req.files?.length) return res.status(400).json({ ok: false, error: '사진 파일을 골라 주세요.' });
    const { saved, skipped } = await savePhotos(userId, visit.id, req.files);
    if (!saved.length) return res.status(400).json({ ok: false, error: `사진을 올리지 못했어요. (jpg·png·webp·gif·heic, 기록당 ${MAX_PHOTOS_PER_VISIT}장까지)` });
    res.json({ ok: true, visit: await visits.get(userId, visit.id), skippedPhotos: skipped });
  });

  r.get('/photos/:id', async (req, res) => {
    const ph = await visits.getPhoto(req.session.user.id, Number(req.params.id));
    if (!ph) return res.status(404).json({ ok: false, error: '사진을 찾을 수 없어요.' });
    res.set({ 'Content-Type': ph.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400' });
    res.sendFile(path.join(photoDir, ph.file), (err) => {
      if (err && !res.headersSent) res.status(404).json({ ok: false, error: '사진 파일이 없어요.' });
    });
  });

  r.delete('/photos/:id', async (req, res) => {
    const file = await visits.removePhoto(req.session.user.id, Number(req.params.id));
    if (!file) return res.status(404).json({ ok: false, error: '사진을 찾을 수 없어요.' });
    await deleteFiles([file]);
    res.json({ ok: true, deleted: 1 });
  });

  // 전체 방문 기록 (최근순)
  r.get('/visits', async (req, res) => {
    res.json({ ok: true, visits: await visits.listAll(req.session.user.id) });
  });

  // 방문 기록으로 만든 취향 요약
  r.get('/profile', async (req, res) => {
    const profile = await loadProfile(req.session.user.id);
    res.json({ ok: true, summary: summarizeProfile(profile), profile });
  });

  // 장소 이름으로 직접 검색
  r.get('/search', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) return res.status(400).json({ ok: false, error: '검색어를 입력해 주세요.' });
    res.json({ ok: true, candidates: await search(q) });
  });

  /**
   * 캡처나 링크를 받아 장소를 찾고, 확실하면 바로 저장합니다.
   * - multipart: image 파일 (스크린샷)
   * - JSON: { url } 또는 { text }
   */
  r.post('/capture', upload.single('image'), async (req, res) => {
    const userId = req.session.user.id;
    let extracted;
    if (req.file) {
      const text = await ocr.recognize(req.file.buffer);
      extracted = { source: 'image', text, title: '' };
    } else if (req.body?.url) {
      const url = String(req.body.url).trim();
      const page = await scrape.extractFromUrl(url);
      extracted = { source: page.source, text: page.text, title: page.title, url: page.url };
    } else if (req.body?.text) {
      extracted = { source: 'text', text: String(req.body.text).slice(0, 5000), title: '' };
    } else {
      return res.status(400).json({ ok: false, error: '이미지, 링크, 글 중 하나를 보내 주세요.' });
    }

    if (!extracted.text && !extracted.title) {
      return res.json({
        ok: true,
        status: 'no_text',
        extracted,
        message: extracted.source === 'instagram'
          ? '인스타그램이 게시물 내용을 막아서 읽지 못했어요. 게시물을 캡처해서 올려 주세요.'
          : '글자를 찾지 못했어요. 다른 캡처나 링크로 해 볼까요?',
      });
    }

    const result = await findBestPlace(extracted, search);
    const sourceUrl = extracted.url || null;
    const sourceType = sourceTypeOf(extracted.source);
    const sourceText = [extracted.title, extracted.text].filter(Boolean).join('\n').slice(0, 600);
    const summary = {
      ok: true,
      extracted: { source: extracted.source, sourceType, url: sourceUrl, text: sourceText },
      hints: { names: result.ctx.names.slice(0, 5), area: result.ctx.areaHints },
    };

    if (result.status === 'ok' && Number.isFinite(result.place.lat)) {
      const saved = await places.upsert(userId, toSavable(result.place, { sourceUrl, sourceType, sourceText }));
      return res.json({
        ...summary,
        status: 'saved',
        created: saved.created,
        place: await places.get(userId, saved.id),
        reasons: result.place.reasons,
        alternatives: result.candidates.slice(1, 4),
      });
    }
    if (result.status === 'ok' || result.status === 'ambiguous') {
      return res.json({ ...summary, status: 'choose', candidates: result.candidates });
    }
    return res.json({ ...summary, status: 'not_found', message: '이 내용으로는 장소를 못 찾았어요. 이름으로 직접 검색해 보세요.' });
  });

  r.get('/recommend', async (req, res) => {
    const lat = num(req.query.lat);
    const lng = num(req.query.lng);
    const hour = num(req.query.hour);
    const radiusKm = Math.min(Math.max(num(req.query.radius) || 5, 0.5), 50);
    const limit = Math.min(Math.max(num(req.query.limit) || 5, 1), 30);
    const includeVisited = req.query.includeVisited === '1';
    const userId = req.session.user.id;
    const [list, w, profile] = await Promise.all([
      places.list(userId),
      weather.current({ lat, lng }),
      loadProfile(userId),
    ]);
    const result = recommend(list, { lat, lng, hour, weather: w, radiusKm, profile, includeVisited, limit });
    res.json({ ok: true, weather: w, profile: summarizeProfile(profile), ...result });
  });

  // 저장하지 않은 근처 새 장소 (네이버 지역 검색 + 거리 재계산)
  r.get('/discover', async (req, res) => {
    const lat = num(req.query.lat);
    const lng = num(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return res.status(400).json({ ok: false, error: '현재 위치가 필요해요.' });
    const hourQ = num(req.query.hour);
    const userId = req.session.user.id;
    const [list, w, profile] = await Promise.all([places.list(userId), weather.current({ lat, lng }), loadProfile(userId)]);
    const result = await discoverNearby({
      here: { lat, lng }, places: list, weather: w, profile, search,
      hour: Number.isFinite(hourQ) ? hourQ : new Date().getHours(),
    });
    res.json(result);
  });

  return r;
}

// 라우트에서 던진 에러를 사람이 읽을 수 있는 응답으로 바꿉니다.
function apiErrorHandler(err, _req, res, _next) {
  if (err.code === 'missing_key') return res.status(503).json({ ok: false, error: err.message, code: err.code });
  if (err.code === 'bad_url') return res.status(400).json({ ok: false, error: err.message, code: err.code });
  if (err.code === 'ocr_failed') return res.status(502).json({ ok: false, error: err.message, code: err.code });
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ ok: false, error: '이미지는 10MB까지 올릴 수 있어요.' });
  if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') return res.status(400).json({ ok: false, error: '사진은 한 번에 5장까지 올릴 수 있어요.' });
  if (err.response?.status === 401 || err.response?.status === 403) {
    return res.status(502).json({ ok: false, error: '외부 API 인증에 실패했어요. 키를 확인해 주세요.' });
  }
  console.error('API 오류:', err);
  res.status(500).json({ ok: false, error: '처리 중 문제가 생겼어요. 잠시 후 다시 해 주세요.' });
}

module.exports = { apiRouter, apiErrorHandler };
