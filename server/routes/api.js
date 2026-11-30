const express = require('express');
const multer = require('multer');
const config = require('../config');
const naver = require('../services/naver');
const weatherService = require('../services/weather');
const scrape = require('../services/scrape');
const { findBestPlace } = require('../services/matcher');
const { recommend } = require('../services/recommend');
const { inferRegion, shortCategory } = require('../services/places');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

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

function apiRouter({ places, ocr, search = naver.localSearch, weather = weatherService }) {
  const r = express.Router();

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
    const saved = await places.upsert(req.session.user.id, toSavable({ ...p, lat: Number(p.lat), lng: Number(p.lng) }, { sourceUrl: p.sourceUrl, memo: p.memo }));
    res.json({ ok: true, ...saved, place: await places.get(req.session.user.id, saved.id) });
  });

  r.patch('/places/:id', async (req, res) => {
    const changed = await places.update(req.session.user.id, Number(req.params.id), req.body || {});
    if (!changed) return res.status(404).json({ ok: false, error: '장소를 찾을 수 없어요.' });
    res.json({ ok: true, place: await places.get(req.session.user.id, Number(req.params.id)) });
  });

  r.delete('/places/:id', async (req, res) => {
    const deleted = await places.remove(req.session.user.id, Number(req.params.id));
    res.json({ ok: true, deleted });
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
    const summary = {
      ok: true,
      extracted: { source: extracted.source, url: sourceUrl, text: (extracted.text || '').slice(0, 600) },
      hints: { names: result.ctx.names.slice(0, 5), area: result.ctx.areaHints },
    };

    if (result.status === 'ok' && Number.isFinite(result.place.lat)) {
      const saved = await places.upsert(userId, toSavable(result.place, { sourceUrl }));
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
    const [list, w] = await Promise.all([
      places.list(req.session.user.id),
      weather.current({ lat, lng }),
    ]);
    const result = recommend(list, { lat, lng, hour, weather: w, radiusKm });
    res.json({ ok: true, weather: w, ...result });
  });

  return r;
}

// 라우트에서 던진 에러를 사람이 읽을 수 있는 응답으로 바꿉니다.
function apiErrorHandler(err, _req, res, _next) {
  if (err.code === 'missing_key') return res.status(503).json({ ok: false, error: err.message, code: err.code });
  if (err.code === 'bad_url') return res.status(400).json({ ok: false, error: err.message, code: err.code });
  if (err.code === 'ocr_failed') return res.status(502).json({ ok: false, error: err.message, code: err.code });
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ ok: false, error: '이미지는 10MB까지 올릴 수 있어요.' });
  if (err.response?.status === 401 || err.response?.status === 403) {
    return res.status(502).json({ ok: false, error: '외부 API 인증에 실패했어요. 키를 확인해 주세요.' });
  }
  console.error('API 오류:', err);
  res.status(500).json({ ok: false, error: '처리 중 문제가 생겼어요. 잠시 후 다시 해 주세요.' });
}

module.exports = { apiRouter, apiErrorHandler };
