const path = require('path');
const config = require('./config');
const { open, migrate } = require('./db');
const { createApp } = require('./app');

async function main() {
  const db = open(path.join(config.dataDir, 'placepick.db'));
  await migrate(db);
  const app = createApp(db);
  app.listen(config.port, () => {
    console.log(`PlacePick 실행 중: http://localhost:${config.port}`);
    const missing = config.missingKeys();
    if (missing.length) {
      console.warn('⚠️  아직 설정되지 않은 키가 있어요 (.env 확인):');
      missing.forEach((m) => console.warn(`   - ${m}`));
    }
  });
}

main().catch((err) => {
  console.error('서버를 시작하지 못했어요:', err);
  process.exit(1);
});
