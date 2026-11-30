// 이미지 속 글자 인식 (tesseract.js, 한국어+영어). 워커는 한 번만 만들어 재사용해요.
// 처음 한 번은 언어 데이터(약 15MB)를 인터넷에서 받아 data/tesseract 에 저장해 둡니다.
const path = require('path');
const fs = require('fs');
const Tesseract = require('tesseract.js');
const config = require('../config');

const LOAD_TIMEOUT = Number(process.env.OCR_LOAD_TIMEOUT_MS) || 90 * 1000;
const RECOGNIZE_TIMEOUT = 45 * 1000;

class OcrError extends Error {
  constructor(msg) { super(msg); this.code = 'ocr_failed'; }
}

function withTimeout(promise, ms, msg) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, reject) => { t = setTimeout(() => reject(new OcrError(msg)), ms); }),
  ]).finally(() => clearTimeout(t));
}

let workerPromise = null;
function reset() {
  const old = workerPromise;
  workerPromise = null;
  if (old) old.then((w) => w.terminate()).catch(() => {});
}

function getWorker() {
  if (!workerPromise) {
    const cachePath = path.join(config.dataDir, 'tesseract');
    fs.mkdirSync(cachePath, { recursive: true });
    // errorHandler 가 없으면 언어 데이터 다운로드 실패 같은 오류에 서버 전체가 꺼져요.
    workerPromise = withTimeout(
      Tesseract.createWorker(['kor', 'eng'], 1, {
        cachePath,
        errorHandler: (err) => console.error('OCR 오류:', err?.message || err),
      }),
      LOAD_TIMEOUT,
      '글자 인식 데이터를 받지 못했어요. 인터넷 연결을 확인해 주세요.'
    );
    workerPromise.catch(() => reset());
  }
  return workerPromise;
}

async function recognize(buffer) {
  try {
    const worker = await getWorker();
    const { data } = await withTimeout(worker.recognize(buffer), RECOGNIZE_TIMEOUT, '글자 인식이 너무 오래 걸려요.');
    return (data.text || '')
      .split('\n')
      .map((l) => l.replace(/\s{2,}/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
  } catch (err) {
    if (err.code !== 'ocr_failed') reset();
    throw err.code === 'ocr_failed' ? err : new OcrError('캡처에서 글자를 읽지 못했어요. 다시 시도해 주세요.');
  }
}

async function shutdown() {
  if (workerPromise) (await workerPromise.catch(() => null))?.terminate();
}

module.exports = { recognize, shutdown };
