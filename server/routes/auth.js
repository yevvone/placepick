const express = require('express');
const bcrypt = require('bcrypt');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// 아주 단순한 로그인 시도 제한 (IP당 10분에 10번)
function loginLimiter() {
  const hits = new Map();
  return (req, res, next) => {
    const key = req.ip;
    const now = Date.now();
    const list = (hits.get(key) || []).filter((t) => now - t < 10 * 60 * 1000);
    if (list.length >= 10) return res.status(429).json({ ok: false, error: '로그인 시도가 너무 많아요. 잠시 후 다시 해 주세요.' });
    list.push(now);
    hits.set(key, list);
    next();
  };
}

function requireLogin(req, res, next) {
  if (req.session?.user) return next();
  if (req.path.startsWith('/api') || req.originalUrl.startsWith('/api') || (req.get('accept') || '').includes('json')) {
    return res.status(401).json({ ok: false, error: '로그인이 필요해요.' });
  }
  return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl || '/')}`);
}

function startSession(req, user) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.user = { id: user.id, email: user.email, nickname: user.nickname || user.email.split('@')[0] };
      req.session.save((e) => (e ? reject(e) : resolve()));
    });
  });
}

function authRouter(users) {
  const r = express.Router();
  const limit = loginLimiter();

  r.get('/me', (req, res) => {
    if (req.session?.user) return res.json({ ok: true, user: req.session.user });
    return res.status(401).json({ ok: false });
  });

  r.post('/register', limit, async (req, res, next) => {
    try {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const nickname = String(req.body?.nickname || '').trim().slice(0, 20);
      const password = String(req.body?.password || '');
      if (!EMAIL_RE.test(email)) return res.status(400).json({ ok: false, error: '이메일 형식을 확인해 주세요.' });
      if (!nickname) return res.status(400).json({ ok: false, error: '닉네임을 입력해 주세요.' });
      if (password.length < 8) return res.status(400).json({ ok: false, error: '비밀번호는 8자 이상이어야 해요.' });
      if (await users.findByEmail(email)) return res.status(409).json({ ok: false, error: '이미 가입된 이메일이에요.' });
      const user = await users.create(email, nickname, await bcrypt.hash(password, 10));
      await startSession(req, user);
      res.json({ ok: true, user: req.session.user });
    } catch (e) { next(e); }
  });

  r.post('/login', limit, async (req, res, next) => {
    try {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      const row = email && (await users.findByEmail(email));
      if (!row || !(await bcrypt.compare(password, row.password_hash))) {
        return res.status(401).json({ ok: false, error: '이메일이나 비밀번호가 맞지 않아요.' });
      }
      await startSession(req, row);
      res.json({ ok: true, user: req.session.user });
    } catch (e) { next(e); }
  });

  r.post('/logout', (req, res) => {
    req.session.destroy(() => {
      res.clearCookie('placepick.sid');
      res.json({ ok: true });
    });
  });

  return r;
}

module.exports = { authRouter, requireLogin };
