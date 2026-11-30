// 링크에서 게시물 글(캡션)을 가져옵니다. 인스타그램은 로그인 없이 보이는 미리보기(og 태그)만 읽을 수 있어요.
const dns = require('dns').promises;
const net = require('net');
const axios = require('axios');
const cheerio = require('cheerio');

const CRAWLER_UA = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

class UnsafeUrlError extends Error {
  constructor() { super('열 수 없는 주소예요. http(s) 링크인지 확인해 주세요.'); this.code = 'bad_url'; }
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith('::ffff:')) return isPrivateIp(v6.slice(7));
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80');
}

// 서버가 내부망 주소를 대신 열지 않도록 막습니다.
async function assertPublicUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new UnsafeUrlError(); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new UnsafeUrlError();
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (!addrs.length || addrs.some(isPrivateIp)) throw new UnsafeUrlError();
  return url;
}

async function fetchHtml(raw, userAgent) {
  let current = raw;
  for (let hop = 0; hop < 5; hop++) {
    const url = await assertPublicUrl(current);
    const res = await axios.get(url.href, {
      headers: { 'User-Agent': userAgent, 'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.6', Accept: 'text/html,*/*;q=0.8' },
      timeout: 10000,
      maxRedirects: 0,
      maxContentLength: 5 * 1024 * 1024,
      responseType: 'text',
      validateStatus: (s) => s < 400 || s === 404,
    });
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      current = new URL(res.headers.location, url).href;
      continue;
    }
    return { html: String(res.data || ''), finalUrl: url.href };
  }
  throw new Error('리다이렉트가 너무 많아요.');
}

function pickText($) {
  const meta = (sel) => ($(sel).attr('content') || '').trim();
  let ld = '';
  $('script[type="application/ld+json"]').each((_, el) => {
    if (ld) return;
    try {
      const data = JSON.parse($(el).html());
      const items = Array.isArray(data) ? data : [data];
      for (const d of items) {
        const t = d?.caption || d?.articleBody || d?.description;
        if (t && typeof t === 'string') { ld = t; break; }
      }
    } catch { /* 무시 */ }
  });
  const title = meta('meta[property="og:title"]') || $('title').text().trim();
  const desc = ld || meta('meta[property="og:description"]') || meta('meta[name="description"]');
  let body = '';
  if (!desc) body = $('article').text().replace(/\s+/g, ' ').trim().slice(0, 3000);
  return { title, text: desc || body };
}

// 인스타 og:description 은 '좋아요 12개, 댓글 3개 - 계정명님: "캡션"' 형태라 앞부분을 걷어냅니다.
function cleanInstagram(text) {
  const m = text.match(/:\s*[“"]([\s\S]*)[”"]\s*\.?\s*$/);
  return (m ? m[1] : text).trim();
}

async function extractFromUrl(raw) {
  const isInstagram = /(^|\.)instagram\.com$/i.test((await assertPublicUrl(raw)).hostname);
  const agents = isInstagram ? [CRAWLER_UA, MOBILE_UA] : [MOBILE_UA];
  let last = { title: '', text: '' };
  let finalUrl = raw;
  for (const ua of agents) {
    try {
      const page = await fetchHtml(raw, ua);
      finalUrl = page.finalUrl;
      last = pickText(cheerio.load(page.html));
      if (last.text && last.text.length > 10) break;
    } catch (err) {
      if (err.code === 'bad_url') throw err;
      last.error = err.message;
    }
  }
  const text = isInstagram ? cleanInstagram(last.text || '') : (last.text || '');
  return { title: last.title || '', text, url: finalUrl, source: isInstagram ? 'instagram' : 'web' };
}

module.exports = { extractFromUrl, assertPublicUrl, isPrivateIp, cleanInstagram, UnsafeUrlError };
