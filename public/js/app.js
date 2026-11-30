/* PlacePick 화면 스크립트 (프레임워크 없이 순수 JS) */
(() => {
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = {
    places: [],
    filter: 'all',
    sort: 'new',
    myLoc: null,
    activeId: null,
    map: null,
    markers: new Map(),
    meMarker: null,
    infoWindow: null,
  };

  // ───────────── 공통 ─────────────
  async function api(path, options = {}) {
    const res = await fetch(path, {
      ...options,
      headers: options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json', ...options.headers } : options.headers,
    });
    if (res.status === 401) { location.replace('/login?next=/'); throw new Error('로그인이 필요해요.'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.error || '문제가 생겼어요. 잠시 후 다시 해 주세요.');
    return data;
  }

  let toastTimer;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  const isUrl = (s) => /^https?:\/\/\S+$/i.test((s || '').trim());

  // ───────────── 지도 ─────────────
  function loadNaverMaps(clientId) {
    return new Promise((resolve, reject) => {
      if (!clientId) return reject(new Error('no key'));
      if (window.naver?.maps) return resolve();
      window.navermap_authFailure = () => reject(new Error('auth'));
      const s = document.createElement('script');
      s.src = `https://oapi.map.naver.com/openapi/v3/maps.js?ncpKeyId=${encodeURIComponent(clientId)}`;
      s.onload = () => (window.naver?.maps ? resolve() : reject(new Error('load')));
      s.onerror = () => reject(new Error('load'));
      document.head.appendChild(s);
    });
  }

  function initMap() {
    const { maps } = window.naver;
    state.map = new maps.Map('map', {
      center: new maps.LatLng(37.5665, 126.978),
      zoom: 12,
      zoomControl: true,
      zoomControlOptions: { position: maps.Position.TOP_RIGHT },
    });
    state.infoWindow = new maps.InfoWindow({ borderWidth: 0, backgroundColor: 'transparent', disableAnchor: false, anchorColor: '#fff' });
  }

  const pinHtml = (p) => `<div class="pin${p.visited ? ' visited' : ''}${p.id === state.activeId ? ' active' : ''}" title="${esc(p.name)}"></div>`;

  function syncMarkers({ fit = false } = {}) {
    if (!state.map) return;
    const { maps } = window.naver;
    const alive = new Set();
    for (const p of state.places) {
      if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) continue;
      alive.add(p.id);
      let m = state.markers.get(p.id);
      const icon = { content: pinHtml(p), anchor: new maps.Point(12, 30) };
      if (!m) {
        m = new maps.Marker({ position: new maps.LatLng(p.lat, p.lng), map: state.map, icon, title: p.name });
        maps.Event.addListener(m, 'click', () => focusPlace(p.id, { scrollList: true }));
        state.markers.set(p.id, m);
      } else {
        m.setIcon(icon);
      }
    }
    for (const [id, m] of state.markers) {
      if (!alive.has(id)) { m.setMap(null); state.markers.delete(id); }
    }
    if (fit && alive.size) {
      const pts = state.places.filter((p) => alive.has(p.id));
      if (pts.length === 1) { state.map.setCenter(new maps.LatLng(pts[0].lat, pts[0].lng)); state.map.setZoom(15); } else {
        const b = new maps.LatLngBounds(new maps.LatLng(pts[0].lat, pts[0].lng), new maps.LatLng(pts[0].lat, pts[0].lng));
        pts.forEach((p) => b.extend(new maps.LatLng(p.lat, p.lng)));
        state.map.fitBounds(b, { top: 40, right: 40, bottom: 40, left: 40 });
      }
    }
  }

  function focusPlace(id, { scrollList = false } = {}) {
    state.activeId = id;
    const p = state.places.find((x) => x.id === id);
    renderList();
    syncMarkers();
    if (scrollList) document.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (!p || !state.map) return;
    const { maps } = window.naver;
    const pos = new maps.LatLng(p.lat, p.lng);
    state.map.panTo(pos);
    if (state.map.getZoom() < 15) state.map.setZoom(15);
    state.infoWindow.setContent(`<div class="iw"><b>${esc(p.name)}</b>${esc(p.category || '')}<br><span style="color:#6d6880">${esc(p.address || '')}</span></div>`);
    state.infoWindow.open(state.map, state.markers.get(id));
  }

  function showMe() {
    if (!state.map || !state.myLoc) return;
    const { maps } = window.naver;
    const pos = new maps.LatLng(state.myLoc.lat, state.myLoc.lng);
    if (!state.meMarker) state.meMarker = new maps.Marker({ position: pos, map: state.map, icon: { content: '<div class="me-dot"></div>', anchor: new maps.Point(9, 9) }, zIndex: 1000 });
    else state.meMarker.setPosition(pos);
  }

  // ───────────── 내 장소 목록 ─────────────
  function distanceKm(a, b) {
    const R = 6371; const r = (x) => (x * Math.PI) / 180;
    const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const fmtKm = (km) => (km < 1 ? `${Math.round(km * 100) * 10}m` : `${km.toFixed(1)}km`);

  function visiblePlaces() {
    let list = state.places.filter((p) => (state.filter === 'all' ? true : state.filter === 'todo' ? !p.visited : p.visited));
    const by = {
      new: (a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''),
      old: (a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''),
      name: (a, b) => a.name.localeCompare(b.name, 'ko'),
      near: (a, b) => (state.myLoc ? distanceKm(state.myLoc, a) - distanceKm(state.myLoc, b) : 0),
    };
    list = [...list].sort(by[state.sort] || by.new);
    return list;
  }

  function renderList() {
    const list = visiblePlaces();
    const todo = state.places.filter((p) => !p.visited).length;
    $('#placeCount').textContent = state.places.length ? `${state.places.length}곳 · 안 가본 곳 ${todo}` : '';
    $('#emptyList').hidden = state.places.length > 0;
    $('#placeList').innerHTML = list.map((p) => {
      const dist = state.myLoc && Number.isFinite(p.lat) ? ` · ${fmtKm(distanceKm(state.myLoc, p))}` : '';
      const sub = [p.category, p.region].filter(Boolean).join(' · ') + dist;
      return `<li class="place${p.visited ? ' visited' : ''}${p.id === state.activeId ? ' active' : ''}" data-id="${p.id}">
        <input type="checkbox" class="visit" ${p.visited ? 'checked' : ''} aria-label="${esc(p.name)} 가 봤어요" title="가 봤어요">
        <div class="body"><div class="name">${esc(p.name)}</div><div class="sub">${esc(sub || p.address || '')}</div></div>
        <div class="tools">
          ${p.sourceUrl ? `<a class="icon-btn" href="${esc(p.sourceUrl)}" target="_blank" rel="noopener" title="원본 게시물">원본</a>` : ''}
          ${p.link ? `<a class="icon-btn" href="${esc(p.link)}" target="_blank" rel="noopener" title="가게 정보">정보</a>` : ''}
          <button type="button" class="icon-btn del" title="삭제" aria-label="${esc(p.name)} 삭제">삭제</button>
        </div>
      </li>`;
    }).join('');
    if (state.places.length && !list.length) $('#placeList').innerHTML = '<li class="empty">이 조건에 맞는 곳이 없어요.</li>';
  }

  async function loadPlaces({ fit = false } = {}) {
    const { places } = await api('/api/places');
    state.places = places;
    renderList();
    syncMarkers({ fit });
  }

  function upsertLocal(place) {
    const i = state.places.findIndex((p) => p.id === place.id);
    if (i >= 0) state.places[i] = place; else state.places.unshift(place);
    renderList();
    syncMarkers();
  }

  $('#placeList').addEventListener('click', async (e) => {
    const li = e.target.closest('.place');
    if (!li) return;
    const id = Number(li.dataset.id);
    if (e.target.classList.contains('visit')) {
      try {
        const { place } = await api(`/api/places/${id}`, { method: 'PATCH', body: JSON.stringify({ visited: e.target.checked }) });
        upsertLocal(place);
        toast(place.visited ? '가 본 곳으로 표시했어요' : '안 가본 곳으로 되돌렸어요');
      } catch (err) { toast(err.message); e.target.checked = !e.target.checked; }
      return;
    }
    if (e.target.classList.contains('del')) {
      const p = state.places.find((x) => x.id === id);
      if (!confirm(`'${p?.name}'을(를) 삭제할까요?`)) return;
      await api(`/api/places/${id}`, { method: 'DELETE' });
      state.places = state.places.filter((x) => x.id !== id);
      renderList(); syncMarkers();
      return;
    }
    if (e.target.closest('.body')) focusPlace(id);
  });

  document.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => {
    state.filter = b.dataset.filter;
    document.querySelectorAll('[data-filter]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderList();
  }));
  $('#sortSelect').addEventListener('change', async (e) => {
    state.sort = e.target.value;
    if (state.sort === 'near' && !state.myLoc) await locate().catch(() => toast('위치를 가져오지 못했어요.'));
    renderList();
  });

  // ───────────── 저장하기 (캡처 / 링크 / 이름) ─────────────
  const statusEl = $('#captureStatus');
  const drop = $('#dropZone');

  function setBusy(msg) {
    drop.classList.toggle('busy', !!msg);
    statusEl.innerHTML = msg ? `<div class="result"><span><span class="spinner"></span>${esc(msg)}</span></div>` : '';
  }

  function candidateList(cands, sourceUrl) {
    return `<ul class="cand-list">${cands.map((c, i) => `<li class="cand">
      <div class="meta"><div class="name">${esc(c.name)}</div><div class="addr">${esc([c.category?.split('>').pop(), c.address].filter(Boolean).join(' · '))}</div></div>
      <button type="button" class="btn btn-sm pick" data-i="${i}">이곳 저장</button></li>`).join('')}</ul>`;
  }

  function bindPicks(cands, sourceUrl, replaceId) {
    statusEl.querySelectorAll('.pick').forEach((b) => b.addEventListener('click', async () => {
      const c = cands[Number(b.dataset.i)];
      b.disabled = true;
      try {
        if (replaceId) await api(`/api/places/${replaceId}`, { method: 'DELETE' });
        if (replaceId) state.places = state.places.filter((p) => p.id !== replaceId);
        const { place } = await api('/api/places', { method: 'POST', body: JSON.stringify({ ...c, sourceUrl }) });
        upsertLocal(place);
        focusPlace(place.id, { scrollList: true });
        statusEl.innerHTML = `<div class="result ok"><div class="title">'${esc(place.name)}' 저장했어요</div></div>`;
      } catch (err) { toast(err.message); b.disabled = false; }
    }));
  }

  function renderCapture(data) {
    const src = data.extracted?.url || null;
    if (data.status === 'saved') {
      const p = data.place;
      upsertLocal(p);
      focusPlace(p.id, { scrollList: true });
      const alts = data.alternatives || [];
      statusEl.innerHTML = `<div class="result ok">
        <div class="title">📍 ${esc(p.name)} ${data.created ? '저장했어요' : '이미 저장돼 있어서 정보를 갱신했어요'}</div>
        <div class="small muted">${esc(p.address || '')}</div>
        ${(data.reasons || []).map((r) => `<span class="tag">${esc(r)}</span>`).join('')}
        ${alts.length ? `<details class="more"><summary>여기가 아니에요</summary>${candidateList(alts, src)}</details>` : ''}
      </div>`;
      if (alts.length) bindPicks(alts, src, p.id);
      return;
    }
    if (data.status === 'choose') {
      statusEl.innerHTML = `<div class="result warn"><div class="title">어느 곳인지 골라 주세요</div>${candidateList(data.candidates, src)}</div>`;
      bindPicks(data.candidates, src);
      return;
    }
    const hint = data.hints?.names?.length ? `<div class="small muted">찾아본 이름: ${data.hints.names.map(esc).join(', ')}</div>` : '';
    statusEl.innerHTML = `<div class="result warn"><div class="title">${esc(data.message || '장소를 찾지 못했어요.')}</div>${hint}</div>`;
    $('.more').open = true;
  }

  async function capture(payload, label) {
    setBusy(label);
    try {
      const body = payload instanceof FormData ? payload : JSON.stringify(payload);
      renderCapture(await api('/api/capture', { method: 'POST', body }));
    } catch (err) {
      statusEl.innerHTML = `<div class="result warn"><div class="title">${esc(err.message)}</div></div>`;
    } finally {
      drop.classList.remove('busy');
    }
  }

  function captureImage(file) {
    if (!file || !file.type.startsWith('image/')) return toast('이미지 파일만 올릴 수 있어요.');
    const fd = new FormData();
    fd.append('image', file);
    capture(fd, '캡처에서 글자를 읽는 중이에요… (처음엔 10초쯤 걸려요)');
  }
  const captureUrl = (url) => capture({ url: url.trim() }, '링크에서 장소를 찾는 중이에요…');

  drop.addEventListener('click', () => $('#fileInput').click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#fileInput').click(); } });
  $('#fileInput').addEventListener('change', (e) => { captureImage(e.target.files[0]); e.target.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => {
    const file = [...(e.dataTransfer?.files || [])].find((f) => f.type.startsWith('image/'));
    if (file) return captureImage(file);
    const text = e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain');
    if (isUrl(text)) captureUrl(text);
  });

  // 페이지 어디서든 Ctrl+V: 이미지면 바로 OCR, 링크면 바로 저장
  document.addEventListener('paste', (e) => {
    const target = e.target;
    const inField = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
    const file = [...(e.clipboardData?.items || [])].find((i) => i.kind === 'file' && i.type.startsWith('image/'))?.getAsFile();
    if (file) { e.preventDefault(); captureImage(file); return; }
    const text = e.clipboardData?.getData('text') || '';
    if (isUrl(text) && (!inField || target.id === 'linkInput')) {
      e.preventDefault();
      $('#linkInput').value = text.trim();
      captureUrl(text);
    }
  });

  $('#linkForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#linkInput').value.trim();
    if (!v) return;
    if (isUrl(v)) captureUrl(v); else capture({ text: v }, '글에서 장소를 찾는 중이에요…');
  });

  $('#searchForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = $('#searchInput').value.trim();
    if (!q) return;
    setBusy('검색 중이에요…');
    try {
      const { candidates } = await api(`/api/search?q=${encodeURIComponent(q)}`);
      if (!candidates.length) { statusEl.innerHTML = '<div class="result warn"><div class="title">검색 결과가 없어요.</div></div>'; return; }
      statusEl.innerHTML = `<div class="result"><div class="title">검색 결과</div>${candidateList(candidates)}</div>`;
      bindPicks(candidates, null);
    } catch (err) {
      statusEl.innerHTML = `<div class="result warn"><div class="title">${esc(err.message)}</div></div>`;
    } finally { drop.classList.remove('busy'); }
  });

  // ───────────── 날씨 / 추천 ─────────────
  function renderWeather(w) {
    const chip = $('#weatherChip');
    if (!w) { chip.hidden = true; return; }
    chip.hidden = false;
    chip.innerHTML = `${w.icon ? `<img src="${esc(w.icon)}" alt="">` : ''}<b>${w.tempC}°</b> ${esc(w.text)}${w.location ? ` · ${esc(w.location)}` : ''}`;
  }

  function locate() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('이 브라우저는 위치를 지원하지 않아요.'));
      navigator.geolocation.getCurrentPosition(
        (pos) => { state.myLoc = { lat: pos.coords.latitude, lng: pos.coords.longitude }; showMe(); resolve(state.myLoc); },
        () => reject(new Error('위치 권한이 없어서 거리 없이 추천할게요.')),
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 5 * 60 * 1000 }
      );
    });
  }

  const SLOT = { morning: '아침', lunch: '점심', afternoon: '오후', dinner: '저녁', night: '밤' };

  async function loadRecommendations({ askLocation = true } = {}) {
    const btn = $('#recBtn');
    btn.disabled = true;
    $('#recMeta').innerHTML = '<span class="spinner"></span>고르는 중이에요…';
    let locNote = '';
    if (askLocation && !state.myLoc) await locate().catch((err) => { locNote = err.message; });
    try {
      const q = new URLSearchParams({ hour: String(new Date().getHours()) });
      if (state.myLoc) { q.set('lat', state.myLoc.lat); q.set('lng', state.myLoc.lng); }
      const data = await api(`/api/recommend?${q}`);
      renderWeather(data.weather);
      const parts = [];
      if (data.weather) parts.push(`${data.weather.text} ${data.weather.tempC}°`);
      parts.push(`${SLOT[data.slot]} 시간대`);
      if (data.widened) parts.push('근처 5km 안에는 없어서 가까운 순으로 보여드려요');
      if (locNote) parts.push(locNote);
      $('#recMeta').textContent = parts.join(' · ');
      $('#recList').innerHTML = data.items.length ? data.items.map((it, i) => `<li class="rec" data-id="${it.place.id}">
          <span class="rank">${i + 1}</span>
          <div><div class="name">${esc(it.place.name)}</div><div class="sub">${esc([it.place.category, it.place.region].filter(Boolean).join(' · '))}</div>
          <div>${it.reasons.map((r) => `<span class="tag">${esc(r)}</span>`).join('')}</div></div>
        </li>`).join('') : '<li class="empty">추천할 곳이 아직 없어요. 먼저 장소를 저장해 주세요.</li>';
      if (state.sort === 'near') renderList();
    } catch (err) {
      $('#recMeta').textContent = err.message;
    } finally { btn.disabled = false; }
  }
  $('#recBtn').addEventListener('click', () => loadRecommendations());
  $('#recList').addEventListener('click', (e) => {
    const li = e.target.closest('.rec');
    if (li) focusPlace(Number(li.dataset.id), { scrollList: true });
  });

  // ───────────── 시작 ─────────────
  $('#logoutBtn').addEventListener('click', async () => {
    await fetch('/auth/logout', { method: 'POST' });
    location.replace('/login');
  });

  async function start() {
    const me = await fetch('/auth/me');
    if (!me.ok) { location.replace('/login'); return; }
    const { user } = await me.json();
    $('#userName').textContent = `${user.nickname}님`;

    const cfg = await api('/api/config');
    if (cfg.missing?.length) {
      $('#keyNotice').hidden = false;
      $('#keyNotice').innerHTML = `<b>아직 설정 안 된 키가 있어요.</b> .env 에 넣어 주세요.<br>${cfg.missing.map(esc).join('<br>')}`;
    }
    try {
      await loadNaverMaps(cfg.naverMapClientId);
      initMap();
    } catch {
      $('#mapFallback').hidden = false;
    }
    await loadPlaces({ fit: true });
    // 위치 권한을 이미 줬다면 바로 추천, 아니면 버튼을 누를 때 물어봐요.
    const perm = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => null);
    loadRecommendations({ askLocation: perm?.state === 'granted' });
  }

  start().catch((err) => toast(err.message));
})();
