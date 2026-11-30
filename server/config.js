// 모든 설정은 환경변수(.env)에서만 읽습니다. 코드에 키를 직접 쓰지 마세요.
const path = require('path');
const crypto = require('crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const ROOT = path.join(__dirname, '..');
const env = process.env;

let sessionSecret = env.SESSION_SECRET;
if (!sessionSecret) {
  sessionSecret = crypto.randomBytes(32).toString('hex');
  console.warn('⚠️  SESSION_SECRET이 없어 임시 값을 씁니다. 서버를 다시 켜면 로그인이 풀려요.');
}

const config = {
  port: Number(env.PORT) || 3000,
  isProduction: env.NODE_ENV === 'production',
  rootDir: ROOT,
  publicDir: path.join(ROOT, 'public'),
  dataDir: path.resolve(ROOT, env.DATA_DIR || 'data'),
  sessionSecret,
  naver: {
    clientId: env.NAVER_CLIENT_ID || '',
    clientSecret: env.NAVER_CLIENT_SECRET || '',
    mapClientId: env.NAVER_MAP_CLIENT_ID || '',
  },
  weatherApiKey: env.WEATHERAPI_KEY || '',
};

config.missingKeys = () => {
  const missing = [];
  if (!config.naver.clientId || !config.naver.clientSecret) missing.push('NAVER_CLIENT_ID / NAVER_CLIENT_SECRET (장소 검색)');
  if (!config.naver.mapClientId) missing.push('NAVER_MAP_CLIENT_ID (지도)');
  if (!config.weatherApiKey) missing.push('WEATHERAPI_KEY (날씨)');
  return missing;
};

module.exports = config;
