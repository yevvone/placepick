/* PlacePick 화면 스크립트 (프레임워크 없이 순수 JS) */
(() => {
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = {
    places: [],
    filter: 'all',
    mapFilter: 'all',
    screen: null,
    user: null,
    recById: new Map(),
    sheetId: null,
    sort: 'new',
    myLoc: null,
    activeId: null,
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

  // ───────────── 지도 (public/js/map.js) ─────────────
  function syncMarkers({ fit = false } = {}) {
    const shown = state.mapFilter === 'todo' ? state.places.filter((p) => !p.visited || p.id === state.activeId) : state.places;
    window.PPMap.sync(shown, state.activeId, (id) => { focusPlace(id); openSheet(id, state.recById.get(id)); }, { fit });
  }

  function focusPlace(id, { scrollList = false } = {}) {
    state.activeId = id;
    renderList();
    syncMarkers();
    if (scrollList) document.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    const p = state.places.find((x) => x.id === id);
    if (p) window.PPMap.focus(p);
  }

  function showMe() {
    if (state.myLoc) window.PPMap.showMe(state.myLoc);
  }

  function onMapProvider(name, reason) {
    const note = $('#mapNote');
    if (name === 'none') { $('#mapFallback').hidden = false; note.hidden = true; return; }
    $('#mapFallback').hidden = true;
    if (name === 'osm') {
      note.hidden = false;
      note.textContent = reason === 'naver_auth'
        ? '네이버 지도 인증에 실패해서 기본 지도로 보여드려요 (네이버 클라우드에서 서비스 URL에 http://localhost:3000 을 추가해 주세요)'
        : '네이버 지도 대신 기본 지도로 보여드려요';
    } else note.hidden = true;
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
    $('#placeCount').textContent = '';
    setCount('all', state.places.length);
    setCount('todo', todo);
    setCount('done', state.places.length - todo);
    setCount('todo-tab', todo);
    $('#statAll').textContent = state.places.length;
    $('#statTodo').textContent = todo;
    $('#statDone').textContent = state.places.length - todo;
    $('#emptyList').hidden = state.places.length > 0;
    $('#placeList').innerHTML = list.map((p) => {
      const dist = state.myLoc && Number.isFinite(p.lat) ? ` · ${fmtKm(distanceKm(state.myLoc, p))}` : '';
      const sub = [p.category, p.region].filter(Boolean).join(' · ') + dist;
      return `<li class="place${p.visited ? ' visited' : ''}${p.id === state.activeId ? ' active' : ''}" data-id="${p.id}">
        <input type="checkbox" class="visit" ${p.visited ? 'checked' : ''} aria-label="${esc(p.name)} 가 봤어요" title="가 봤어요">
        <div class="body"><div class="name">${esc(p.name)}${isNew(p) ? '<span class="badge new">NEW</span>' : ''}</div><div class="sub">${esc(sub || p.address || '')}</div></div>
        <div class="tools">
          ${p.sourceUrl ? `<a class="icon-btn" href="${esc(p.sourceUrl)}" target="_blank" rel="noopener" title="원본 게시물">원본</a>` : ''}
          ${p.link ? `<a class="icon-btn" href="${esc(p.link)}" target="_blank" rel="noopener" title="가게 정보">정보</a>` : ''}
          <button type="button" class="icon-btn del" title="삭제" aria-label="${esc(p.name)} 삭제">삭제</button>
        </div>
      </li>`;
    }).join('');
    if (state.places.length && !list.length) $('#placeList').innerHTML = '<li class="empty">이 조건에 맞는 곳이 없어요.</li>';
  }

  const isNew = (p) => !p.visited && Date.now() - Date.parse(p.createdAt || 0) < 24 * 3600 * 1000;

  function setCount(key, n) {
    const el = document.querySelector(`[data-count="${key}"]`);
    if (!el) return;
    const text = n ? String(n) : '';
    if (el.textContent !== text) {
      el.textContent = text;
      el.classList.remove('bump');
      void el.offsetWidth; // 애니메이션 다시 시작
      el.classList.add('bump');
    }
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
    refreshRecommendationsSoon();
  }

  // 저장·삭제·방문 체크가 바뀌면 추천도 다시 계산해요.
  let recTimer;
  function refreshRecommendationsSoon() {
    clearTimeout(recTimer);
    recTimer = setTimeout(() => loadRecommendations({ askLocation: false }), 300);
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
      renderList(); syncMarkers(); refreshRecommendationsSoon();
      return;
    }
    if (e.target.closest('.body')) { focusPlace(id); openSheet(id); }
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
        statusEl.innerHTML = `<div class="result ok"><div class="title">'${esc(place.name)}' 저장했어요</div><div class="actions"><a class="btn btn-sm btn-primary" href="#/map?place=${place.id}">지도에서 보기</a></div></div>`;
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
        <div class="actions"><a class="btn btn-sm btn-primary" href="#/map?place=${p.id}">지도에서 보기</a><button type="button" class="btn btn-sm" data-open="${p.id}">상세·메모</button></div>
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
    if (file) { e.preventDefault(); go('add'); captureImage(file); return; }
    const text = e.clipboardData?.getData('text') || '';
    if (isUrl(text) && (!inField || target.id === 'linkInput')) {
      e.preventDefault();
      go('add');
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

  // ───────────── 장소 상세 (바텀시트 / 모달) ─────────────
  const sheet = $('#sheet');
  const backdrop = $('#sheetBackdrop');
  let lastFocus = null;
  let sheetHideTimer;

  function sheetBadges(p, rec) {
    const b = [];
    if (isNew(p)) b.push('<span class="badge new">NEW</span>');
    b.push(p.visited ? '<span class="badge done">✓ 가 본 곳</span>' : '<span class="badge todo">♥ 안 가본 곳</span>');
    const days = Math.floor((Date.now() - Date.parse(p.createdAt || Date.now())) / 86400000);
    if (!p.visited && days >= 7) b.push(`<span class="badge">저장 ${days}일째</span>`);
    if (state.myLoc && Number.isFinite(p.lat)) b.push(`<span class="badge near">📍 ${fmtKm(distanceKm(state.myLoc, p))}</span>`);
    (rec?.reasons || []).filter((r) => /비|눈|날씨|더운|추운/.test(r)).forEach((r) => b.push(`<span class="badge weather">☂ ${esc(r)}</span>`));
    return b.map((h, i) => h.replace('class="badge', `style="animation-delay:${i * 60}ms" class="badge`)).join('');
  }

  function openSheet(id, rec) {
    const p = state.places.find((x) => x.id === id);
    if (!p) return;
    state.sheetId = id;
    $('#sheetBadges').innerHTML = sheetBadges(p, rec);
    $('#sheetTitle').textContent = p.name;
    $('#sheetSub').textContent = [p.category, p.region].filter(Boolean).join(' · ');
    $('#sheetAddr').textContent = p.address || '';
    $('#sheetVisited').checked = !!p.visited;
    $('#sheetMemo').value = p.memo || '';
    const q = encodeURIComponent(`${p.name} ${p.address || ''}`.trim());
    $('#sheetActions').innerHTML = [
      state.screen !== 'map' ? `<a class="btn" href="#/map?place=${p.id}">지도에서 보기</a>` : '',
      `<a class="btn btn-primary" href="https://map.naver.com/p/search/${q}" target="_blank" rel="noopener">네이버 지도·길찾기</a>`,
      p.sourceUrl ? `<a class="btn" href="${esc(p.sourceUrl)}" target="_blank" rel="noopener">원본 게시물</a>` : '',
      p.phone ? `<a class="btn" href="tel:${esc(p.phone)}">전화하기</a>` : '',
      '<button type="button" class="btn danger" id="sheetDelete">삭제</button>',
    ].join('');
    clearTimeout(sheetHideTimer);
    if (!sheet.hidden && sheet.classList.contains('open')) return;
    if (sheet.hidden) lastFocus = document.activeElement;
    sheet.hidden = false;
    backdrop.hidden = false;
    sheet.style.transform = '';
    requestAnimationFrame(() => { sheet.classList.add('open'); backdrop.classList.add('open'); });
    $('#sheetClose').focus({ preventScroll: true });
  }

  function closeSheet() {
    if (sheet.hidden || !sheet.classList.contains('open')) return;
    saveMemo();
    sheet.classList.remove('open');
    backdrop.classList.remove('open');
    sheet.style.transform = '';
    sheetHideTimer = setTimeout(() => { sheet.hidden = true; backdrop.hidden = true; }, 260);
    state.sheetId = null;
    lastFocus?.focus?.({ preventScroll: true });
  }

  async function saveMemo() {
    const p = state.places.find((x) => x.id === state.sheetId);
    const memo = $('#sheetMemo').value.trim();
    if (!p || (p.memo || '') === memo) return;
    try {
      const { place } = await api(`/api/places/${p.id}`, { method: 'PATCH', body: JSON.stringify({ memo }) });
      upsertLocal(place);
      toast('메모를 저장했어요');
    } catch (err) { toast(err.message); }
  }

  $('#sheetClose').addEventListener('click', closeSheet);
  backdrop.addEventListener('click', closeSheet);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
  $('#sheetMemo').addEventListener('blur', saveMemo);
  $('#sheetVisited').addEventListener('change', async (e) => {
    const id = state.sheetId;
    try {
      const { place } = await api(`/api/places/${id}`, { method: 'PATCH', body: JSON.stringify({ visited: e.target.checked }) });
      upsertLocal(place);
      $('#sheetBadges').innerHTML = sheetBadges(place, state.recById.get(id));
      toast(place.visited ? '가 본 곳으로 표시했어요 🎉' : '안 가본 곳으로 되돌렸어요');
    } catch (err) { toast(err.message); e.target.checked = !e.target.checked; }
  });
  $('#sheetActions').addEventListener('click', async (e) => {
    if (e.target.id !== 'sheetDelete') return;
    const id = state.sheetId;
    const p = state.places.find((x) => x.id === id);
    if (!confirm(`'${p?.name}'을(를) 삭제할까요?`)) return;
    await api(`/api/places/${id}`, { method: 'DELETE' });
    state.places = state.places.filter((x) => x.id !== id);
    renderList(); syncMarkers(); refreshRecommendationsSoon();
    closeSheet();
  });

  // 모바일: 손잡이 쪽을 아래로 끌어내리면 닫혀요.
  let dragY = null;
  sheet.addEventListener('touchstart', (e) => { if (sheet.scrollTop <= 0) dragY = e.touches[0].clientY; }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (dragY === null) return;
    const dy = e.touches[0].clientY - dragY;
    if (dy > 0) { sheet.style.transition = 'none'; sheet.style.transform = `translateY(${dy}px)`; }
  }, { passive: true });
  sheet.addEventListener('touchend', (e) => {
    if (dragY === null) return;
    const dy = e.changedTouches[0].clientY - dragY;
    dragY = null;
    sheet.style.transition = '';
    if (dy > 90) closeSheet(); else sheet.style.transform = '';
  });

  // ───────────── 날씨 / 추천 ─────────────
  function renderWeather(w) {
    $('#heroWeather').innerHTML = w ? `${w.icon ? `<img src="${esc(w.icon)}" alt="">` : ''}<span>${esc(w.location || '')} ${w.tempC}° · ${esc(w.text)}</span>` : '';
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
      state.recById = new Map(data.items.map((it) => [it.place.id, it]));
      $('#recList').innerHTML = data.items.length ? data.items.map((it, i) => `<li class="rec" data-id="${it.place.id}">
          <span class="rank">${i + 1}</span>
          <div><div class="name">${esc(it.place.name)}</div><div class="sub">${esc([it.place.category, it.place.region].filter(Boolean).join(' · '))}</div>
          <div>${it.reasons.map((r) => `<span class="tag">${esc(r)}</span>`).join('')}</div></div>
        </li>`).join('') : `<li class="empty">${state.places.length ? '저장한 곳에 위치 정보가 없어서 추천할 수 없어요. 이름으로 다시 검색해 저장해 주세요.' : '추천할 곳이 아직 없어요. 먼저 장소를 저장해 주세요.'}</li>`;
      if (state.sort === 'near') renderList();
    } catch (err) {
      $('#recMeta').textContent = err.message;
    } finally { btn.disabled = false; }
  }
  $('#recBtn').addEventListener('click', () => loadRecommendations());
  $('#recList').addEventListener('click', (e) => {
    const li = e.target.closest('.rec');
    if (!li) return;
    const id = Number(li.dataset.id);
    focusPlace(id, { scrollList: true });
    openSheet(id, state.recById.get(id));
  });

  // ───────────── 화면 전환 (#/home, #/map, #/add, #/list) ─────────────
  const SCREENS = ['home', 'map', 'add', 'list'];
  const TITLES = { home: 'PlacePick', map: '지도', add: '장소 저장하기', list: '내 장소' };

  function parseHash() {
    const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
    return { name: SCREENS.includes(path) ? path : 'home', params: new URLSearchParams(query) };
  }

  function go(name, params) {
    const hash = `#/${name}${params ? `?${params}` : ''}`;
    if (location.hash !== hash) location.hash = hash; else route();
  }

  function route() {
    const { name, params } = parseHash();
    const prev = state.screen;
    const from = prev ? document.querySelector(`[data-screen="${prev}"]`) : null;
    const to = document.querySelector(`[data-screen="${name}"]`);
    if (prev !== name) {
      const dir = !prev ? 'up' : name === 'add' ? 'up' : SCREENS.indexOf(name) > SCREENS.indexOf(prev) ? 'right' : 'left';
      if (from) {
        from.classList.remove('active', 'enter-right', 'enter-left', 'enter-up', 'animating');
        from.classList.add('leave');
        setTimeout(() => from.classList.remove('leave'), 220);
      }
      to.classList.remove('leave', 'enter-right', 'enter-left', 'enter-up', 'animating');
      void to.offsetWidth;
      to.classList.add('active', `enter-${dir}`, 'animating');
      setTimeout(() => to.classList.remove(`enter-${dir}`, 'animating'), 450);
      state.screen = name;
      document.querySelectorAll('.tabbar a').forEach((a) => {
        const on = a.dataset.tab === name;
        a.classList.toggle('active', on);
        if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      });
      $('#screenTitle').textContent = TITLES[name];
      $('#backBtn').hidden = name === 'home';
      closeSheet();
    }
    if (name === 'map') {
      setTimeout(() => window.PPMap.resize(), 50);
      const id = Number(params.get('place'));
      if (id) setTimeout(() => { focusPlace(id); openSheet(id, state.recById.get(id)); }, 120);
    }
    if (name === 'list' && params.get('filter')) {
      const b = document.querySelector(`[data-filter="${params.get('filter')}"]`);
      if (b) b.click();
    }
    if (name === 'add') setTimeout(() => { if (matchMedia('(hover: hover)').matches) $('#linkInput').focus({ preventScroll: true }); }, 300);
  }

  window.addEventListener('hashchange', route);
  $('#backBtn').addEventListener('click', () => (history.length > 1 ? history.back() : go('home')));

  document.querySelectorAll('[data-mapfilter]').forEach((b) => b.addEventListener('click', () => {
    state.mapFilter = b.dataset.mapfilter;
    document.querySelectorAll('[data-mapfilter]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    syncMarkers({ fit: true });
  }));
  $('#locBtn').addEventListener('click', async () => {
    try { const loc = await locate(); window.PPMap.center(loc); } catch (err) { toast(err.message); }
  });
  $('#captureStatus').addEventListener('click', (e) => {
    const id = Number(e.target.dataset?.open);
    if (id) openSheet(id);
  });

  // ───────────── 시작 ─────────────
  $('#logoutBtn').addEventListener('click', async () => {
    await fetch('/auth/logout', { method: 'POST' });
    location.replace('/login');
  });

  async function start() {
    route();
    const me = await fetch('/auth/me');
    if (!me.ok) { location.replace('/login'); return; }
    const { user } = await me.json();
    state.user = user;
    $('#userName').textContent = `${user.nickname}님`;
    const h = new Date().getHours();
    const greet = h < 11 ? '좋은 아침이에요' : h < 17 ? '좋은 오후예요' : '좋은 저녁이에요';
    $('#heroHi').textContent = `${user.nickname}님, ${greet}! 오늘은 어디 가 볼까요?`;

    const cfg = await api('/api/config');
    if (cfg.missing?.length) {
      $('#keyNotice').hidden = false;
      $('#keyNotice').innerHTML = `<b>아직 설정 안 된 키가 있어요.</b> .env 에 넣어 주세요.<br>${cfg.missing.map(esc).join('<br>')}`;
    }
    await Promise.all([
      window.PPMap.init($('#map'), cfg.naverMapClientId, onMapProvider),
      loadPlaces({ fit: true }),
    ]);
    // 위치 권한을 이미 줬다면 바로 추천, 아니면 버튼을 누를 때 물어봐요.
    const perm = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => null);
    loadRecommendations({ askLocation: perm?.state === 'granted' });
  }

  start().catch((err) => toast(err.message));
})();
