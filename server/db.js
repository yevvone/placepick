// SQLite 저장소. 예전 auth.db 를 data/placepick.db 로 복사해 두면 그대로 이어서 쓸 수 있어요.
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');
const { placeGroup, placeSetting } = require('./services/placeKind');

function open(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const raw = new sqlite3.Database(file);

  const run = (sql, params = []) => new Promise((resolve, reject) => {
    raw.run(sql, params, function (err) {
      if (err) reject(err); else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
  const get = (sql, params = []) => new Promise((resolve, reject) => {
    raw.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
  });
  const all = (sql, params = []) => new Promise((resolve, reject) => {
    raw.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });

  return { raw, run, get, all, close: () => new Promise((r) => raw.close(() => r())) };
}

// 예전 스키마(users, places)를 유지하면서 필요한 컬럼만 추가합니다.
async function migrate(db) {
  await db.run(`CREATE TABLE IF NOT EXISTS users(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    nickname TEXT
  )`);
  await db.run(`CREATE TABLE IF NOT EXISTS places(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT,
    address TEXT,
    lat REAL,
    lng REAL,
    region TEXT,
    category TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(user_id, name, address)
  )`);

  const cols = new Set((await db.all(`PRAGMA table_info(places)`)).map((c) => c.name));
  const add = {
    phone: 'TEXT',
    link: 'TEXT',
    source_url: 'TEXT',
    memo: 'TEXT',
    visited: 'INTEGER NOT NULL DEFAULT 0',
    visited_at: 'TEXT',
    source_type: 'TEXT', // link | image | search | text | manual
    source_text: 'TEXT', // 게시물 글이나 캡처 글 일부 (추천 맥락에 씀)
    tags: 'TEXT', // JSON 배열 ["데이트","비오는날"]
    bucket: 'INTEGER NOT NULL DEFAULT 0', // 버킷리스트(꼭 가 볼 곳)
  };
  for (const [name, type] of Object.entries(add)) {
    if (!cols.has(name)) await db.run(`ALTER TABLE places ADD COLUMN ${name} ${type}`);
  }
  const userCols = new Set((await db.all(`PRAGMA table_info(users)`)).map((c) => c.name));
  if (!userCols.has('nickname')) await db.run(`ALTER TABLE users ADD COLUMN nickname TEXT`);
  await db.run(`CREATE INDEX IF NOT EXISTS idx_places_user ON places(user_id)`);

  // 방문 기록: 한 장소에 여러 번 다녀온 기록을 쌓아요.
  await db.run(`CREATE TABLE IF NOT EXISTS visits(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    place_id INTEGER NOT NULL,
    visited_on TEXT NOT NULL,
    rating INTEGER,
    review TEXT,
    created_at TEXT NOT NULL
  )`);
  await db.run(`CREATE INDEX IF NOT EXISTS idx_visits_place ON visits(user_id, place_id)`);
  await db.run(`CREATE TABLE IF NOT EXISTS visit_photos(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    visit_id INTEGER NOT NULL,
    file TEXT NOT NULL,
    mime TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`);
  await db.run(`CREATE INDEX IF NOT EXISTS idx_photos_visit ON visit_photos(visit_id)`);

  // 예전 버전에서 "가 봤어요"만 체크해 둔 곳은 방문 기록 1건으로 옮겨 둡니다.
  await db.run(`INSERT INTO visits(user_id, place_id, visited_on, created_at)
    SELECT p.user_id, p.id, substr(COALESCE(p.visited_at, p.created_at), 1, 10), COALESCE(p.visited_at, p.created_at)
    FROM places p WHERE p.visited=1 AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.place_id=p.id)`);
}

const PLACE_COLUMNS = `p.id, p.name, p.address, p.lat, p.lng, p.region, p.category, p.phone, p.link,
  p.source_url AS sourceUrl, p.source_type AS sourceType, p.source_text AS sourceText, p.memo, p.visited,
  p.visited_at AS visitedAt, p.created_at AS createdAt, p.tags, p.bucket,
  (SELECT ph.id FROM visit_photos ph JOIN visits v ON v.id=ph.visit_id WHERE v.place_id=p.id
     ORDER BY v.visited_on DESC, ph.id DESC LIMIT 1) AS coverPhotoId,
  (SELECT COUNT(*) FROM visits v WHERE v.place_id=p.id) AS visitCount,
  (SELECT MAX(visited_on) FROM visits v WHERE v.place_id=p.id) AS lastVisitedOn,
  (SELECT ROUND(AVG(rating), 1) FROM visits v WHERE v.place_id=p.id AND rating IS NOT NULL) AS avgRating`;

function parseTags(raw) {
  try { const t = JSON.parse(raw || '[]'); return Array.isArray(t) ? t : []; } catch { return []; }
}

// 태그: '#' 떼고, 20자까지, 10개까지, 중복 없이
function cleanTags(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const t of list) {
    const v = String(t || '').replace(/^#+/, '').replace(/\s+/g, ' ').trim().slice(0, 20);
    if (v && !out.includes(v)) out.push(v);
    if (out.length >= 10) break;
  }
  return out;
}

function toPlace(row) {
  if (!row) return row;
  const { coverPhotoId, ...rest } = row;
  return {
    ...rest,
    visited: !!row.visited,
    bucket: !!row.bucket,
    tags: parseTags(row.tags),
    coverPhoto: coverPhotoId ? `/api/photos/${coverPhotoId}` : null,
    group: placeGroup(row), // cafe | meal | night | culture | outdoor | etc (화면 아이콘·취향 리포트용)
    setting: placeSetting(row), // indoor | outdoor | unknown
  };
}

// 중복 판정용: 공백·기호를 빼고, "성수점" 같은 지점 꼬리도 떼어 냅니다.
const normName = (s = '') => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}]/gu, '');
const baseName = (s = '') => normName(s).replace(/(본점|[가-힣]{1,6}점)$/u, '') || normName(s);
const normAddr = (s = '') => s.replace(/\s+/g, '').replace(/특별시|광역시/g, '');

function metersBetween(a, b) {
  const R = 6371000;
  const r = (x) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * 같은 장소인지 판단합니다. 저장 경로(링크·캡처·검색)가 달라도 하나로 묶여요.
 * - 네이버 장소 링크가 같으면 같은 곳
 * - 이름이 같거나(지점명 제외) 한쪽이 다른 쪽을 포함하고, 주소가 같거나 80m 안이면 같은 곳
 */
function isSamePlace(a, b) {
  if (a.link && b.link && a.link === b.link) return true;
  const na = baseName(a.name); const nb = baseName(b.name);
  if (!na || !nb) return false;
  const nameMatch = na === nb || (Math.min(na.length, nb.length) >= 2 && (na.includes(nb) || nb.includes(na)));
  if (!nameMatch) return false;
  if (a.address && b.address && normAddr(a.address) === normAddr(b.address)) return true;
  if ([a.lat, a.lng, b.lat, b.lng].every(Number.isFinite)) return metersBetween(a, b) <= 80;
  return false;
}

function placesRepo(db) {
  return {
    async list(userId) {
      const rows = await db.all(
        `SELECT ${PLACE_COLUMNS} FROM places p WHERE p.user_id=? ORDER BY datetime(p.created_at) DESC, p.id DESC`,
        [userId]
      );
      return rows.map(toPlace);
    },
    async get(userId, id) {
      return toPlace(await db.get(`SELECT ${PLACE_COLUMNS} FROM places p WHERE p.user_id=? AND p.id=?`, [userId, id]));
    },
    // 이미 저장한 곳과 같은 장소인지 찾아요. (링크·캡처·검색 어느 경로로 저장했든)
    async findDuplicate(userId, p) {
      const name = (p.name || '').trim();
      const address = (p.address || '').trim();
      const exact = await db.get(`SELECT id FROM places WHERE user_id=? AND name=? AND address=?`, [userId, name, address]);
      if (exact) return exact.id;
      const rows = await db.all(`SELECT id, name, address, lat, lng, link FROM places WHERE user_id=?`, [userId]);
      const hit = rows.find((r) => isSamePlace({ ...p, name, address }, r));
      return hit ? hit.id : null;
    },
    // 같은 장소면 새로 만들지 않고 비어 있는 정보만 채워요.
    async upsert(userId, p) {
      const name = (p.name || '').trim();
      const address = (p.address || '').trim();
      const existingId = await this.findDuplicate(userId, p);
      const values = [p.lat ?? null, p.lng ?? null, p.region || '', p.category || '', p.phone || '', p.link || ''];
      const sourceText = p.sourceText ? String(p.sourceText).slice(0, 600) : null;
      if (existingId) {
        await db.run(
          `UPDATE places SET lat=COALESCE(?, lat), lng=COALESCE(?, lng),
             region=COALESCE(NULLIF(?, ''), region), category=COALESCE(NULLIF(?, ''), category),
             phone=COALESCE(NULLIF(?, ''), phone), link=COALESCE(NULLIF(?, ''), link),
             source_url=COALESCE(source_url, ?), source_type=COALESCE(source_type, ?),
             source_text=COALESCE(source_text, ?), memo=COALESCE(?, memo)
           WHERE id=? AND user_id=?`,
          [...values, p.sourceUrl || null, p.sourceType || null, sourceText, p.memo || null, existingId, userId]
        );
        return { id: existingId, created: false };
      }
      const { lastID } = await db.run(
        `INSERT INTO places(user_id, name, address, lat, lng, region, category, phone, link, source_url, source_type, source_text, memo, tags, bucket, created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [userId, name, address, ...values, p.sourceUrl || null, p.sourceType || 'manual', sourceText, p.memo || null,
          JSON.stringify(cleanTags(p.tags)), p.bucket ? 1 : 0, new Date().toISOString()]
      );
      return { id: lastID, created: true };
    },
    async update(userId, id, patch) {
      const sets = [];
      const params = [];
      if ('memo' in patch) { sets.push('memo=?'); params.push(patch.memo || ''); }
      if ('tags' in patch) { sets.push('tags=?'); params.push(JSON.stringify(cleanTags(patch.tags))); }
      if ('bucket' in patch) { sets.push('bucket=?'); params.push(patch.bucket ? 1 : 0); }
      if ('visited' in patch) {
        sets.push('visited=?', 'visited_at=?');
        params.push(patch.visited ? 1 : 0, patch.visited ? new Date().toISOString() : null);
      }
      if (!sets.length) return 0;
      const { changes } = await db.run(`UPDATE places SET ${sets.join(', ')} WHERE id=? AND user_id=?`, [...params, id, userId]);
      return changes;
    },
    async remove(userId, id) {
      const { changes } = await db.run(`DELETE FROM places WHERE id=? AND user_id=?`, [id, userId]);
      return changes;
    },
  };
}

function toVisit(row, photos = []) {
  return {
    id: row.id,
    placeId: row.place_id,
    visitedOn: row.visited_on,
    rating: row.rating ?? null,
    review: row.review || '',
    createdAt: row.created_at,
    photos: photos.map((ph) => ({ id: ph.id, url: `/api/photos/${ph.id}` })),
  };
}

// 방문 기록과 사진. 사진 파일 자체는 routes 에서 디스크에 쓰고, 여기엔 파일 이름만 둡니다.
function visitsRepo(db) {
  async function attachPhotos(rows) {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const photos = await db.all(
      `SELECT id, visit_id FROM visit_photos WHERE visit_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`,
      ids
    );
    return rows.map((r) => toVisit(r, photos.filter((ph) => ph.visit_id === r.id)));
  }

  // 방문 기록이 바뀌면 장소의 "가 봤어요" 표시도 맞춰 둡니다.
  async function syncPlace(userId, placeId) {
    const last = await db.get(`SELECT MAX(visited_on) AS d FROM visits WHERE user_id=? AND place_id=?`, [userId, placeId]);
    if (last?.d) await db.run(`UPDATE places SET visited=1, visited_at=? WHERE id=? AND user_id=?`, [last.d, placeId, userId]);
  }

  return {
    async listForPlace(userId, placeId) {
      const rows = await db.all(
        `SELECT * FROM visits WHERE user_id=? AND place_id=? ORDER BY visited_on DESC, id DESC`,
        [userId, placeId]
      );
      return attachPhotos(rows);
    },
    // 개인화 추천에 쓰는 전체 기록 (장소 정보 포함)
    async listAll(userId) {
      const rows = await db.all(
        `SELECT v.*, p.name, p.category, p.region FROM visits v JOIN places p ON p.id=v.place_id
         WHERE v.user_id=? ORDER BY v.visited_on DESC, v.id DESC`,
        [userId]
      );
      const withPhotos = await attachPhotos(rows);
      return withPhotos.map((v, i) => ({ ...v, place: { name: rows[i].name, category: rows[i].category, region: rows[i].region } }));
    },
    async get(userId, id) {
      const row = await db.get(`SELECT * FROM visits WHERE user_id=? AND id=?`, [userId, id]);
      if (!row) return null;
      return (await attachPhotos([row]))[0];
    },
    async add(userId, placeId, v) {
      const { lastID } = await db.run(
        `INSERT INTO visits(user_id, place_id, visited_on, rating, review, created_at) VALUES(?,?,?,?,?,?)`,
        [userId, placeId, v.visitedOn, v.rating ?? null, v.review || '', new Date().toISOString()]
      );
      await syncPlace(userId, placeId);
      return lastID;
    },
    async update(userId, id, v) {
      const sets = []; const params = [];
      if ('visitedOn' in v) { sets.push('visited_on=?'); params.push(v.visitedOn); }
      if ('rating' in v) { sets.push('rating=?'); params.push(v.rating ?? null); }
      if ('review' in v) { sets.push('review=?'); params.push(v.review || ''); }
      if (!sets.length) return 0;
      const { changes } = await db.run(`UPDATE visits SET ${sets.join(', ')} WHERE id=? AND user_id=?`, [...params, id, userId]);
      const row = await db.get(`SELECT place_id FROM visits WHERE id=?`, [id]);
      if (row) await syncPlace(userId, row.place_id);
      return changes;
    },
    // 지운 기록에 딸린 사진 파일 이름을 돌려줘서 디스크에서도 지울 수 있게 해요.
    async remove(userId, id) {
      const photos = await db.all(`SELECT file FROM visit_photos WHERE visit_id=? AND user_id=?`, [id, userId]);
      const { changes } = await db.run(`DELETE FROM visits WHERE id=? AND user_id=?`, [id, userId]);
      if (!changes) return { deleted: 0, files: [] };
      await db.run(`DELETE FROM visit_photos WHERE visit_id=? AND user_id=?`, [id, userId]);
      return { deleted: changes, files: photos.map((p) => p.file) };
    },
    async removeForPlace(userId, placeId) {
      const photos = await db.all(
        `SELECT ph.file FROM visit_photos ph JOIN visits v ON v.id=ph.visit_id WHERE v.user_id=? AND v.place_id=?`,
        [userId, placeId]
      );
      await db.run(`DELETE FROM visit_photos WHERE visit_id IN (SELECT id FROM visits WHERE user_id=? AND place_id=?)`, [userId, placeId]);
      await db.run(`DELETE FROM visits WHERE user_id=? AND place_id=?`, [userId, placeId]);
      return photos.map((p) => p.file);
    },
    async addPhoto(userId, visitId, file, mime) {
      const { lastID } = await db.run(
        `INSERT INTO visit_photos(user_id, visit_id, file, mime, created_at) VALUES(?,?,?,?,?)`,
        [userId, visitId, file, mime, new Date().toISOString()]
      );
      return lastID;
    },
    async countPhotos(userId, visitId) {
      const r = await db.get(`SELECT COUNT(*) AS n FROM visit_photos WHERE user_id=? AND visit_id=?`, [userId, visitId]);
      return r.n;
    },
    getPhoto: (userId, id) => db.get(`SELECT * FROM visit_photos WHERE id=? AND user_id=?`, [id, userId]),
    async removePhoto(userId, id) {
      const ph = await db.get(`SELECT file FROM visit_photos WHERE id=? AND user_id=?`, [id, userId]);
      if (!ph) return null;
      await db.run(`DELETE FROM visit_photos WHERE id=? AND user_id=?`, [id, userId]);
      return ph.file;
    },
  };
}

function usersRepo(db) {
  return {
    findByEmail: (email) => db.get(`SELECT * FROM users WHERE email=?`, [email]),
    async create(email, nickname, passwordHash) {
      const { lastID } = await db.run(
        `INSERT INTO users(email, nickname, password_hash, created_at) VALUES(?,?,?,?)`,
        [email, nickname, passwordHash, new Date().toISOString()]
      );
      return { id: lastID, email, nickname };
    },
  };
}

module.exports = { open, migrate, placesRepo, usersRepo, visitsRepo, isSamePlace, cleanTags };
