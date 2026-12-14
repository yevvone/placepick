/*
 * 지도 어댑터: 네이버 지도를 먼저 쓰고, 키가 없거나 인증에 실패하면
 * OpenStreetMap(Leaflet)으로 바꿔서 지도가 비어 보이지 않게 합니다.
 */
window.PPMap = (() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SEOUL = { lat: 37.5665, lng: 126.978 };
  const LEAFLET_JS = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js';
  const LEAFLET_CSS = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css';

  let impl = null;
  let last = { places: [], activeId: null, onClick: () => {}, me: null };
  let onProviderChange = () => {};

  const pinHtml = (p, active) => `<div class="pin${p.visited ? ' visited' : ''}${active ? ' active' : ''}" title="${esc(p.name)}"></div>`;
  const located = (places) => places.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('load'));
      document.head.appendChild(s);
    });
  }

  // ───── 네이버 ─────
  function naverImpl(el) {
    const { maps } = window.naver;
    const map = new maps.Map(el, {
      center: new maps.LatLng(SEOUL.lat, SEOUL.lng), zoom: 12,
      zoomControl: true, zoomControlOptions: { position: maps.Position.TOP_RIGHT },
    });
    const markers = new Map();
    let me = null;
    return {
      name: 'naver',
      sync(places, activeId, onClick) {
        const alive = new Set();
        for (const p of located(places)) {
          alive.add(p.id);
          const icon = { content: pinHtml(p, p.id === activeId), anchor: new maps.Point(12, 30) };
          let m = markers.get(p.id);
          if (!m) {
            m = new maps.Marker({ position: new maps.LatLng(p.lat, p.lng), map, icon, title: p.name });
            maps.Event.addListener(m, 'click', () => onClick(p.id));
            markers.set(p.id, m);
          } else m.setIcon(icon);
        }
        for (const [id, m] of markers) if (!alive.has(id)) { m.setMap(null); markers.delete(id); }
      },
      fit(places) {
        const pts = located(places);
        if (!pts.length) return;
        if (pts.length === 1) { map.setCenter(new maps.LatLng(pts[0].lat, pts[0].lng)); map.setZoom(15); return; }
        const b = new maps.LatLngBounds(new maps.LatLng(pts[0].lat, pts[0].lng), new maps.LatLng(pts[0].lat, pts[0].lng));
        pts.forEach((p) => b.extend(new maps.LatLng(p.lat, p.lng)));
        map.fitBounds(b, { top: 40, right: 40, bottom: 40, left: 40 });
      },
      focus(p) {
        map.panTo(new maps.LatLng(p.lat, p.lng));
        if (map.getZoom() < 15) map.setZoom(15);

      },
      center(loc) { map.setCenter(new maps.LatLng(loc.lat, loc.lng)); if (map.getZoom() < 14) map.setZoom(14); },
      resize() { maps.Event.trigger(map, 'resize'); },
      preview(c) {
        const pos = new maps.LatLng(c.lat, c.lng);
        const icon = { content: '<div class="pin preview"></div>', anchor: new maps.Point(12, 30) };
        if (!this._pv) this._pv = new maps.Marker({ position: pos, map, icon, zIndex: 900 });
        else { this._pv.setPosition(pos); this._pv.setMap(map); }
        map.setCenter(pos);
        if (map.getZoom() < 16) map.setZoom(16);
      },
      clearPreview() { this._pv?.setMap(null); },
      showMe(loc) {
        const pos = new maps.LatLng(loc.lat, loc.lng);
        if (!me) me = new maps.Marker({ position: pos, map, icon: { content: '<div class="me-dot"></div>', anchor: new maps.Point(9, 9) }, zIndex: 1000 });
        else me.setPosition(pos);
      },
      destroy() { map.destroy?.(); },
    };
  }

  // ───── OpenStreetMap (Leaflet) ─────
  async function leafletImpl(el) {
    if (!window.L) {
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = LEAFLET_CSS;
      document.head.appendChild(css);
      await loadScript(LEAFLET_JS);
    }
    const L = window.L;
    el.innerHTML = '';
    const map = L.map(el, { zoomControl: false }).setView([SEOUL.lat, SEOUL.lng], 12);
    L.control.zoom({ position: 'topright' }).addTo(map);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap',
    }).addTo(map);
    const markers = new Map();
    let me = null;
    const icon = (p, active) => L.divIcon({ html: pinHtml(p, active), className: 'pin-wrap', iconSize: [24, 30], iconAnchor: [12, 30], popupAnchor: [0, -28] });
    return {
      name: 'osm',
      sync(places, activeId, onClick) {
        const alive = new Set();
        for (const p of located(places)) {
          alive.add(p.id);
          let m = markers.get(p.id);
          if (!m) {
            m = L.marker([p.lat, p.lng], { icon: icon(p, p.id === activeId), title: p.name }).addTo(map);
            m.on('click', () => onClick(p.id));
            markers.set(p.id, m);
          } else m.setIcon(icon(p, p.id === activeId));
        }
        for (const [id, m] of markers) if (!alive.has(id)) { m.remove(); markers.delete(id); }
      },
      fit(places) {
        const pts = located(places);
        if (!pts.length) return;
        if (pts.length === 1) map.setView([pts[0].lat, pts[0].lng], 15);
        else map.fitBounds(pts.map((p) => [p.lat, p.lng]), { padding: [40, 40] });
      },
      focus(p) {
        map.setView([p.lat, p.lng], Math.max(map.getZoom(), 15));
      },
      showMe(loc) {
        if (!me) me = L.marker([loc.lat, loc.lng], { icon: L.divIcon({ html: '<div class="me-dot"></div>', className: 'pin-wrap', iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 1000 }).addTo(map);
        else me.setLatLng([loc.lat, loc.lng]);
      },
      center(loc) { map.setView([loc.lat, loc.lng], Math.max(map.getZoom(), 14)); },
      resize() { map.invalidateSize(); },
      preview(c) {
        const ic = L.divIcon({ html: '<div class="pin preview"></div>', className: 'pin-wrap', iconSize: [24, 30], iconAnchor: [12, 30] });
        if (!this._pv) this._pv = L.marker([c.lat, c.lng], { icon: ic, zIndexOffset: 900 }).addTo(map);
        else this._pv.setLatLng([c.lat, c.lng]).addTo(map);
        map.setView([c.lat, c.lng], Math.max(map.getZoom(), 16));
      },
      clearPreview() { this._pv?.remove(); },
      destroy() { map.remove(); },
    };
  }

  function replay() {
    if (!impl) return;
    impl.sync(last.places, last.activeId, last.onClick);
    impl.fit(last.places);
    if (last.me) impl.showMe(last.me);
    if (last.preview) impl.preview(last.preview);
  }

  async function useLeaflet(el, reason) {
    if (impl?.name === 'osm') return;
    try { impl?.destroy(); } catch { /* 무시 */ }
    impl = null;
    try {
      impl = await leafletImpl(el);
      replay();
      onProviderChange('osm', reason);
    } catch {
      impl = null;
      onProviderChange('none', reason);
    }
  }

  async function init(el, naverClientId, onChange) {
    onProviderChange = onChange || onProviderChange;
    // 네이버는 스크립트 로드 후에 인증 실패를 알려 주므로, 언제 실패해도 대체 지도로 바꿉니다.
    window.navermap_authFailure = () => useLeaflet(el, 'naver_auth');
    if (naverClientId) {
      try {
        await loadScript(`https://oapi.map.naver.com/openapi/v3/maps.js?ncpKeyId=${encodeURIComponent(naverClientId)}`);
        if (!window.naver?.maps) throw new Error('load');
        if (!impl) { impl = naverImpl(el); replay(); onProviderChange('naver'); }
        return;
      } catch { /* 아래에서 대체 */ }
    }
    await useLeaflet(el, naverClientId ? 'naver_load' : 'no_key');
  }

  return {
    init,
    sync(places, activeId, onClick, { fit = false } = {}) {
      last = { ...last, places, activeId, onClick };
      if (!impl) return;
      impl.sync(places, activeId, onClick);
      if (fit) impl.fit(places);
    },
    focus(p) { if (impl && Number.isFinite(p?.lat)) impl.focus(p); },
    showMe(loc) { last.me = loc; if (impl) impl.showMe(loc); },
    center(loc) { impl?.center(loc); },
    resize() { impl?.resize?.(); },
    // 저장하기 전에 검색 결과 위치를 지도에서 확인할 때 쓰는 임시 핀
    preview(c) { if (!Number.isFinite(c?.lat)) return; last.preview = c; impl?.preview(c); },
    clearPreview() { last.preview = null; impl?.clearPreview?.(); },
  };
})();
