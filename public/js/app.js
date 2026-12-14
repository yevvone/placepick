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
    preview: null, // 지도에서 미리 보는 검색 결과 { cand, source }
    visits: [], // 열려 있는 상세 시트의 방문 기록
    editVisitId: null,
    rating: null,
    pendingPhotos: [],
  };

  // 사용자 기기 기준 오늘 날짜 (YYYY-MM-DD)
  const localDate = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const stars = (n) => (n ? '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n)) : '');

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
      const visitInfo = p.visitCount ? ` · 방문 ${p.visitCount}회${p.avgRating ? ` ★${p.avgRating}` : ''}` : '';
      const sub = [p.category, p.region].filter(Boolean).join(' · ') + dist + visitInfo;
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
        const { place } = await api(`/api/places/${id}`, { method: 'PATCH', body: JSON.stringify({ visited: e.target.checked, visitedOn: localDate() }) });
        upsertLocal(place);
        toast(place.visited ? '가 본 곳으로 표시했어요. 눌러서 후기·사진을 남겨 보세요' : '안 가본 곳으로 되돌렸어요');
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

  // 이미 저장한 곳과 같은지 (서버와 같은 기준을 가볍게 따라 해서 미리 알려 줘요. 최종 판단은 서버가 해요)
  const normName = (s = '') => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/(본점|[가-힣]{1,6}점)$/u, '');
  function savedMatch(c) {
    return state.places.find((p) => (c.link && p.link === c.link) ||
      (normName(p.name) === normName(c.name) && Number.isFinite(c.lat) && distanceKm(p, c) < 0.08));
  }

  function candidateList(cands, { hereDist = false } = {}) {
    return `<ul class="cand-list">${cands.map((c, i) => {
      const dup = savedMatch(c);
      const dist = hereDist && state.myLoc && Number.isFinite(c.lat) ? ` · ${fmtKm(distanceKm(state.myLoc, c))}` : '';
      return `<li class="cand">
      <div class="meta"><div class="name">${esc(c.name)}${dup ? ' <span class="badge done">저장됨</span>' : ''}</div><div class="addr">${esc([c.category?.split('>').pop(), c.address].filter(Boolean).join(' · '))}${dist}</div></div>
      <div class="cand-actions">
        ${Number.isFinite(c.lat) ? `<button type="button" class="btn btn-sm peek" data-i="${i}">지도</button>` : ''}
        <button type="button" class="btn btn-sm pick" data-i="${i}"${dup ? ' disabled' : ''}>${dup ? '저장됨' : '저장'}</button>
      </div></li>`;
    }).join('')}</ul>`;
  }

  async function savePlace(c, source = {}) {
    const { place, duplicate } = await api('/api/places', { method: 'POST', body: JSON.stringify({ ...c, ...source }) });
    upsertLocal(place);
    return { place, duplicate };
  }

  function savedHtml(place, duplicate) {
    return `<div class="result ok"><div class="title">${duplicate ? `'${esc(place.name)}'은(는) 이미 저장돼 있어서 하나로 합쳤어요` : `'${esc(place.name)}' 저장했어요`}</div><div class="actions"><a class="btn btn-sm btn-primary" href="#/map?place=${place.id}">지도에서 보기</a><button type="button" class="btn btn-sm" data-open="${place.id}">상세·메모</button></div></div>`;
  }

  function bindPicks(root, cands, source = {}, replaceId) {
    root.querySelectorAll('.pick').forEach((b) => b.addEventListener('click', async () => {
      const c = cands[Number(b.dataset.i)];
      b.disabled = true;
      try {
        if (replaceId) await api(`/api/places/${replaceId}`, { method: 'DELETE' });
        if (replaceId) state.places = state.places.filter((p) => p.id !== replaceId);
        const { place, duplicate } = await savePlace(c, source);
        focusPlace(place.id, { scrollList: true });
        if (root === statusEl) statusEl.innerHTML = savedHtml(place, duplicate);
        else { b.textContent = '저장됨'; toast(duplicate ? '이미 저장한 곳이에요' : `'${place.name}' 저장했어요`); }
      } catch (err) { toast(err.message); b.disabled = false; }
    }));
    root.querySelectorAll('.peek').forEach((b) => b.addEventListener('click', () => previewOnMap(cands[Number(b.dataset.i)], source)));
  }

  // 검색 결과를 저장하기 전에 지도에서 위치를 확인해요.
  function previewOnMap(cand, source) {
    state.preview = { cand, source };
    $('#previewName').textContent = cand.name;
    $('#previewAddr').textContent = [cand.category?.split('>').pop(), cand.address].filter(Boolean).join(' · ');
    const dup = savedMatch(cand);
    $('#previewSave').disabled = !!dup;
    $('#previewSave').textContent = dup ? '이미 저장됨' : '이곳 저장';
    $('#mapPreview').hidden = false;
    go('map');
    setTimeout(() => window.PPMap.preview(cand), 80);
  }
  function clearPreview() {
    state.preview = null;
    $('#mapPreview').hidden = true;
    window.PPMap.clearPreview();
  }
  $('#previewCancel').addEventListener('click', () => { clearPreview(); history.back(); });
  $('#previewSave').addEventListener('click', async () => {
    if (!state.preview) return;
    const btn = $('#previewSave');
    btn.disabled = true;
    try {
      const { place, duplicate } = await savePlace(state.preview.cand, state.preview.source);
      clearPreview();
      focusPlace(place.id);
      openSheet(place.id);
      toast(duplicate ? '이미 저장한 곳이라 하나로 합쳤어요' : `'${place.name}' 저장했어요`);
    } catch (err) { toast(err.message); btn.disabled = false; }
  });

  function renderCapture(data) {
    const src = { sourceUrl: data.extracted?.url || null, sourceType: data.extracted?.sourceType, sourceText: data.extracted?.text };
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
        ${alts.length ? `<details class="more"><summary>여기가 아니에요</summary>${candidateList(alts)}</details>` : ''}
      </div>`;
      if (alts.length) bindPicks(statusEl, alts, src, p.id);
      return;
    }
    if (data.status === 'choose') {
      statusEl.innerHTML = `<div class="result warn"><div class="title">어느 곳인지 골라 주세요</div><div class="small muted">'지도'를 누르면 위치를 먼저 확인할 수 있어요</div>${candidateList(data.candidates)}</div>`;
      bindPicks(statusEl, data.candidates, src);
      return;
    }
    const hint = data.hints?.names?.length ? `<div class="small muted">찾아본 이름: ${data.hints.names.map(esc).join(', ')}</div>` : '';
    statusEl.innerHTML = `<div class="result warn"><div class="title">${esc(data.message || '장소를 찾지 못했어요.')}</div>${hint}</div>`;
    if (data.hints?.names?.[0] && !$('#searchInput').value) $('#searchInput').value = data.hints.names[0];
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
      statusEl.innerHTML = `<div class="result"><div class="title">검색 결과</div><div class="small muted">'지도'를 누르면 저장하기 전에 위치를 확인할 수 있어요</div>${candidateList(candidates, { hereDist: true })}</div>`;
      bindPicks(statusEl, candidates, { sourceType: 'search' });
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
    if (p.visitCount) b.push(`<span class="badge">방문 ${p.visitCount}회${p.avgRating ? ` · ★${p.avgRating}` : ''}</span>`);
    if (state.myLoc && Number.isFinite(p.lat)) b.push(`<span class="badge near">📍 ${fmtKm(distanceKm(state.myLoc, p))}</span>`);
    if (rec?.settingLabel) b.push(`<span class="badge">${esc(rec.settingLabel)}</span>`);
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
    $('#sheetSource').hidden = !p.sourceText;
    $('#sheetSourceText').textContent = p.sourceText || '';
    closeVisitForm();
    loadVisits(id);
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
      const { place } = await api(`/api/places/${id}`, { method: 'PATCH', body: JSON.stringify({ visited: e.target.checked, visitedOn: localDate() }) });
      upsertLocal(place);
      $('#sheetBadges').innerHTML = sheetBadges(place, state.recById.get(id));
      await loadVisits(id);
      if (place.visited) {
        // 방금 생긴 기록에 바로 별점·후기·사진을 채울 수 있게 폼을 열어 둬요.
        const fresh = state.visits.find((v) => !v.rating && !v.review && !v.photos.length);
        openVisitForm(fresh || null);
        toast('가 본 곳으로 표시했어요 🎉 별점과 사진도 남겨 보세요');
      } else toast('안 가본 곳으로 되돌렸어요');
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


  // ───────────── 방문 기록 (상세 시트 안) ─────────────
  async function loadVisits(placeId) {
    $('#visitList').innerHTML = '<li class="muted small"><span class="spinner"></span>불러오는 중…</li>';
    try {
      const { visits } = await api(`/api/places/${placeId}/visits`);
      if (state.sheetId !== placeId) return;
      state.visits = visits;
      renderVisits();
    } catch (err) { $('#visitList').innerHTML = `<li class="muted small">${esc(err.message)}</li>`; }
  }

  function renderVisits() {
    const list = state.visits;
    $('#visitCount').textContent = list.length ? String(list.length) : '';
    $('#visitList').innerHTML = list.length ? list.map((v) => `<li class="visit-item" data-vid="${v.id}">
        <div class="visit-head">
          <b>${esc(v.visitedOn.replace(/-/g, '.'))}</b>
          ${v.rating ? `<span class="stars-read" aria-label="${v.rating}점">${stars(v.rating)}</span>` : '<span class="small muted">별점 없음</span>'}
          <span class="visit-tools">
            <button type="button" class="icon-btn" data-act="edit">수정</button>
            <button type="button" class="icon-btn" data-act="del">삭제</button>
          </span>
        </div>
        ${v.review ? `<p class="visit-review">${esc(v.review)}</p>` : ''}
        ${v.photos.length ? `<div class="thumbs">${v.photos.map((ph) => `<a href="${ph.url}" target="_blank" rel="noopener"><img src="${ph.url}" alt="방문 사진" loading="lazy"></a>`).join('')}</div>` : ''}
      </li>`).join('') : '<li class="empty small">아직 방문 기록이 없어요. 다녀오면 날짜·별점·사진을 남겨 보세요.</li>';
  }

  function setRating(n) {
    state.rating = n;
    $('#visitStars').querySelectorAll('[data-star]').forEach((b) => b.classList.toggle('on', Number(b.dataset.star) <= (n || 0)));
    const words = { 1: '별로였어요', 2: '아쉬웠어요', 3: '보통이에요', 4: '좋았어요', 5: '최고였어요' };
    $('#starText').textContent = n ? `${n}점 · ${words[n]}` : '별을 눌러 주세요 (선택)';
  }

  function openVisitForm(visit) {
    state.editVisitId = visit?.id || null;
    state.pendingPhotos = [];
    $('#visitDate').value = visit?.visitedOn || localDate();
    $('#visitDate').max = localDate();
    $('#visitReview').value = visit?.review || '';
    setRating(visit?.rating || null);
    renderPendingPhotos();
    $('#visitSave').textContent = state.editVisitId ? '수정 저장' : '기록 저장';
    $('#visitForm').hidden = false;
    $('#addVisitBtn').hidden = true;
    $('#visitForm').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function closeVisitForm() {
    $('#visitForm').hidden = true;
    $('#addVisitBtn').hidden = false;
    state.editVisitId = null;
    state.pendingPhotos.forEach((f) => URL.revokeObjectURL(f.preview));
    state.pendingPhotos = [];
  }
  function renderPendingPhotos() {
    $('#photoPreview').innerHTML = state.pendingPhotos.map((f, i) => `<span class="thumb-new"><img src="${f.preview}" alt=""><button type="button" data-rm="${i}" aria-label="빼기">✕</button></span>`).join('');
    $('#photoCount').textContent = state.pendingPhotos.length ? `${state.pendingPhotos.length}장 선택 (최대 5장)` : '최대 5장';
  }

  $('#addVisitBtn').addEventListener('click', () => openVisitForm(null));
  $('#visitCancel').addEventListener('click', closeVisitForm);
  $('#visitStars').addEventListener('click', (e) => {
    const n = Number(e.target.dataset?.star);
    if (n) setRating(state.rating === n ? null : n);
  });
  $('#visitPhotos').addEventListener('change', (e) => {
    const files = [...e.target.files].filter((f) => f.type.startsWith('image/'));
    for (const f of files) {
      if (state.pendingPhotos.length >= 5) { toast('사진은 한 번에 5장까지 올릴 수 있어요'); break; }
      if (f.size > 10 * 1024 * 1024) { toast(`${f.name}: 10MB가 넘어요`); continue; }
      state.pendingPhotos.push({ file: f, preview: URL.createObjectURL(f) });
    }
    e.target.value = '';
    renderPendingPhotos();
  });
  $('#photoPreview').addEventListener('click', (e) => {
    const i = e.target.dataset?.rm;
    if (i === undefined) return;
    const [f] = state.pendingPhotos.splice(Number(i), 1);
    URL.revokeObjectURL(f.preview);
    renderPendingPhotos();
  });

  $('#visitForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const placeId = state.sheetId;
    const btn = $('#visitSave');
    btn.disabled = true;
    try {
      const fields = { visitedOn: $('#visitDate').value, rating: state.rating ?? '', review: $('#visitReview').value.trim() };
      let res;
      if (state.editVisitId) {
        res = await api(`/api/visits/${state.editVisitId}`, { method: 'PATCH', body: JSON.stringify({ ...fields, rating: state.rating ?? null }) });
        if (state.pendingPhotos.length) {
          const fd = new FormData();
          state.pendingPhotos.forEach((f) => fd.append('photos', f.file));
          const up = await api(`/api/visits/${state.editVisitId}/photos`, { method: 'POST', body: fd });
          if (up.skippedPhotos) toast(`사진 ${up.skippedPhotos}장은 올리지 못했어요`);
        }
      } else {
        const fd = new FormData();
        Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
        state.pendingPhotos.forEach((f) => fd.append('photos', f.file));
        res = await api(`/api/places/${placeId}/visits`, { method: 'POST', body: fd });
        if (res.skippedPhotos) toast(`사진 ${res.skippedPhotos}장은 이미지가 아니어서 뺐어요`);
      }
      if (res.place) upsertLocal(res.place);
      $('#sheetVisited').checked = true;
      closeVisitForm();
      await loadVisits(placeId);
      const p = state.places.find((x) => x.id === placeId);
      if (p) $('#sheetBadges').innerHTML = sheetBadges(p, state.recById.get(placeId));
      toast('방문 기록을 저장했어요. 다음 추천에 반영돼요 ✨');
    } catch (err) { toast(err.message); } finally { btn.disabled = false; }
  });

  $('#visitList').addEventListener('click', async (e) => {
    const act = e.target.dataset?.act;
    const li = e.target.closest('.visit-item');
    if (!act || !li) return;
    const v = state.visits.find((x) => x.id === Number(li.dataset.vid));
    if (!v) return;
    if (act === 'edit') { openVisitForm(v); return; }
    if (act === 'del') {
      if (!confirm(`${v.visitedOn} 방문 기록을 지울까요? 사진도 함께 지워져요.`)) return;
      try {
        const { place } = await api(`/api/visits/${v.id}`, { method: 'DELETE' });
        upsertLocal(place);
        $('#sheetVisited').checked = place.visited;
        $('#sheetBadges').innerHTML = sheetBadges(place, state.recById.get(place.id));
        await loadVisits(place.id);
        toast('방문 기록을 지웠어요');
      } catch (err) { toast(err.message); }
    }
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
      if (data.usedProfile) parts.push('내 방문 기록 반영');
      $('#recMeta').textContent = parts.join(' · ');
      state.recById = new Map([...data.items, ...(data.revisit || [])].map((it) => [it.place.id, it]));
      const emptyMsg = !state.places.length ? '추천할 곳이 아직 없어요. 먼저 장소를 저장해 주세요.'
        : data.excludedVisited && data.excludedVisited === state.places.length ? '저장한 곳을 모두 가 봤어요! 새 장소를 저장하거나 아래 "근처 새로운 곳"을 찾아보세요.'
          : '저장한 곳에 위치 정보가 없어서 추천할 수 없어요. 이름으로 다시 검색해 저장해 주세요.';
      $('#recList').innerHTML = data.items.length ? data.items.map((it, i) => recItem(it, i + 1)).join('') : `<li class="empty">${emptyMsg}</li>`;
      $('#revisitBox').hidden = !data.revisit?.length;
      $('#revisitList').innerHTML = (data.revisit || []).map((it) => recItem(it, '↺')).join('');
      renderTaste(data.profile);
      if (state.sort === 'near') renderList();
    } catch (err) {
      $('#recMeta').textContent = err.message;
    } finally { btn.disabled = false; }
  }
  function recItem(it, rank) {
    const chips = [
      it.distanceText ? `<span class="chip-s dist">📍 ${esc(it.distanceText)}</span>` : '',
      it.settingLabel ? `<span class="chip-s ${it.setting || ''}">${it.setting === 'outdoor' ? '🌳' : it.setting === 'indoor' ? '🏠' : '❔'} ${esc(it.settingLabel)}</span>` : '',
      it.place.category ? `<span class="chip-s">${esc(it.place.category)}</span>` : '',
    ].join('');
    return `<li class="rec" data-id="${it.place.id}" tabindex="0">
      <span class="rank">${rank}</span>
      <div><div class="name">${esc(it.place.name)}</div>
        <div class="rec-chips">${chips}</div>
        <div class="why">${it.reasons.map((r) => `<span class="tag">${esc(r)}</span>`).join('')}</div></div>
    </li>`;
  }

  function renderTaste(summary) {
    if (!summary) return;
    $('#tasteMsg').textContent = summary.message;
    $('#tasteLevel').innerHTML = [1, 2, 3].map((n) => `<i class="${n <= summary.level ? 'on' : ''}"></i>`).join('');
    $('#tasteLevel').title = summary.totalVisits ? `방문 기록 ${summary.totalVisits}개` : '아직 기록 없음';
    $('#tasteChips').innerHTML = [
      ...(summary.likes || []).map((l) => `<span class="tag">♥ ${esc(l)}</span>`),
      ...(summary.areas || []).map((a) => `<span class="tag area">📍 ${esc(a)}</span>`),
    ].join('');
    loadRecentVisits();
  }

  async function loadRecentVisits() {
    try {
      const { visits } = await api('/api/visits');
      $('#recentVisits').innerHTML = visits.slice(0, 3).map((v) => `<li data-id="${v.placeId}">
        ${v.photos[0] ? `<img src="${v.photos[0].url}" alt="" loading="lazy">` : '<span class="ph">📍</span>'}
        <div><b>${esc(v.place.name)}</b><div class="small muted">${esc(v.visitedOn.replace(/-/g, '.'))}${v.rating ? ` · ${stars(v.rating)}` : ''}</div>
        ${v.review ? `<div class="small review">${esc(v.review)}</div>` : ''}</div></li>`).join('');
    } catch { /* 요약만 못 보여 줄 뿐이라 조용히 넘어가요 */ }
  }
  $('#recentVisits').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]');
    if (li) openSheet(Number(li.dataset.id));
  });

  $('#recBtn').addEventListener('click', () => loadRecommendations());
  ['#recList', '#revisitList'].forEach((sel) => {
    const open = (e) => {
      const li = e.target.closest('.rec');
      if (!li) return;
      const id = Number(li.dataset.id);
      focusPlace(id, { scrollList: true });
      openSheet(id, state.recById.get(id));
    };
    $(sel).addEventListener('click', open);
    $(sel).addEventListener('keydown', (e) => { if (e.key === 'Enter') open(e); });
  });

  // 근처 새로운 곳 (저장 안 한 곳)
  $('#discoverBtn').addEventListener('click', async () => {
    const btn = $('#discoverBtn');
    btn.disabled = true;
    $('#discoverMeta').innerHTML = '<span class="spinner"></span>근처를 찾는 중이에요…';
    $('#discoverList').innerHTML = '';
    try {
      if (!state.myLoc) await locate();
      const q = new URLSearchParams({ lat: state.myLoc.lat, lng: state.myLoc.lng, hour: String(new Date().getHours()) });
      const data = await api(`/api/discover?${q}`);
      if (data.status === 'no_area') { $('#discoverMeta').textContent = data.message; return; }
      $('#discoverMeta').textContent = data.items.length
        ? `${data.area} 주변, ${data.keywords.join(' · ')} 기준으로 3km 안의 곳이에요.`
        : `${data.area}에서 3km 안에 새로 찾은 곳이 없어요.`;
      const cands = data.items.map((it) => it.candidate);
      $('#discoverList').outerHTML = candidateList(cands, { hereDist: true }).replace('<ul class="cand-list">', '<ul class="cand-list" id="discoverList">');
      const list = $('#discoverList');
      list.querySelectorAll('.cand').forEach((li, i) => {
        const it = data.items[i];
        li.querySelector('.meta').insertAdjacentHTML('beforeend', `<div>${[it.settingLabel, ...it.reasons.slice(1)].map((r) => `<span class="tag">${esc(r)}</span>`).join('')}</div>`);
      });
      bindPicks(list, cands, { sourceType: 'search' });
    } catch (err) {
      $('#discoverMeta').textContent = err.message;
    } finally { btn.disabled = false; }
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
    if (name !== 'map' && state.preview) clearPreview();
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
