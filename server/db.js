// SQLite 저장소. 예전 auth.db 를 data/placepick.db 로 복사해 두면 그대로 이어서 쓸 수 있어요.
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');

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
  };
  for (const [name, type] of Object.entries(add)) {
    if (!cols.has(name)) await db.run(`ALTER TABLE places ADD COLUMN ${name} ${type}`);
  }
  const userCols = new Set((await db.all(`PRAGMA table_info(users)`)).map((c) => c.name));
  if (!userCols.has('nickname')) await db.run(`ALTER TABLE users ADD COLUMN nickname TEXT`);
  await db.run(`CREATE INDEX IF NOT EXISTS idx_places_user ON places(user_id)`);
}

const PLACE_COLUMNS = `id, name, address, lat, lng, region, category, phone, link,
  source_url AS sourceUrl, memo, visited, visited_at AS visitedAt, created_at AS createdAt`;

function toPlace(row) {
  if (!row) return row;
  return { ...row, visited: !!row.visited };
}

function placesRepo(db) {
  return {
    async list(userId) {
      const rows = await db.all(
        `SELECT ${PLACE_COLUMNS} FROM places WHERE user_id=? ORDER BY datetime(created_at) DESC, id DESC`,
        [userId]
      );
      return rows.map(toPlace);
    },
    async get(userId, id) {
      return toPlace(await db.get(`SELECT ${PLACE_COLUMNS} FROM places WHERE user_id=? AND id=?`, [userId, id]));
    },
    // 같은 이름+주소면 새로 만들지 않고 정보를 갱신합니다.
    async upsert(userId, p) {
      const name = (p.name || '').trim();
      const address = (p.address || '').trim();
      const existing = await db.get(`SELECT id FROM places WHERE user_id=? AND name=? AND address=?`, [userId, name, address]);
      const values = [p.lat ?? null, p.lng ?? null, p.region || '', p.category || '', p.phone || '', p.link || ''];
      if (existing) {
        await db.run(
          `UPDATE places SET lat=?, lng=?, region=?, category=?, phone=?, link=?,
             source_url=COALESCE(?, source_url), memo=COALESCE(?, memo) WHERE id=?`,
          [...values, p.sourceUrl || null, p.memo || null, existing.id]
        );
        return { id: existing.id, created: false };
      }
      const { lastID } = await db.run(
        `INSERT INTO places(user_id, name, address, lat, lng, region, category, phone, link, source_url, memo, created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
        [userId, name, address, ...values, p.sourceUrl || null, p.memo || null, new Date().toISOString()]
      );
      return { id: lastID, created: true };
    },
    async update(userId, id, patch) {
      const sets = [];
      const params = [];
      if ('memo' in patch) { sets.push('memo=?'); params.push(patch.memo || ''); }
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

module.exports = { open, migrate, placesRepo, usersRepo };
