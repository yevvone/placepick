/* PlacePick 화면 스크립트 (프레임워크 없이 순수 JS)
 * 화면: 탐색(#/home) · 지도(#/map) · 저장(#/saved, #/add) · 마이(#/my)
 */
(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = {
    places: [],
    filter: 'all',
    tagFilter: null, // 태그 이름 또는 'src:link' 같은 출처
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
    allVisits: null, // 마이 화면용 전체 기록
    editVisitId: null,
    rating: null,
    pendingPhotos: [],
    lastRec: null,
    addedId: null, // 저장 3단계에서 태그를 붙이는 장소
    addTags: [],
    suggestTags: [],
  };

  // 사용자 기기 기준 오늘 날짜 (YYYY-MM-DD)
  const localDate = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const stars = (n) => (n ? '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n)) : '');
  const dot = (d) => (d || '').replace(/-/g, '.');

  // 큰 분류별 아이콘·색 (사진이 없을 때 카드 대표 이미지로 써요)
  const GROUP = {
    cafe: { icon: '☕', label: '카페·디저트', cls: 'g-cafe' },
    meal: { icon: '🍜', label: '식당', cls: 'g-meal' },
    night: { icon: '🍷', label: '술집·바', cls: 'g-night' },
    culture: { icon: '🖼️', label: '전시·문화', cls: 'g-culture' },
    outdoor: { icon: '🌳', label: '야외·산책', cls: 'g-outdoor' },
    etc: { icon: '📍', label: '기타', cls: 'g-etc' },
  };
  const groupOf = (p) => GROUP[p.group] || GROUP.etc;
  const SETTING = { indoor: '🏠 실내', outdoor: '🌳 야외', unknown: '' };
  const SOURCE = { link: '🔗 SNS 링크', image: '🖼️ 캡처', search: '🔍 검색', text: '📝 글', manual: '✍️ 직접' };
  const PRESET_TAGS = ['데이트', '친구랑', '혼자', '가족', '비오는날', '브런치', '야경', '조용한', '분위기', '웨이팅맛집'];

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

  function distanceKm(a, b) {
    const R = 6371; const r = (x) => (x * Math.PI) / 180;
    const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const fmtKm = (km) => (km < 1 ? `${Math.max(10, Math.round(km * 100) * 10)}m` : `${km.toFixed(1)}km`);
  const distText = (p) => (state.myLoc && Number.isFinite(p.lat) ? fmtKm(distanceKm(state.myLoc, p)) : '');
  const isNew = (p) => !p.visited && Date.now() - Date.parse(p.createdAt || 0) < 24 * 3600 * 1000;

  // 카드 대표 이미지: 방문 사진이 있으면 사진, 없으면 분류 색 + 아이콘
  function cover(p, cls = '') {
    const g = groupOf(p);
    return p.coverPhoto
      ? `<div class="cover ${cls}"><img src="${esc(p.coverPhoto)}" alt="" loading="lazy"></div>`
      : `<div class="cover ${g.cls} ${cls}" aria-hidden="true"><span>${g.icon}</span></div>`;
  }

  // ───────────── 지도 (public/js/map.js) ─────────────
  function mapShown() {
    if (state.mapFilter === 'todo') return state.places.filter((p) => !p.visited || p.id === state.activeId);
    if (state.mapFilter === 'done') return state.places.filter((p) => p.visited || p.id === state.activeId);
    return state.places;
  }
  function syncMarkers({ fit = false } = {}) {
    window.PPMap.sync(mapShown(), state.activeId, (id) => { focusPlace(id); openSheet(id, state.recById.get(id)); }, { fit });
    renderMapSheet();
  }

  function focusPlace(id) {
    state.activeId = id;
    renderList();
    syncMarkers();
    const p = state.places.find((x) => x.id === id);
    if (p) window.PPMap.focus(p);
  }

  function onMapProvider(name, reason) {
    const note = $('#mapNote');
    if (name === 'none') { $('#mapFallback').hidden = false; note.hidden = true; setMapSheet('half'); return; }
    $('#mapFallback').hidden = true;
    if (name === 'osm') {
      note.hidden = false;
      note.textContent = reason === 'naver_auth'
        ? '네이버 지도 인증에 실패해서 기본 지도로 보여드려요 (네이버 클라우드에서 서비스 URL에 http://localhost:3000 을 추가해 주세요)'
        : '네이버 지도 대신 기본 지도로 보여드려요';
    } else note.hidden = true;
  }

  // 지도 위 끌어 올리는 목록 (peek → half → full)
  const mapSheet = $('#mapSheet');
  function setMapSheet(s) { mapSheet.dataset.state = s; }
  function renderMapSheet() {
    const list = [...mapShown()].filter((p) => Number.isFinite(p.lat));
    if (state.myLoc) list.sort((a, b) => distanceKm(state.myLoc, a) - distanceKm(state.myLoc, b));
    $('#mapSheetTitle').textContent = state.myLoc ? '가까운 저장 장소' : '저장한 장소';
    $('#mapSheetSub').textContent = `${list.length}곳`;
    $('#mapSheetList').innerHTML = list.map((p) => `<li data-id="${p.id}" class="${p.id === state.activeId ? 'active' : ''}">
      ${cover(p, 'sm')}
      <div class="meta"><b>${esc(p.name)}</b><div class="small muted">${esc([p.category, distText(p), p.visited ? '✓ 가 본 곳' : '안 가본 곳'].filter(Boolean).join(' · '))}</div></div>
    </li>`).join('') || '<li class="empty">이 조건에 맞는 곳이 없어요.</li>';
  }
  $('#mapSheetList').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    const id = Number(li.dataset.id);
    setMapSheet('peek');
    focusPlace(id);
    openSheet(id, state.recById.get(id));
  });
  $('#mapSheetGrip').addEventListener('click', () => {
    const next = { peek: 'half', half: 'full', full: 'peek' }[mapSheet.dataset.state] || 'half';
    setMapSheet(next);
  });
  // 손잡이를 위아래로 끌어서 높이 조절
  (() => {
    let startY = null; let startState = null;
    const grip = $('#mapSheetGrip');
    const onDown = (y) => { startY = y; startState = mapSheet.dataset.state; mapSheet.classList.add('dragging'); };
    const onUp = (y) => {
      if (startY === null) return;
      mapSheet.classList.remove('dragging');
      const dy = y - startY;
      const order = ['peek', 'half', 'full'];
      let i = order.indexOf(startState);
      if (dy < -40) i = Math.min(2, i + (dy < -220 ? 2 : 1));
      else if (dy > 40) i = Math.max(0, i - (dy > 220 ? 2 : 1));
      if (Math.abs(dy) > 40) setMapSheet(order[i]);
      startY = null;
    };
    grip.addEventListener('touchstart', (e) => onDown(e.touches[0].clientY), { passive: true });
    grip.addEventListener('touchend', (e) => onUp(e.changedTouches[0].clientY));
    grip.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') onDown(e.clientY); });
    window.addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse') onUp(e.clientY); });
  })();

  // ───────────── 저장 탭: 목록 ─────────────
  function visiblePlaces() {
    const f = state.filter;
    let list = state.places.filter((p) => (f === 'all' ? true : f === 'todo' ? !p.visited : f === 'done' ? p.visited : f === 'bucket' ? p.bucket : true));
    const t = state.tagFilter;
    if (t?.startsWith('src:')) list = list.filter((p) => (p.sourceType || 'manual') === t.slice(4));
    else if (t) list = list.filter((p) => (p.tags || []).includes(t));
    const by = {
      new: (a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''),
      old: (a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''),
      name: (a, b) => a.name.localeCompare(b.name, 'ko'),
      near: (a, b) => (state.myLoc ? distanceKm(state.myLoc, a) - distanceKm(state.myLoc, b) : 0),
    };
    return [...list].sort(by[state.sort] || by.new);
  }

  function renderTagFilter() {
    const tags = new Map();
    const sources = new Map();
    for (const p of state.places) {
      (p.tags || []).forEach((t) => tags.set(t, (tags.get(t) || 0) + 1));
      const s = p.sourceType || 'manual';
      sources.set(s, (sources.get(s) || 0) + 1);
    }
    if (state.tagFilter && !state.tagFilter.startsWith('src:') && !tags.has(state.tagFilter)) state.tagFilter = null;
    const chip = (key, label) => `<button type="button" class="chip" data-tag="${esc(key)}" aria-pressed="${state.tagFilter === key}">${label}</button>`;
    const srcChips = [...sources].filter(() => sources.size > 1).map(([s, n]) => chip(`src:${s}`, `${esc(SOURCE[s] || s)} ${n}`));
    const tagChips = [...tags].sort((a, b) => b[1] - a[1]).map(([t, n]) => chip(t, `#${esc(t)} ${n}`));
    $('#tagFilter').innerHTML = [...srcChips, ...tagChips].join('');
  }
  $('#tagFilter').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tag]');
    if (!b) return;
    state.tagFilter = state.tagFilter === b.dataset.tag ? null : b.dataset.tag;
    renderTagFilter();
    renderList();
  });

  function renderList() {
    const list = visiblePlaces();
    const todo = state.places.filter((p) => !p.visited).length;
    const done = state.places.length - todo;
    setCount('all', state.places.length);
    setCount('todo', todo);
    setCount('done', done);
    setCount('bucket', state.places.filter((p) => p.bucket).length);
    setCount('todo-tab', todo);
    $('#statAll').textContent = state.places.length;
    $('#statTodo').textContent = todo;
    $('#statDone').textContent = done;
    $('#placeCount').textContent = '';
    $('#emptyList').hidden = state.places.length > 0;
    $('#placeList').innerHTML = list.map((p) => {
      const visitInfo = p.visitCount ? `방문 ${p.visitCount}회${p.avgRating ? ` ★${p.avgRating}` : ''}` : '';
      const sub = [p.category, p.region, distText(p), visitInfo].filter(Boolean).join(' · ');
      return `<li class="place${p.visited ? ' visited' : ''}${p.id === state.activeId ? ' active' : ''}" data-id="${p.id}">
        ${cover(p, 'sm')}
        <div class="body">
          <div class="name">${p.bucket ? '<span class="star-mark" title="버킷리스트">⭐</span>' : ''}${esc(p.name)}${isNew(p) ? '<span class="badge new">NEW</span>' : ''}</div>
          <div class="sub">${esc(sub || p.address || '')}</div>
          ${(p.tags || []).length || p.sourceType ? `<div class="mini-tags">${p.sourceType && SOURCE[p.sourceType] ? `<span class="src">${esc(SOURCE[p.sourceType])}</span>` : ''}${(p.tags || []).map((t) => `<span>#${esc(t)}</span>`).join('')}</div>` : ''}
        </div>
        <label class="visit-check" title="가 봤어요"><input type="checkbox" class="visit" ${p.visited ? 'checked' : ''} aria-label="${esc(p.name)} 가 봤어요"><span>${p.visited ? '가 봄' : '안 감'}</span></label>
      </li>`;
    }).join('');
    if (state.places.length && !list.length) $('#placeList').innerHTML = '<li class="empty">이 조건에 맞는 곳이 없어요.</li>';
  }

  function setCount(key, n) {
    $$(`[data-count="${key}"]`).forEach((el) => {
      const text = n ? String(n) : '';
      if (el.textContent !== text) {
        el.textContent = text;
        el.classList.remove('bump');
        void el.offsetWidth; // 애니메이션 다시 시작
        el.classList.add('bump');
      }
    });
  }

  function renderAll() {
    renderTagFilter();
    renderList();
    syncMarkers();
    renderTodoGrid();
  }

  async function loadPlaces({ fit = false } = {}) {
    const { places } = await api('/api/places');
    state.places = places;
    renderAll();
    syncMarkers({ fit });
  }

  function upsertLocal(place) {
    const i = state.places.findIndex((p) => p.id === place.id);
    if (i >= 0) state.places[i] = place; else state.places.unshift(place);
    state.allVisits = null;
    renderAll();
    refreshRecommendationsSoon();
  }
  function removeLocal(id) {
    state.places = state.places.filter((x) => x.id !== id);
    state.allVisits = null;
    renderAll();
    refreshRecommendationsSoon();
  }

  // 저장·삭제·방문 체크가 바뀌면 추천도 다시 계산해요.
  let recTimer;
  function refreshRecommendationsSoon() {
    clearTimeout(recTimer);
    recTimer = setTimeout(() => loadRecommendations({ askLocation: false }), 300);
  }

  async function setVisited(id, visited) {
    const { place } = await api(`/api/places/${id}`, { method: 'PATCH', body: JSON.stringify({ visited, visitedOn: localDate() }) });
    upsertLocal(place);
    return place;
  }

  $('#placeList').addEventListener('click', async (e) => {
    const li = e.target.closest('.place');
    if (!li) return;
    const id = Number(li.dataset.id);
    if (e.target.classList.contains('visit')) {
      try {
        const place = await setVisited(id, e.target.checked);
        toast(place.visited ? '가 본 곳으로 표시했어요. 눌러서 후기·사진을 남겨 보세요' : '안 가본 곳으로 되돌렸어요');
      } catch (err) { toast(err.message); e.target.checked = !e.target.checked; }
      return;
    }
    if (e.target.closest('.visit-check')) return;
    focusPlace(id);
    openSheet(id);
  });

  $$('[data-filter]').forEach((b) => b.addEventListener('click', () => {
    state.filter = b.dataset.filter;
    $$('[data-filter]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderList();
  }));
  $('#sortSelect').addEventListener('change', async (e) => {
    state.sort = e.target.value;
    if (state.sort === 'near' && !state.myLoc) await locate().catch(() => toast('위치를 가져오지 못했어요.'));
    renderList();
  });

  // ───────────── 장소 저장 (3단계) ─────────────
  const statusEl = $('#captureStatus');
  const drop = $('#dropZone');

  function setStep(n) {
    $$('#stepper li').forEach((li) => {
      const k = Number(li.dataset.step);
      li.classList.toggle('on', k === n);
      li.classList.toggle('done', k < n);
    });
    $('[data-panel="1"]').hidden = n === 3;
    $('#tagForm').hidden = n !== 3;
    if (n === 3) statusEl.innerHTML = '';
  }
  function setMethod(m) {
    $$('[data-method]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.method === m)));
    $$('[data-method-panel]').forEach((p) => { p.hidden = p.dataset.methodPanel !== m; });
  }
  $$('[data-method]').forEach((b) => b.addEventListener('click', () => { setMethod(b.dataset.method); statusEl.innerHTML = ''; setStep(1); }));

  function resetAdd() {
    setStep(1);
    statusEl.innerHTML = '';
    state.addedId = null;
  }

  function setBusy(msg) {
    drop.classList.toggle('busy', !!msg);
    setStep(2);
    statusEl.innerHTML = msg ? `<div class="result"><span><span class="spinner"></span>${esc(msg)}</span></div>` : '';
  }

  // 이미 저장한 곳과 같은지 (서버와 같은 기준을 가볍게 따라 해서 미리 알려 줘요. 최종 판단은 서버가 해요)
  const normName = (s = '') => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/(본점|[가-힣]{1,6}점)$/u, '');
  function savedMatch(c) {
    return state.places.find((p) => (c.link && p.link === c.link) ||
      (normName(p.name) === normName(c.name) && Number.isFinite(c.lat) && Number.isFinite(p.lat) && distanceKm(p, c) < 0.08));
  }

  function candidateList(cands, { hereDist = false, extra = () => '' } = {}) {
    return `<ul class="cand-list">${cands.map((c, i) => {
      const dup = savedMatch(c);
      const dist = hereDist && state.myLoc && Number.isFinite(c.lat) ? ` · ${fmtKm(distanceKm(state.myLoc, c))}` : '';
      return `<li class="cand">
      <div class="meta"><div class="name">${esc(c.name)}${dup ? ' <span class="badge done">저장됨</span>' : ''}</div><div class="addr">${esc([c.category?.split('>').pop(), c.address].filter(Boolean).join(' · '))}${dist}</div>${extra(c, i)}</div>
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

  function bindPicks(root, cands, source = {}, replaceId) {
    $$('.pick', root).forEach((b) => b.addEventListener('click', async () => {
      const c = cands[Number(b.dataset.i)];
      b.disabled = true;
      try {
        if (replaceId) { await api(`/api/places/${replaceId}`, { method: 'DELETE' }); removeLocal(replaceId); }
        const { place, duplicate } = await savePlace(c, source);
        if (root === statusEl) goTagStep(place, duplicate, source.sourceText);
        else { b.textContent = '저장됨'; toast(duplicate ? '이미 저장한 곳이에요' : `'${place.name}' 저장했어요`); }
      } catch (err) { toast(err.message); b.disabled = false; }
    }));
    $$('.peek', root).forEach((b) => b.addEventListener('click', () => previewOnMap(cands[Number(b.dataset.i)], source)));
  }

  // 3단계: 태그·메모·버킷리스트
  function goTagStep(place, duplicate, sourceText = '') {
    state.addedId = place.id;
    state.addTags = [...(place.tags || [])];
    const fromPost = [...new Set([...(sourceText || place.sourceText || '').matchAll(/#([\p{L}\p{N}_]{1,20})/gu)].map((m) => m[1]))]
      .filter((t) => !/^(광고|협찬|맛집|카페|instagram|reels?)$/i.test(t)).slice(0, 6);
    state.suggestTags = [...new Set([...state.addTags, ...fromPost, ...PRESET_TAGS])];
    $('#savedMini').innerHTML = `${cover(place, 'sm')}<div><b>${esc(place.name)}</b>
      <div class="small muted">${esc(place.address || '')}</div>
      <div class="small ok-text">${duplicate ? '이미 저장된 곳이라 하나로 합쳤어요' : '저장했어요 ✓'}</div></div>
      <a class="btn btn-sm" href="#/map?place=${place.id}">지도</a>`;
    $('#addMemo').value = place.memo || '';
    $('#addBucket').checked = !!place.bucket;
    renderTagChips();
    setStep(3);
  }
  function renderTagChips() {
    $('#tagChips').innerHTML = state.suggestTags.map((t) => `<button type="button" class="chip" data-t="${esc(t)}" aria-pressed="${state.addTags.includes(t)}">#${esc(t)}</button>`).join('');
  }
  $('#tagChips').addEventListener('click', (e) => {
    const t = e.target.closest('[data-t]')?.dataset.t;
    if (!t) return;
    state.addTags = state.addTags.includes(t) ? state.addTags.filter((x) => x !== t) : [...state.addTags, t];
    renderTagChips();
  });
  function addCustomTag() {
    const v = $('#tagInput').value.replace(/^#+/, '').trim().slice(0, 20);
    if (!v) return;
    if (!state.suggestTags.includes(v)) state.suggestTags.unshift(v);
    if (!state.addTags.includes(v)) state.addTags.push(v);
    $('#tagInput').value = '';
    renderTagChips();
  }
  $('#tagAddBtn').addEventListener('click', addCustomTag);
  $('#tagInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addCustomTag(); } });
  $('#tagSkip').addEventListener('click', () => { const id = state.addedId; resetAdd(); go('saved'); if (id) setTimeout(() => openSheet(id), 300); });
  $('#tagForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = state.addedId;
    try {
      const { place } = await api(`/api/places/${id}`, { method: 'PATCH', body: JSON.stringify({ tags: state.addTags, memo: $('#addMemo').value.trim(), bucket: $('#addBucket').checked }) });
      upsertLocal(place);
      toast(`'${place.name}' 저장 완료!`);
      resetAdd();
      $('#linkInput').value = '';
      $('#searchInput').value = '';
      go('saved');
    } catch (err) { toast(err.message); }
  });

  // 검색 결과를 저장하기 전에 지도에서 위치를 확인해요.
  function previewOnMap(cand, source) {
    state.preview = { cand, source };
    $('#previewName').textContent = cand.name;
    $('#previewAddr').textContent = [cand.category?.split('>').pop(), cand.address].filter(Boolean).join(' · ');
    const dup = savedMatch(cand);
    $('#previewSave').disabled = !!dup;
    $('#previewSave').textContent = dup ? '이미 저장됨' : '이곳 저장';
    $('#mapPreview').hidden = false;
    setMapSheet('peek');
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
      const { source } = state.preview;
      const { place, duplicate } = await savePlace(state.preview.cand, source);
      clearPreview();
      go('add');
      goTagStep(place, duplicate, source?.sourceText);
    } catch (err) { toast(err.message); btn.disabled = false; }
  });

  function renderCapture(data) {
    const src = { sourceUrl: data.extracted?.url || null, sourceType: data.extracted?.sourceType, sourceText: data.extracted?.text };
    if (data.status === 'saved') {
      const p = data.place;
      upsertLocal(p);
      const alts = data.alternatives || [];
      goTagStep(p, !data.created, src.sourceText);
      if (alts.length) {
        $('#savedMini').insertAdjacentHTML('afterend', `<details class="more alt-more"><summary>찾은 곳이 아니에요</summary>${candidateList(alts)}</details>`);
        bindPicks($('.alt-more'), alts, src, p.id);
      }
      return;
    }
    if (data.status === 'choose') {
      statusEl.innerHTML = `<div class="result warn"><div class="title">어느 곳인지 골라 주세요</div><div class="small muted">'지도'를 누르면 위치를 먼저 확인할 수 있어요</div>${candidateList(data.candidates)}</div>`;
      bindPicks(statusEl, data.candidates, src);
      return;
    }
    const hint = data.hints?.names?.length ? `<div class="small muted">찾아본 이름: ${data.hints.names.map(esc).join(', ')}</div>` : '';
    statusEl.innerHTML = `<div class="result warn"><div class="title">${esc(data.message || '장소를 찾지 못했어요.')}</div>${hint}
      <div class="actions"><button type="button" class="btn btn-sm" data-goto-search>이름으로 검색하기</button></div></div>`;
    if (data.hints?.names?.[0]) $('#searchInput').value = data.hints.names[0];
  }
  statusEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-goto-search]')) { setMethod('search'); setStep(1); statusEl.innerHTML = ''; $('#searchInput').focus(); }
  });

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
    setMethod('image');
    const fd = new FormData();
    fd.append('image', file);
    capture(fd, '이미지에서 글자를 읽는 중이에요… (처음엔 10초쯤 걸려요)');
  }
  const captureUrl = (url) => { setMethod('link'); capture({ url: url.trim() }, '링크에서 장소를 찾는 중이에요…'); };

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

  // 페이지 어디서든 Ctrl+V: 이미지면 바로 읽고, 링크면 바로 가져와요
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
      if (!candidates.length) { statusEl.innerHTML = '<div class="result warn"><div class="title">검색 결과가 없어요. 동네 이름을 붙여 보세요 (예: 성수 ○○카페)</div></div>'; return; }
      statusEl.innerHTML = `<div class="result"><div class="title">검색 결과 ${candidates.length}곳</div>${candidateList(candidates, { hereDist: true })}</div>`;
      bindPicks(statusEl, candidates, { sourceType: 'search' });
    } catch (err) {
      statusEl.innerHTML = `<div class="result warn"><div class="title">${esc(err.message)}</div></div>`;
    } finally { drop.classList.remove('busy'); }
  });

  // ───────────── 장소 상세 (Hero + Sticky Header + CTA) ─────────────
  const sheet = $('#sheet');
  const backdrop = $('#sheetBackdrop');
  let lastFocus = null;
  let sheetHideTimer;

  function sheetBadges(p, rec) {
    const b = [];
    if (isNew(p)) b.push('<span class="badge new">NEW</span>');
    b.push(p.visited ? '<span class="badge done">✓ 가 본 곳</span>' : '<span class="badge todo">♥ 안 가본 곳</span>');
    if (p.visitCount) b.push(`<span class="badge">방문 ${p.visitCount}회${p.avgRating ? ` · ★${p.avgRating}` : ''}</span>`);
    const days = Math.floor((Date.now() - Date.parse(p.createdAt || Date.now())) / 86400000);
    if (!p.visited && days >= 7) b.push(`<span class="badge">저장 ${days}일째</span>`);
    if (distText(p)) b.push(`<span class="badge near">📍 ${distText(p)}</span>`);
    if (SETTING[p.setting]) b.push(`<span class="badge">${SETTING[p.setting]}</span>`);
    (rec?.reasons || []).filter((r) => /비|눈|날씨|더운|추운/.test(r)).forEach((r) => b.push(`<span class="badge weather">☂ ${esc(r)}</span>`));
    return b.map((h, i) => h.replace('class="badge', `style="animation-delay:${i * 60}ms" class="badge`)).join('');
  }

  function renderSheetHead(p, rec) {
    const g = groupOf(p);
    $('#sheetHero').className = `sheet-hero ${p.coverPhoto ? 'has-photo' : g.cls}`;
    $('#sheetHero').innerHTML = `<div class="sheet-handle" aria-hidden="true"></div>${p.coverPhoto
      ? `<img src="${esc(p.coverPhoto)}" alt="${esc(p.name)} 방문 사진">`
      : `<span class="hero-icon" aria-hidden="true">${g.icon}</span>`}`;
    $('#sheetBadges').innerHTML = sheetBadges(p, rec);
    $('#sheetTitle').textContent = p.name;
    $('#sheetStickyTitle').textContent = p.name;
    $('#sheetSub').textContent = [p.category, p.region].filter(Boolean).join(' · ');
    $('#sheetAddr').textContent = p.address || '';
    $('#sheetVisited').checked = !!p.visited;
    $('#sheetBucket').checked = !!p.bucket;
    renderSheetTags(p);
  }

  function renderSheetTags(p) {
    const tags = p.tags || [];
    const suggestions = PRESET_TAGS.filter((t) => !tags.includes(t)).slice(0, 4);
    $('#sheetTags').innerHTML = [
      ...tags.map((t) => `<button type="button" class="chip" data-stag="${esc(t)}" aria-pressed="true" title="눌러서 빼기">#${esc(t)} ✕</button>`),
      ...suggestions.map((t) => `<button type="button" class="chip ghost" data-stag="${esc(t)}" aria-pressed="false">＋${esc(t)}</button>`),
    ].join('');
  }

  function openSheet(id, rec) {
    const p = state.places.find((x) => x.id === id);
    if (!p) return;
    state.sheetId = id;
    renderSheetHead(p, rec || state.recById.get(id));
    $('#sheetMemo').value = p.memo || '';
    $('#sheetSource').hidden = !p.sourceText;
    $('#sheetSourceText').textContent = p.sourceText || '';
    const q = encodeURIComponent(`${p.name} ${p.address || ''}`.trim());
    $('#ctaRoute').href = `https://map.naver.com/p/search/${q}`;
    $('#sheetActions').innerHTML = [
      state.screen !== 'map' ? `<a class="btn btn-sm" href="#/map?place=${p.id}">🗺 지도</a>` : '',
      p.sourceUrl ? `<a class="btn btn-sm" href="${esc(p.sourceUrl)}" target="_blank" rel="noopener">${p.sourceType === 'link' ? '📱 원본 게시물' : '🔗 원본'}</a>` : '',
      p.link ? `<a class="btn btn-sm" href="${esc(p.link)}" target="_blank" rel="noopener">ℹ️ 가게 정보</a>` : '',
      p.phone ? `<a class="btn btn-sm" href="tel:${esc(p.phone)}">📞 전화</a>` : '',
    ].join('');
    closeVisitForm();
    loadVisits(id);
    sheet.scrollTop = 0;
    sheet.classList.remove('scrolled');
    clearTimeout(sheetHideTimer);
    if (!sheet.hidden && sheet.classList.contains('open')) return;
    if (sheet.hidden) lastFocus = document.activeElement;
    sheet.hidden = false;
    backdrop.hidden = false;
    sheet.style.transform = '';
    sheet.scrollTop = 0;
    requestAnimationFrame(() => { sheet.scrollTop = 0; sheet.classList.add('open'); backdrop.classList.add('open'); });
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

  // 스크롤하면 고정 헤더에 이름이 나타나요.
  sheet.addEventListener('scroll', () => sheet.classList.toggle('scrolled', sheet.scrollTop > 150), { passive: true });

  async function patchSheetPlace(body, msg) {
    const id = state.sheetId;
    const { place } = await api(`/api/places/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
    upsertLocal(place);
    if (state.sheetId === id) renderSheetHead(place, state.recById.get(id));
    if (msg) toast(msg);
    return place;
  }

  async function saveMemo() {
    const p = state.places.find((x) => x.id === state.sheetId);
    const memo = $('#sheetMemo').value.trim();
    if (!p || (p.memo || '') === memo) return;
    try { await patchSheetPlace({ memo }, '메모를 저장했어요'); } catch (err) { toast(err.message); }
  }

  $('#sheetClose').addEventListener('click', closeSheet);
  backdrop.addEventListener('click', closeSheet);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
  $('#sheetMemo').addEventListener('blur', saveMemo);
  $('#sheetBucket').addEventListener('change', async (e) => {
    try { await patchSheetPlace({ bucket: e.target.checked }, e.target.checked ? '버킷리스트에 담았어요 ⭐' : '버킷리스트에서 뺐어요'); } catch (err) { toast(err.message); e.target.checked = !e.target.checked; }
  });
  $('#sheetTags').addEventListener('click', async (e) => {
    const t = e.target.closest('[data-stag]')?.dataset.stag;
    const p = state.places.find((x) => x.id === state.sheetId);
    if (!t || !p) return;
    const tags = (p.tags || []).includes(t) ? p.tags.filter((x) => x !== t) : [...(p.tags || []), t];
    try { await patchSheetPlace({ tags }); } catch (err) { toast(err.message); }
  });
  $('#sheetVisited').addEventListener('change', async (e) => {
    const id = state.sheetId;
    try {
      const place = await setVisited(id, e.target.checked);
      renderSheetHead(place, state.recById.get(id));
      await loadVisits(id);
      if (place.visited) {
        // 방금 생긴 기록에 바로 별점·후기·사진을 채울 수 있게 폼을 열어 둬요.
        const fresh = state.visits.find((v) => !v.rating && !v.review && !v.photos.length);
        openVisitForm(fresh || null);
        toast('가 본 곳으로 표시했어요 🎉 별점과 사진도 남겨 보세요');
      } else toast('안 가본 곳으로 되돌렸어요');
    } catch (err) { toast(err.message); e.target.checked = !e.target.checked; }
  });
  $('#sheetDelete').addEventListener('click', async () => {
    const id = state.sheetId;
    const p = state.places.find((x) => x.id === id);
    if (!confirm(`'${p?.name}'을(를) 삭제할까요? 방문 기록과 사진도 함께 지워져요.`)) return;
    try {
      await api(`/api/places/${id}`, { method: 'DELETE' });
      removeLocal(id);
      closeSheet();
      toast('삭제했어요');
    } catch (err) { toast(err.message); }
  });

  // 모바일: 맨 위에서 아래로 끌어내리면 닫혀요.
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

  // ───────────── 방문 기록 (상세 안) ─────────────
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
          <b>${esc(dot(v.visitedOn))}</b>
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
    $$('#visitStars [data-star]').forEach((b) => b.classList.toggle('on', Number(b.dataset.star) <= (n || 0)));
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
    $('#addVisitBtn').disabled = true;
    setTimeout(() => $('#visitForm').scrollIntoView({ block: 'center', behavior: 'smooth' }), 50);
  }
  function closeVisitForm() {
    $('#visitForm').hidden = true;
    $('#addVisitBtn').disabled = false;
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
      const fields = { visitedOn: $('#visitDate').value, review: $('#visitReview').value.trim() };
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
        fd.append('visitedOn', fields.visitedOn);
        fd.append('review', fields.review);
        fd.append('rating', state.rating ?? '');
        state.pendingPhotos.forEach((f) => fd.append('photos', f.file));
        res = await api(`/api/places/${placeId}/visits`, { method: 'POST', body: fd });
        if (res.skippedPhotos) toast(`사진 ${res.skippedPhotos}장은 이미지가 아니어서 뺐어요`);
      }
      closeVisitForm();
      // 사진이 대표 이미지가 될 수 있으니 장소 정보를 다시 받아요.
      const { place } = await api(`/api/places/${placeId}`).catch(() => ({ place: res.place }));
      if (place) { upsertLocal(place); if (state.sheetId === placeId) renderSheetHead(place, state.recById.get(placeId)); }
      await loadVisits(placeId);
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
        renderSheetHead(place, state.recById.get(place.id));
        await loadVisits(place.id);
        toast('방문 기록을 지웠어요');
      } catch (err) { toast(err.message); }
    }
  });

  // ───────────── 탐색: 날씨 / 추천 ─────────────
  function renderWeather(w) {
    $('#heroWeather').innerHTML = w ? `${w.icon ? `<img src="${esc(w.icon)}" alt="">` : ''}<span>${esc(w.location || '')} ${w.tempC}° · ${esc(w.text)}</span>` : '';
    const chip = $('#weatherChip');
    if (!w) { chip.hidden = true; return; }
    chip.hidden = false;
    chip.innerHTML = `${w.icon ? `<img src="${esc(w.icon)}" alt="">` : ''}<b>${w.tempC}°</b> ${esc(w.text)}`;
  }

  function locate() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('이 브라우저는 위치를 지원하지 않아요.'));
      navigator.geolocation.getCurrentPosition(
        (pos) => { state.myLoc = { lat: pos.coords.latitude, lng: pos.coords.longitude }; window.PPMap.showMe(state.myLoc); resolve(state.myLoc); },
        () => reject(new Error('위치 권한이 없어서 거리 없이 추천할게요.')),
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 5 * 60 * 1000 }
      );
    });
  }

  const SLOT = { morning: '아침', lunch: '점심', afternoon: '오후', dinner: '저녁', night: '밤' };

  // 가로 스크롤 추천 카드
  function recCard(it, rank) {
    const p = it.place;
    return `<li class="rec-card" data-id="${p.id}" tabindex="0">
      ${cover(p)}
      ${rank ? `<span class="rank">${rank}</span>` : ''}
      <div class="rec-body">
        <div class="name">${p.bucket ? '⭐ ' : ''}${esc(p.name)}</div>
        <div class="rec-chips">
          ${it.distanceText ? `<span class="chip-s dist">📍 ${esc(it.distanceText)}</span>` : ''}
          ${it.settingLabel ? `<span class="chip-s ${it.setting || ''}">${esc(it.settingLabel)}</span>` : ''}
          ${p.category ? `<span class="chip-s">${esc(p.category)}</span>` : ''}
        </div>
        <div class="why">${it.reasons.slice(0, 3).map((r) => `<span class="tag">${esc(r)}</span>`).join('')}</div>
      </div>
    </li>`;
  }

  function weatherHeadline(w) {
    const k = w?.kind;
    if (!k) return null;
    if (k.snow) return { title: '눈 오는 날, 실내에서', want: 'indoor' };
    if (k.wet) return { title: '비 오는 날, 실내에서', want: 'indoor' };
    if (k.feel === 'hot') return { title: '더운 날엔 시원한 실내로', want: 'indoor' };
    if (k.feel === 'cold') return { title: '추운 날엔 따뜻한 실내로', want: 'indoor' };
    if (k.niceOutside) return { title: '날 좋은 날, 밖으로', want: 'outdoor' };
    return null;
  }

  async function loadRecommendations({ askLocation = true } = {}) {
    const btn = $('#recBtn');
    btn.disabled = true;
    $('#recMeta').innerHTML = '<span class="spinner"></span>고르는 중이에요…';
    let locNote = '';
    if (askLocation && !state.myLoc) await locate().catch((err) => { locNote = err.message; });
    try {
      const q = new URLSearchParams({ hour: String(new Date().getHours()), limit: '20' });
      if (state.myLoc) { q.set('lat', state.myLoc.lat); q.set('lng', state.myLoc.lng); }
      const data = await api(`/api/recommend?${q}`);
      state.lastRec = data;
      renderWeather(data.weather);
      const parts = [];
      if (data.weather) parts.push(`${data.weather.text} ${data.weather.tempC}°`);
      parts.push(`${SLOT[data.slot]} 시간대`);
      if (data.usedProfile) parts.push('내 방문 기록 반영');
      if (data.widened) parts.push('근처 5km 안에는 없어서 가까운 순으로 보여드려요');
      if (locNote) parts.push(locNote);
      $('#recMeta').textContent = parts.join(' · ');
      state.recById = new Map([...data.items, ...(data.revisit || [])].map((it) => [it.place.id, it]));

      const top = data.items.slice(0, 5);
      const emptyMsg = !state.places.length ? '추천할 곳이 아직 없어요. 먼저 장소를 저장해 주세요.'
        : data.excludedVisited && data.excludedVisited === state.places.length ? '저장한 곳을 모두 가 봤어요! 새 장소를 저장하거나 아래 "근처 새로운 곳"을 찾아보세요.'
          : '저장한 곳에 위치 정보가 없어서 추천할 수 없어요. 이름으로 다시 검색해 저장해 주세요.';
      $('#recList').innerHTML = top.length ? top.map((it, i) => recCard(it, i + 1)).join('') : `<li class="empty">${emptyMsg}</li>`;

      // 날씨별 추천: 지금 날씨에 맞는 실내/야외만
      const wh = weatherHeadline(data.weather);
      const wItems = wh ? data.items.filter((it) => it.setting === wh.want).slice(0, 8) : [];
      $('#weatherRecBlock').hidden = !wItems.length;
      if (wh) {
        $('#weatherRecTitle').textContent = wh.title;
        $('#weatherRecMeta').textContent = `${data.weather.text} ${data.weather.tempC}° · 저장한 곳 중 ${wh.want === 'indoor' ? '실내' : '야외'} 장소예요`;
        $('#weatherRecList').innerHTML = wItems.map((it) => recCard(it)).join('');
      }

      $('#revisitBox').hidden = !data.revisit?.length;
      $('#revisitList').innerHTML = (data.revisit || []).map((it) => recCard({ ...it, settingLabel: SETTING[it.place.setting] || '', setting: it.place.setting })).join('');
      renderTodoGrid();
      if (state.sort === 'near') renderList();
      renderMapSheet();
    } catch (err) {
      $('#recMeta').textContent = err.message;
    } finally { btn.disabled = false; }
  }

  // 미방문 장소 Masonry Grid
  function renderTodoGrid() {
    const todo = state.places.filter((p) => !p.visited);
    const rank = new Map((state.lastRec?.items || []).map((it, i) => [it.place.id, i]));
    todo.sort((a, b) => (rank.has(a.id) ? rank.get(a.id) : 999) - (rank.has(b.id) ? rank.get(b.id) : 999) || (b.createdAt || '').localeCompare(a.createdAt || ''));
    $('#todoCount').textContent = todo.length ? String(todo.length) : '';
    $('#todoEmpty').hidden = todo.length > 0 || !state.places.length;
    $('#todoGrid').innerHTML = todo.slice(0, 12).map((p, i) => {
      const rec = state.recById.get(p.id);
      const tall = p.coverPhoto || i % 3 === 0 ? ' tall' : '';
      return `<article class="m-card${tall}" data-id="${p.id}" tabindex="0">
        ${cover(p)}
        <div class="m-body">
          <b>${p.bucket ? '⭐ ' : ''}${esc(p.name)}</b>
          <div class="small muted">${esc([p.category, distText(p)].filter(Boolean).join(' · '))}</div>
          ${rec?.reasons?.[0] ? `<div class="small m-why">${esc(rec.reasons[0])}</div>` : ''}
          ${(p.tags || []).length ? `<div class="mini-tags">${p.tags.slice(0, 3).map((t) => `<span>#${esc(t)}</span>`).join('')}</div>` : ''}
        </div>
      </article>`;
    }).join('');
  }

  function openFromCard(e) {
    const el = e.target.closest('[data-id]');
    if (!el || (e.type === 'keydown' && e.key !== 'Enter')) return;
    const id = Number(el.dataset.id);
    focusPlace(id);
    openSheet(id, state.recById.get(id));
  }
  ['#recList', '#weatherRecList', '#revisitList', '#todoGrid'].forEach((sel) => {
    $(sel).addEventListener('click', openFromCard);
    $(sel).addEventListener('keydown', openFromCard);
  });
  $('#recBtn').addEventListener('click', () => loadRecommendations());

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
        ? `${data.area} 주변, '${data.keywords.join("' · '")}' 검색 결과 중 3km 안의 곳이에요.`
        : `${data.area}에서 3km 안에 새로 찾은 곳이 없어요.`;
      const cands = data.items.map((it) => it.candidate);
      const extra = (_c, i) => {
        const it = data.items[i];
        return `<div>${[it.settingLabel, ...it.reasons.slice(1)].filter(Boolean).map((r) => `<span class="tag">${esc(r)}</span>`).join('')}</div>`;
      };
      $('#discoverList').innerHTML = candidateList(cands, { hereDist: true, extra }).replace(/^<ul class="cand-list">|<\/ul>$/g, '');
      bindPicks($('#discoverList'), cands, { sourceType: 'search' });
    } catch (err) {
      $('#discoverMeta').textContent = err.message;
    } finally { btn.disabled = false; }
  });

  // ───────────── 마이: 방문 기록 · 사진 다이어리 · 취향 리포트 ─────────────
  let myTab = 'timeline';
  $$('[data-mytab]').forEach((b) => b.addEventListener('click', () => {
    myTab = b.dataset.mytab;
    $$('[data-mytab]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $$('[data-mypanel]').forEach((p) => { p.hidden = p.dataset.mypanel !== myTab; });
  }));

  async function loadMy() {
    try {
      if (!state.allVisits) state.allVisits = (await api('/api/visits')).visits;
      const { summary, profile } = await api('/api/profile');
      renderTimeline(state.allVisits);
      renderPhotoGrid(state.allVisits);
      renderReport(state.allVisits, profile, summary);
      $('#mySub').textContent = `방문 ${state.allVisits.length}회 · 사진 ${state.allVisits.reduce((n, v) => n + v.photos.length, 0)}장`;
    } catch (err) { toast(err.message); }
  }

  function renderTimeline(visits) {
    if (!visits.length) {
      $('#timeline').innerHTML = '<li class="empty">아직 방문 기록이 없어요. 장소 상세에서 "방문 기록 남기기"를 눌러 보세요.</li>';
      return;
    }
    let month = '';
    $('#timeline').innerHTML = visits.map((v) => {
      const m = v.visitedOn.slice(0, 7);
      const head = m !== month ? `<li class="tl-month">${m.replace('-', '년 ')}월</li>` : '';
      month = m;
      return `${head}<li class="tl-item" data-id="${v.placeId}" tabindex="0">
        <span class="tl-dot" aria-hidden="true"></span>
        <div class="tl-card">
          <div class="tl-top"><b>${esc(v.place.name)}</b><span class="small muted">${esc(dot(v.visitedOn).slice(5))}</span></div>
          <div class="small muted">${esc([v.place.category, v.place.region].filter(Boolean).join(' · '))} ${v.rating ? `<span class="stars-read">${stars(v.rating)}</span>` : ''}</div>
          ${v.review ? `<p class="visit-review">${esc(v.review)}</p>` : ''}
          ${v.photos.length ? `<div class="thumbs">${v.photos.slice(0, 4).map((ph) => `<img src="${ph.url}" alt="" loading="lazy">`).join('')}</div>` : ''}
        </div>
      </li>`;
    }).join('');
  }

  function renderPhotoGrid(visits) {
    const photos = visits.flatMap((v) => v.photos.map((ph) => ({ ...ph, v })));
    $('#photoGrid').innerHTML = photos.length ? photos.map((ph) => `<figure class="pg-item" data-id="${ph.v.placeId}" tabindex="0">
        <img src="${ph.url}" alt="${esc(ph.v.place.name)} 방문 사진" loading="lazy">
        <figcaption><b>${esc(ph.v.place.name)}</b><span>${esc(dot(ph.v.visitedOn))}</span></figcaption>
      </figure>`).join('') : '<p class="empty">아직 사진이 없어요. 방문 기록에 사진을 올리면 여기에 모여요.</p>';
  }

  function renderReport(visits, profile, summary) {
    const rated = visits.filter((v) => v.rating);
    const avg = rated.length ? (rated.reduce((n, v) => n + v.rating, 0) / rated.length).toFixed(1) : '–';
    const photos = visits.reduce((n, v) => n + v.photos.length, 0);
    const card = (label, value, sub = '') => `<div class="stat-card"><span>${label}</span><b>${value}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
    const todo = state.places.filter((p) => !p.visited).length;
    $('#statCards').innerHTML = [
      card('방문 횟수', visits.length),
      card('가 본 곳', profile.visitedPlaces, `저장한 ${state.places.length}곳 중`),
      card('평균 별점', avg === '–' ? avg : `★${avg}`, rated.length ? `${rated.length}번 평가` : ''),
      card('사진', photos, `안 가본 곳 ${todo}곳 남음`),
    ].join('');

    // 유형별 방문 횟수: 한 가지 값이라 한 색(브랜드), 막대 옆에 숫자를 바로 적어요.
    const groups = profile.groups || [];
    const max = Math.max(1, ...groups.map((g) => g.visits));
    $('#groupBars').innerHTML = groups.length ? groups.sort((a, b) => b.visits - a.visits).map((g) => `<div class="bar-row" role="row" title="${esc(g.label)}: ${g.visits}회${g.avgRating ? `, 평균 ★${g.avgRating}` : ''}">
        <span class="bar-label" role="rowheader">${GROUP[g.key]?.icon || ''} ${esc(g.label)}</span>
        <span class="bar-track" role="cell"><span class="bar" style="width:${(g.visits / max) * 100}%"></span></span>
        <span class="bar-value" role="cell">${g.visits}${g.avgRating ? ` <small>★${g.avgRating}</small>` : ''}</span>
      </div>`).join('') : '<p class="empty small">방문 기록이 생기면 유형별로 보여 드려요.</p>';

    // 인사이트 문장
    const lines = [];
    if (!visits.length) lines.push('아직 방문 기록이 없어요. 다녀온 곳에 별점과 후기를 남기면 추천이 점점 내 취향에 맞춰져요.');
    else {
      const topG = [...groups].sort((a, b) => b.visits - a.visits)[0];
      if (topG) lines.push(`가장 자주 간 곳은 <b>${esc(topG.label)}</b>이에요 (${topG.visits}회).`);
      const loved = (profile.categories || []).find((c) => c.avgRating >= 4 && c.visits >= 1);
      if (loved) lines.push(`<b>${esc(loved.key)}</b>에 별점을 높게 줬어요. 비슷한 곳을 추천에서 먼저 보여 드려요.`);
      const area = (profile.regions || []).find((r) => r.visits >= 2);
      if (area) lines.push(`<b>${esc(area.key)}</b>에 자주 가요. 이 근처 저장 장소를 조금 더 우선해요.`);
      const disliked = (profile.categories || []).filter((c) => c.affinity < -0.1).map((c) => c.key);
      if (disliked.length) lines.push(`${disliked.map(esc).join(', ')} 유형은 만족도가 낮아서 추천 순위를 낮췄어요.`);
      if (summary.level < 2) lines.push('기록이 4개 이상 쌓이면 취향이 더 뚜렷해져요.');
    }
    $('#insights').innerHTML = `<h2>💡 인사이트</h2>${lines.map((l) => `<p>${l}</p>`).join('')}`;
  }

  ['#timeline', '#photoGrid'].forEach((sel) => {
    $(sel).addEventListener('click', openFromCard);
    $(sel).addEventListener('keydown', openFromCard);
  });

  // ───────────── 화면 전환 ─────────────
  const SCREENS = ['home', 'map', 'saved', 'add', 'my'];
  const ALIAS = { list: 'saved' };
  const TAB_OF = { home: 'home', map: 'map', saved: 'saved', add: 'saved', my: 'my' };
  const ORDER = { home: 0, map: 1, saved: 2, add: 3, my: 4 };
  const TITLES = { home: 'PlacePick', map: '지도', saved: '저장', add: '장소 저장하기', my: '마이' };

  function parseHash() {
    const [raw, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
    const path = ALIAS[raw] || raw;
    return { name: SCREENS.includes(path) ? path : 'home', params: new URLSearchParams(query) };
  }

  function go(name, params) {
    const hash = `#/${name}${params ? `?${params}` : ''}`;
    if (location.hash !== hash) location.hash = hash; else route();
  }

  function route() {
    const { name, params } = parseHash();
    const prev = state.screen;
    const from = prev ? $(`[data-screen="${prev}"]`) : null;
    const to = $(`[data-screen="${name}"]`);
    if (prev !== name) {
      const dir = !prev ? 'up' : name === 'add' ? 'up' : ORDER[name] > ORDER[prev] ? 'right' : 'left';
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
      $$('.tabbar a').forEach((a) => {
        const on = a.dataset.tab === TAB_OF[name];
        a.classList.toggle('active', on);
        if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      });
      $('#screenTitle').textContent = TITLES[name];
      $('#backBtn').hidden = name !== 'add';
      closeSheet();
      if (prev === 'add' && name !== 'map' && state.addedId === null) resetAdd();
    }
    if (name !== 'map' && state.preview) clearPreview();
    if (name === 'map') {
      setTimeout(() => window.PPMap.resize(), 50);
      const id = Number(params.get('place'));
      if (id) setTimeout(() => { focusPlace(id); openSheet(id, state.recById.get(id)); }, 120);
    }
    if (name === 'saved' && params.get('filter')) {
      const b = $(`[data-filter="${params.get('filter')}"]`);
      if (b) b.click();
    }
    if (name === 'add') {
      const m = params.get('method');
      if (m) setMethod(m);
      setTimeout(() => { if (matchMedia('(hover: hover)').matches && !$('[data-panel="1"]').hidden) $('#linkInput').focus({ preventScroll: true }); }, 300);
    }
    if (name === 'my') loadMy();
  }

  window.addEventListener('hashchange', route);
  $('#backBtn').addEventListener('click', () => (history.length > 1 ? history.back() : go('saved')));

  $$('[data-mapfilter]').forEach((b) => b.addEventListener('click', () => {
    state.mapFilter = b.dataset.mapfilter;
    $$('[data-mapfilter]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    syncMarkers({ fit: true });
  }));
  $('#locBtn').addEventListener('click', async () => {
    try { const loc = await locate(); window.PPMap.center(loc); renderMapSheet(); } catch (err) { toast(err.message); }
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
    $('#myAvatar').textContent = (user.nickname || '?').slice(0, 1);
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
