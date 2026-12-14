const path = require('path');
const fs = require('fs');
const express = require('express');
const session = require('express-session');
const FileStore = require('session-file-store')(session);
const config = require('./config');
const { authRouter, requireLogin } = require('./routes/auth');
const { apiRouter, apiErrorHandler } = require('./routes/api');
const { placesRepo, usersRepo, visitsRepo } = require('./db');

/**
 * @param db  db.open() 결과 (migrate 완료된 상태)
 * @param opts.sessionStore  테스트에서는 MemoryStore 를 넘겨요
 * @param opts.ocr / opts.search  외부 서비스 대체용 (테스트)
 */
function createApp(db, opts = {}) {
  const app = express();
  app.disable('x-powered-by');
  if (config.isProduction) app.set('trust proxy', 1);

  app.use(express.json({ limit: '200kb' }));
  app.use(express.urlencoded({ extended: false }));

  let store = opts.sessionStore;
  if (!store) {
    const dir = path.join(config.dataDir, 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    store = new FileStore({ path: dir, retries: 1, logFn: () => {} });
  }
  app.use(session({
    name: 'placepick.sid',
    store,
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', secure: 'auto', maxAge: 1000 * 60 * 60 * 24 * 30 },
  }));

  app.get('/health', (_req, res) => res.json({ ok: true }));

  app.use('/auth', authRouter(usersRepo(db)));
  app.use('/api', requireLogin, apiRouter({
    places: placesRepo(db),
    visits: visitsRepo(db),
    photoDir: opts.photoDir || path.join(config.dataDir, 'uploads'),
    ocr: opts.ocr || require('./services/ocr'),
    search: opts.search,
    weather: opts.weather,
  }));
  app.use('/api', apiErrorHandler);
  app.use('/auth', apiErrorHandler);

  // 화면: public/ 폴더만 공개합니다. (프로젝트 폴더 전체를 열지 않아요)
  const page = (file) => (_req, res) => res.sendFile(path.join(config.publicDir, file));
  app.get('/login', page('login.html'));
  app.get('/register', page('login.html'));
  app.get(['/', '/app'], (req, res, next) => {
    if (!req.session?.user) return res.redirect('/login');
    res.set('Cache-Control', 'no-store');
    return page('index.html')(req, res, next);
  });
  app.use(express.static(config.publicDir, { index: false }));

  app.use((_req, res) => res.status(404).send('페이지를 찾을 수 없어요.'));
  return app;
}

module.exports = { createApp };
