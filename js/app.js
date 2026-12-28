(function () {
  'use strict';

  const DATA = Array.isArray(window.HYDRANTS) ? window.HYDRANTS : [];
  const BOUNDARY = window.KURGAN_BOUNDARY;
  if (!DATA.length) {
    document.getElementById('map').innerHTML = '<p style="padding:24px;font-family:sans-serif">Данные не загружены (data/hydrants.js).</p>';
    return;
  }

  const TYPE_ORDER = ['hydrant', 'reservoir', 'tower', 'pier', 'other'];
  const TYPES = {
    hydrant: { label: 'Пожарные гидранты (ПГ)', short: 'ПГ', color: '#d32f2f', letter: 'Г' },
    reservoir: { label: 'Пожарные водоёмы (ПВ)', short: 'ПВ', color: '#1e88e5', letter: 'В' },
    tower: { label: 'Башни / водонасосные станции', short: 'Башня', color: '#7b1fa2', letter: 'Б' },
    pier: { label: 'Пирсы / водоёмы', short: 'Пирс', color: '#00897b', letter: 'П' },
    other: { label: 'Прочее / не указано', short: 'Прочее', color: '#607d8b', letter: '•' }
  };
  const BBOX = { minLat: 54.18, maxLat: 56.85, minLng: 61.95, maxLng: 68.73 };
  const BASE_ATTRIBUTION = 'Данные: ПГКТПСГ · только Курганская область';
  // 2GIS Catalog API demo key (same public web key as the legacy 2GIS Maps loader).
  const TWOGIS_KEY = 'rubnkm7490';
  const TWOGIS_API = 'https://catalog.api.2gis.com/3.0/items';
  const TWOGIS_MIN_ZOOM = 16;

  // ---------- Utilities ----------
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
    });
  }
  function fmtNumber(n) {
    return Number(n).toLocaleString('ru-RU');
  }
  function fmtCoord(n) {
    const x = Number(n);
    return Number.isFinite(x) ? x.toFixed(6) : '—';
  }
  function norm(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/[^a-zа-я0-9]+/g, ' ')
      .trim();
  }
  function debounce(fn, ms) {
    let timer = null;
    function wrapped() {
      const args = arguments, ctx = this;
      clearTimeout(timer);
      timer = setTimeout(function () { timer = null; fn.apply(ctx, args); }, ms);
    }
    wrapped.cancel = function () { clearTimeout(timer); timer = null; };
    return wrapped;
  }
  function isMobile() { return window.innerWidth <= 780; }
  function isInBbox(lat, lng) {
    return Number.isFinite(lat) && Number.isFinite(lng) &&
      lat >= BBOX.minLat && lat <= BBOX.maxLat && lng >= BBOX.minLng && lng <= BBOX.maxLng;
  }

  // ---------- DOM ----------
  const panel = document.getElementById('panel');
  const panelToggle = document.getElementById('panel-toggle');
  const searchInput = document.getElementById('search-input');
  const searchBtn = document.getElementById('search-btn');
  const searchClear = document.getElementById('search-clear');
  const searchResults = document.getElementById('search-results');
  const typeFiltersEl = document.getElementById('type-filters');
  const statusFilterEl = document.getElementById('status-filter');
  const reviewToggle = document.getElementById('review-toggle');
  const toastEl = document.getElementById('toast');
  const statReviewBtn = document.getElementById('stat-review-btn');
  const buildingsToggle = document.getElementById('buildings-toggle');
  const twogisHint = document.getElementById('twogis-hint');
  const twogisCounts = document.getElementById('twogis-counts');

  let toastTimer = null;
  function showToast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 2600);
  }

  // ---------- Map ----------
  const map = L.map('map', {
    zoomControl: false,
    minZoom: 6,
    maxZoom: 20,
    maxBoundsViscosity: 0.9,
    preferCanvas: false
  });
  map.attributionControl.setPrefix(false);
  map.attributionControl.addAttribution(BASE_ATTRIBUTION);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  L.control.scale({ position: 'bottomleft', metric: true, imperial: false, maxWidth: 140 }).addTo(map);

  const layer2gis = L.tileLayer('https://{s}.maps.2gis.com/tiles?x={x}&y={y}&z={z}', {
    subdomains: ['tile1', 'tile2', 'tile3', 'tile4'],
    minZoom: 6,
    maxNativeZoom: 18,
    maxZoom: 20,
    attribution: '© 2ГИС'
  });
  const layerOsm = L.tileLayer('https://tile.openstreetmap.de/{z}/{x}/{y}.png', {
    minZoom: 6,
    maxNativeZoom: 19,
    maxZoom: 20,
    attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
  });
  const layerSat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    minZoom: 6,
    maxNativeZoom: 18,
    maxZoom: 20,
    attribution: 'Tiles © Esri'
  });
  layer2gis.addTo(map);
  L.control.layers({
    '2ГИС — дома и улицы': layer2gis,
    'OpenStreetMap': layerOsm,
    'Спутник (Esri)': layerSat
  }, null, { position: 'bottomright', collapsed: true }).addTo(map);

  // Restrict navigation to the Kurgan region bounding box.
  const regionBBox = L.latLngBounds([BBOX.minLat, BBOX.minLng], [BBOX.maxLat, BBOX.maxLng]);
  map.setMaxBounds(regionBBox.pad(0.05));

  // Kurgan Oblast boundary + mask for everything outside it.
  const boundaryRings = [];
  if (BOUNDARY && BOUNDARY.geometry) {
    const g = BOUNDARY.geometry;
    function addPolygon(poly) {
      if (!Array.isArray(poly) || !poly.length) return;
      const outer = poly[0].map(function (p) { return [p[1], p[0]]; });
      if (outer.length) boundaryRings.push(outer);
    }
    if (g.type === 'Polygon') addPolygon(g.coordinates);
    else if (g.type === 'MultiPolygon') g.coordinates.forEach(addPolygon);
  }
  let outline = null;
  if (boundaryRings.length) {
    outline = L.polygon(boundaryRings[0], {
      color: '#0f766e', weight: 2.2, opacity: 0.85, fill: false, interactive: false
    }).addTo(map);
    const worldRing = [[-85, -180], [-85, 180], [85, 180], [85, -180]];
    L.polygon([worldRing, boundaryRings[0]], {
      stroke: false,
      fillColor: '#0f172a',
      fillOpacity: 0.38,
      fillRule: 'evenodd',
      interactive: false
    }).addTo(map);
  }

  function fitRegion() {
    if (!outline) {
      map.fitBounds(regionBBox);
      return;
    }
    const opts = isMobile()
      ? { paddingTopLeft: [10, 72], paddingBottomRight: [10, 16] }
      : { paddingTopLeft: [424, 24], paddingBottomRight: [64, 24] };
    map.fitBounds(outline.getBounds(), opts);
  }
  fitRegion();

  // ---------- Markers & clusters ----------
  const clusterGroup = L.markerClusterGroup({
    showCoverageOnHover: false,
    zoomToBoundsOnClick: true,
    spiderfyOnMaxZoom: true,
    removeOutsideVisibleBounds: true,
    animate: true,
    maxClusterRadius: 55,
    chunkedLoading: true,
    iconCreateFunction: function (cluster) {
      const count = cluster.getChildCount();
      let size = 40, extra = '';
      if (count >= 100) { size = 52; extra = ' large'; }
      else if (count >= 10) { size = 46; }
      else if (count < 4) { size = 36; }
      return L.divIcon({
        html: '<div class="cluster-inner' + extra + '">' + count + '</div>',
        className: 'marker-cluster',
        iconSize: L.point(size, size)
      });
    }
  }).addTo(map);

  function pinIcon(h) {
    const t = TYPES[h.type] || TYPES.other;
    return L.divIcon({
      className: 'hydrant-div',
      html: '<div class="hydrant-pin' + (h.needs_review ? ' review' : '') + '" style="--c:' + t.color + '">' + esc(t.letter) + '</div>',
      iconSize: [24, 24],
      iconAnchor: [12, 12],
      popupAnchor: [0, -14]
    });
  }

  function popupHtml(h) {
    const t = TYPES[h.type] || TYPES.other;
    const statusClass = h.status_kind === 'ok' ? 'ok' : (h.status_kind === 'bad' ? 'bad' : 'unknown');
    const coords = fmtCoord(h.lat) + ', ' + fmtCoord(h.lng);
    let note = '';
    if (h.coord_note) {
      const cls = (h.coord_source === 'address_approx' || h.needs_review) ? 'popup-note' : 'popup-note fixed';
      note = '<div class="' + cls + '">' + esc(h.coord_note) + '</div>';
    }
    let orig = '';
    if (h.coord_fixed) {
      orig = '<div class="popup-orig">В исходной БД: ' + fmtCoord(h.orig_lat) + ', ' + fmtCoord(h.orig_lng) + '</div>';
    }
    return '' +
      '<div class="popup" style="--c:' + t.color + '">' +
        '<div class="popup-head">' +
          '<div class="popup-type">' + esc(h.type_label || t.label) + '</div>' +
          '<h3>' + esc(h.title || 'Без названия') + '</h3>' +
        '</div>' +
        '<div class="popup-body">' +
          '<p class="popup-address' + (h.address ? '' : ' empty') + '">' + (h.address ? esc(h.address) : 'Адрес не указан') + '</p>' +
          '<span class="popup-status ' + statusClass + '">' + esc(h.status || 'Статус не указан') + '</span>' +
          '<dl class="popup-meta">' +
            '<dt>Координаты</dt><dd>' + coords + '</dd>' +
            '<dt>ID в базе</dt><dd>№ ' + h.id + '</dd>' +
          '</dl>' +
          note + orig +
          '<div class="popup-actions">' +
            '<button type="button" class="popup-btn copy-coords" data-coords="' + coords + '">Скопировать координаты</button>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  const markersById = new Map();
  const items = [];
  DATA.forEach(function (h) {
    const marker = L.marker([h.lat, h.lng], {
      icon: pinIcon(h),
      riseOnHover: true,
      keyboard: true,
      title: (h.title || 'Объект') + (h.address ? ' — ' + h.address : '')
    });
    marker.bindPopup(function () { return popupHtml(h); }, { maxWidth: 320, minWidth: 260, autoPanPadding: [20, 20] });
    marker._hydrant = h;
    markersById.set(h.id, marker);
    items.push({
      h: h,
      marker: marker,
      hay: norm([h.title, h.address, h.type_label, h.status, '№' + h.id, h.id].join(' ')),
      addr: norm(h.address || '')
    });
  });

  // ---------- State & filtering ----------
  const state = {
    types: new Set(TYPE_ORDER),
    status: 'all',
    reviewOnly: false,
    searchSeq: 0,
    resultsOpen: false,
    geoLoading: false,
    localResults: [],
    geoResults: [],
    geoMarker: null,
    searchMode: 'idle',
    buildingResults: [],
    buildingLoading: false,
    buildingsEnabled: true
  };

  function matches(h) {
    if (!state.types.has(h.type)) return false;
    if (state.status !== 'all' && h.status_kind !== state.status) return false;
    if (state.reviewOnly && !h.needs_review) return false;
    return true;
  }

  function applyFilters(showEmptyToast) {
    const markers = [];
    for (let i = 0; i < items.length; i++) {
      if (matches(items[i].h)) markers.push(items[i].marker);
    }
    clusterGroup.clearLayers();
    clusterGroup.addLayers(markers);
    if (!markers.length && showEmptyToast) {
      showToast('По выбранным фильтрам объектов нет — измените условия');
    }
  }

  // Type filter UI
  const typeCounts = {};
  DATA.forEach(function (h) { typeCounts[h.type] = (typeCounts[h.type] || 0) + 1; });
  typeFiltersEl.innerHTML = TYPE_ORDER.map(function (type) {
    const t = TYPES[type];
    return '<label class="type-filter">' +
      '<input type="checkbox" data-type="' + type + '" checked>' +
      '<span class="type-dot" style="--c:' + t.color + '">' + esc(t.letter) + '</span>' +
      '<span class="type-name">' + esc(t.label) + '</span>' +
      '<span class="type-count">' + fmtNumber(typeCounts[type] || 0) + '</span>' +
      '</label>';
  }).join('');

  typeFiltersEl.addEventListener('change', function (e) {
    const cb = e.target.closest('input[data-type]');
    if (!cb) return;
    if (cb.checked) state.types.add(cb.dataset.type);
    else state.types.delete(cb.dataset.type);
    applyFilters(true);
  });

  document.getElementById('types-all').addEventListener('click', function () {
    state.types = new Set(TYPE_ORDER);
    typeFiltersEl.querySelectorAll('input[data-type]').forEach(function (cb) { cb.checked = true; });
    applyFilters(true);
  });

  function setStatus(status) {
    state.status = status;
    statusFilterEl.querySelectorAll('.seg-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.status === status);
    });
  }
  statusFilterEl.addEventListener('click', function (e) {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    setStatus(btn.dataset.status);
    applyFilters(true);
  });

  reviewToggle.addEventListener('change', function () {
    state.reviewOnly = reviewToggle.checked;
    applyFilters(true);
  });

  // Stats
  const countOk = DATA.filter(function (h) { return h.status_kind === 'ok'; }).length;
  const countBad = DATA.filter(function (h) { return h.status_kind === 'bad'; }).length;
  const countReview = DATA.filter(function (h) { return h.needs_review; }).length;
  const countRecovered = DATA.filter(function (h) { return h.coord_source === 'recovered'; }).length;
  const countApprox = DATA.filter(function (h) { return h.coord_source === 'address_approx'; }).length;

  document.getElementById('stat-total').textContent = fmtNumber(DATA.length);
  document.getElementById('stat-ok').textContent = fmtNumber(countOk);
  document.getElementById('stat-bad').textContent = fmtNumber(countBad);
  document.getElementById('stat-review').textContent = fmtNumber(countReview);
  document.getElementById('brand-count').textContent = fmtNumber(DATA.length);
  document.getElementById('review-count-inline').textContent = '(' + countReview + ')';
  document.getElementById('data-quality-note').textContent =
    'Проверка координат: восстановлено записей — ' + countRecovered +
    ', перенесено к населённому пункту приблизительно — ' + countApprox +
    ', требуют проверки — ' + countReview + '.';

  function fitVisible() {
    const bounds = L.latLngBounds([]);
    let count = 0;
    for (let i = 0; i < items.length; i++) {
      if (matches(items[i].h)) {
        bounds.extend([items[i].h.lat, items[i].h.lng]);
        count++;
      }
    }
    if (!count) return;
    const opts = isMobile()
      ? { paddingTopLeft: [20, Math.min(window.innerHeight * 0.35, 260)], paddingBottomRight: [20, 24] }
      : { paddingTopLeft: [424, 24], paddingBottomRight: [64, 24] };
    map.fitBounds(bounds, opts);
  }

  statReviewBtn.addEventListener('click', function () {
    reviewToggle.checked = !reviewToggle.checked;
    state.reviewOnly = reviewToggle.checked;
    applyFilters(true);
    if (state.reviewOnly) setTimeout(fitVisible, 60);
  });

  // ---------- 2GIS buildings & organizations layer ----------
  function plural(n, one, few, many) {
    const a = Math.abs(Number(n)) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  }

  const buildingTileCache = new Map();
  const buildingPolys = new Map();
  const twogisLayer = L.layerGroup().addTo(map);
  const buildingRenderer = L.canvas({ padding: 0.5 });
  const BUILDING_STYLE = {
    renderer: buildingRenderer, pane: 'overlayPane',
    color: '#0b6bcb', weight: 1, opacity: 0.55, fillColor: '#38bdf8', fillOpacity: 0.05
  };
  const BUILDING_HOVER_STYLE = {
    color: '#075985', weight: 2.2, opacity: 1, fillColor: '#38bdf8', fillOpacity: 0.26
  };
  let twogisManifest = null;
  let twogisManifestPromise = null;
  let twogisManifestError = false;
  let twogisHintMode = '';

  function updateBuildingHint(mode, loadedCount, activeCount) {
    if (!twogisHint) return;
    if (mode) twogisHintMode = mode;
    let text = 'Приблизьте карту до масштаба 16+, чтобы загрузить здания и организации.';
    const m = twogisHintMode;
    if (m === 'off') {
      text = 'Слой зданий выключен.';
    } else if (m === 'zoom') {
      text = 'Приблизьте карту до масштаба 16+, чтобы загрузить здания и организации.';
    } else if (m === 'loading') {
      text = 'Загружаем здания 2ГИС…';
    } else if (m === 'ready' && loadedCount > 0) {
      text = 'На экране ' + fmtNumber(loadedCount) + ' ' + plural(loadedCount, 'здание', 'здания', 'зданий') +
        '. Нажмите на дом — покажем этажность и организации.';
    } else if (m === 'nodata' || (m === 'ready' && activeCount > 0 && loadedCount === 0)) {
      text = 'В этой области данных 2ГИС о зданиях нет.';
    } else if (m === 'error') {
      text = 'Не удалось загрузить данные 2ГИС о зданиях.';
    }
    twogisHint.textContent = text;
  }

  function tileIndexFor(lat, lng, z) {
    const n = Math.pow(2, z);
    const x = Math.floor((lng + 180) / 360 * n);
    const latRad = lat * Math.PI / 180;
    const y = Math.floor((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2 * n);
    return { x: x, y: y };
  }

  function visibleTileKeys(z) {
    const b = map.getBounds().pad(0.12);
    const sw = b.getSouthWest(), ne = b.getNorthEast();
    const a = tileIndexFor(sw.lat, sw.lng, z);
    const c = tileIndexFor(ne.lat, ne.lng, z);
    const keys = [];
    for (let x = a.x; x <= c.x; x++) {
      for (let y = c.y; y <= a.y; y++) keys.push(x + '_' + y);
    }
    return keys;
  }

  function ensureTwogisManifest() {
    if (twogisManifest) return Promise.resolve(twogisManifest);
    if (twogisManifestError) return Promise.reject(new Error('2GIS manifest unavailable'));
    if (twogisManifestPromise) return twogisManifestPromise;
    twogisManifestPromise = fetch('data/2gis/manifest.json').then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.json();
    }).then(function (m) {
      const tileMap = new Map();
      (m.tiles || []).forEach(function (t) { tileMap.set(t.x + '_' + t.y, t); });
      m._tileMap = tileMap;
      twogisManifest = m;
      if (twogisCounts) {
        twogisCounts.textContent = fmtNumber(m.buildings) + ' ' + plural(m.buildings, 'здание', 'здания', 'зданий') +
          ' · ' + fmtNumber(m.organizations) + ' ' + plural(m.organizations, 'организация', 'организации', 'организаций') + ' из базы 2ГИС';
      }
      return m;
    }).catch(function (err) {
      twogisManifestError = true;
      twogisManifestPromise = null;
      throw err;
    });
    return twogisManifestPromise;
  }

  function orgHtml(o) {
    if (!o || !o.length) return '';
    const name = o[0] || 'Без названия';
    const rubrics = String(o[1] || '').split('|').filter(Boolean);
    const comment = o[2] || '';
    const phones = Array.isArray(o[3]) ? o[3] : [];
    const site = o[4] || '';
    const email = o[5] || '';
    const hours = o[6] || '';
    let html = '<div class="bld-org">';
    html += '<div class="bld-org-name">' + esc(name) + '</div>';
    if (rubrics.length) html += '<div class="bld-org-cat">' + esc(rubrics.join(' · ')) + '</div>';
    if (comment) html += '<div class="bld-org-comment">' + esc(comment) + '</div>';
    let meta = '';
    phones.forEach(function (p) {
      const digits = String(p).replace(/[^\d+]/g, '');
      if (digits) meta += '<a href="tel:' + esc(digits) + '">' + esc(p) + '</a>';
    });
    if (site) {
      let href = String(site);
      if (!/^https?:\/\//i.test(href)) href = 'https://' + href;
      const label = String(site).replace(/^https?:\/\//i, '').replace(/\/+$/, '');
      meta += '<a href="' + esc(href) + '" target="_blank" rel="noopener">' + esc(label) + '</a>';
    }
    if (email) meta += '<a href="mailto:' + esc(email) + '">' + esc(email) + '</a>';
    if (hours) meta += '<span class="bld-org-hours">' + esc(hours) + '</span>';
    if (meta) html += '<div class="bld-org-meta">' + meta + '</div>';
    html += '</div>';
    return html;
  }

  function buildingPopupHtml(b) {
    const orgs = Array.isArray(b.o) ? b.o : [];
    const lat = Array.isArray(b.c) ? b.c[0] : Number(b.lat);
    const lng = Array.isArray(b.c) ? b.c[1] : Number(b.lng);
    const coords = fmtCoord(lat) + ', ' + fmtCoord(lng);
    const floorsText = b.f > 0 ? fmtNumber(b.f) + ' ' + plural(b.f, 'этаж', 'этажа', 'этажей') : 'Этажность не указана';
    let badges = '<span class="bld-badge">' + esc(floorsText) + (b.u ? ' + ' + esc(b.u) + ' подз.' : '') + '</span>';
    if (b.p) badges += '<span class="bld-badge purpose">' + esc(b.p) + '</span>';
    let orgsBlock;
    if (orgs.length) {
      orgsBlock = '<div class="bld-orgs-head"><span>Организации</span><span class="bld-orgs-count">' +
        fmtNumber(orgs.length) + ' ' + plural(orgs.length, 'организация', 'организации', 'организаций') + '</span></div>' +
        '<div class="bld-org-list">' + orgs.map(orgHtml).join('') + '</div>';
    } else {
      orgsBlock = '<div class="bld-orgs-head"><span>Организации</span><span class="bld-orgs-count">нет данных</span></div>' +
        '<div class="bld-empty">В базе 2ГИС организаций в этом здании нет</div>';
    }
    return '' +
      '<div class="popup" style="--c:#0b5cad">' +
        '<div class="popup-head">' +
          '<div class="popup-type">2ГИС · Здание</div>' +
          '<h3>' + esc(b.a || 'Адрес не указан') + '</h3>' +
        '</div>' +
        '<div class="popup-body">' +
          '<div class="bld-badges">' + badges + '</div>' +
          orgsBlock +
          '<div class="bld-note">ID здания в 2ГИС: ' + esc(b.i || '—') + ' · Источник: 2ГИС</div>' +
          '<div class="popup-actions">' +
            '<button type="button" class="popup-btn copy-coords" data-coords="' + esc(coords) + '">Скопировать координаты</button>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  function addBuildingPolygon(rec, entry) {
    const g = rec.g;
    if (!Array.isArray(g) || g.length < 6) return;
    const latlngs = [];
    for (let i = 0; i < g.length; i += 2) latlngs.push([g[i + 1], g[i]]);
    const poly = L.polygon(latlngs, Object.assign({}, BUILDING_STYLE));
    poly._twogisEntry = entry;
    poly._twogisId = rec.i;
    poly._twogisHover = false;
    poly._twogisPopupOpen = false;
    poly.bindPopup(function () { return buildingPopupHtml(rec); }, {
      className: 'bld-popup', maxWidth: 360, minWidth: 300, maxHeight: 460,
      autoPanPaddingTopLeft: isMobile() ? [10, 76] : [20, 20],
      autoPanPaddingBottomRight: [16, 20]
    });
    poly.on('mouseover', function () {
      poly._twogisHover = true;
      poly.setStyle(BUILDING_HOVER_STYLE);
    });
    poly.on('mouseout', function () {
      poly._twogisHover = false;
      if (!poly._twogisPopupOpen) poly.setStyle(BUILDING_STYLE);
    });
    poly.on('popupopen', function () {
      poly._twogisPopupOpen = true;
      poly.setStyle(BUILDING_HOVER_STYLE);
    });
    poly.on('popupclose', function () {
      poly._twogisPopupOpen = false;
      if (!poly._twogisHover) poly.setStyle(BUILDING_STYLE);
    });
    entry.group.addLayer(poly);
    buildingPolys.set(rec.i, poly);
  }

  function loadBuildingTile(info) {
    const key = info.x + '_' + info.y;
    let entry = buildingTileCache.get(key);
    if (entry) return entry.promise;
    entry = { key: key, group: L.layerGroup(), ready: false, error: false, count: 0, promise: null };
    buildingTileCache.set(key, entry);
    entry.promise = fetch('data/2gis/' + info.f).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.json();
    }).then(function (data) {
      const its = data.items || [];
      its.forEach(function (rec) { addBuildingPolygon(rec, entry); });
      entry.count = its.length;
      entry.ready = true;
      return entry;
    }).catch(function () {
      entry.error = true;
      entry.ready = true;
      entry.count = 0;
      return entry;
    });
    return entry.promise;
  }

  function syncBuildingsLayer() {
    const z = map.getZoom();
    if (!twogisManifest) {
      if (state.buildingsEnabled && z >= TWOGIS_MIN_ZOOM) {
        updateBuildingHint('loading');
        ensureTwogisManifest().then(function () { syncBuildingsLayer(); }).catch(function () {
          updateBuildingHint(twogisManifestError ? 'error' : '');
        });
      } else {
        updateBuildingHint(state.buildingsEnabled ? 'zoom' : 'off');
      }
      return;
    }
    if (!state.buildingsEnabled) {
      buildingTileCache.forEach(function (entry) {
        if (twogisLayer.hasLayer(entry.group)) twogisLayer.removeLayer(entry.group);
      });
      updateBuildingHint('off');
      return;
    }
    if (z < TWOGIS_MIN_ZOOM) {
      buildingTileCache.forEach(function (entry) {
        if (twogisLayer.hasLayer(entry.group)) twogisLayer.removeLayer(entry.group);
      });
      updateBuildingHint('zoom');
      return;
    }
    const active = new Set();
    visibleTileKeys(twogisManifest.tileZoom).forEach(function (key) {
      if (twogisManifest._tileMap.has(key)) active.add(key);
    });
    buildingTileCache.forEach(function (entry, key) {
      if (entry.ready && !entry.error && active.has(key)) {
        if (!twogisLayer.hasLayer(entry.group)) twogisLayer.addLayer(entry.group);
      } else if (twogisLayer.hasLayer(entry.group)) {
        twogisLayer.removeLayer(entry.group);
      }
    });
    let loading = 0;
    let loadedCount = 0;
    active.forEach(function (key) {
      const info = twogisManifest._tileMap.get(key);
      const entry = buildingTileCache.get(key);
      if (!entry) {
        loading++;
        updateBuildingHint('loading');
        loadBuildingTile(info).then(function () { syncBuildingsLayer(); });
      } else if (!entry.ready) {
        loading++;
      } else if (!entry.error) {
        loadedCount += entry.count;
      }
    });
    if (!active.size) updateBuildingHint('nodata');
    else if (loading) updateBuildingHint('loading');
    else updateBuildingHint(loadedCount > 0 ? 'ready' : 'nodata', loadedCount, active.size);
  }

  function findBuildingPolygon(id) {
    const poly = buildingPolys.get(id);
    if (poly && poly._twogisEntry && twogisLayer.hasLayer(poly._twogisEntry.group)) return poly;
    return null;
  }

  function focusBuilding(b, options) {
    if (!b) return;
    if (!state.buildingsEnabled) {
      state.buildingsEnabled = true;
      if (buildingsToggle) buildingsToggle.checked = true;
    }
    removeGeoMarker();
    const lat = Array.isArray(b.c) ? Number(b.c[0]) : Number(b.lat);
    const lng = Array.isArray(b.c) ? Number(b.c[1]) : Number(b.lng);
    if (!isFinite(lat) || !isFinite(lng)) return;
    map.flyTo([lat, lng], 18, { duration: 0.65 });
    if (!options || !options.keepResults) {
      state.resultsOpen = false;
      renderResults();
    }
    if (isMobile()) setPanelCollapsed(true);
    let opened = false;
    async function open() {
      if (opened) return;
      opened = true;
      syncBuildingsLayer();
      let poly = findBuildingPolygon(b.i);
      for (let i = 0; !poly && i < 20; i++) {
        await new Promise(function (resolve) { setTimeout(resolve, 200); });
        syncBuildingsLayer();
        poly = findBuildingPolygon(b.i);
      }
      if (poly) {
        poly.openPopup();
        return;
      }
      // Fallback if the tile or polygon is unavailable: show the same card at the centroid.
      const marker = L.circleMarker([lat, lng], {
        radius: 8, color: '#075985', weight: 2, fillColor: '#38bdf8', fillOpacity: 0.45
      }).addTo(map);
      marker.bindPopup(function () { return buildingPopupHtml(b); }, {
        className: 'bld-popup', maxWidth: 360, minWidth: 300, maxHeight: 460,
        autoPanPaddingTopLeft: isMobile() ? [10, 76] : [20, 20],
        autoPanPaddingBottomRight: [16, 20]
      }).openPopup();
      marker.on('popupclose', function () { map.removeLayer(marker); });
    }
    map.once('moveend', open);
    setTimeout(open, 1050);
  }

  function initBuildingLayer() {
    if (buildingsToggle) {
      buildingsToggle.checked = true;
      buildingsToggle.addEventListener('change', function () {
        state.buildingsEnabled = buildingsToggle.checked;
        if (!state.buildingsEnabled) map.closePopup();
        syncBuildingsLayer();
        if (state.buildingsEnabled && map.getZoom() < TWOGIS_MIN_ZOOM) {
          showToast('Приблизьте карту до масштаба 16+, чтобы увидеть здания');
        }
      });
    }
    map.on('moveend zoomend', syncBuildingsLayer);
    updateBuildingHint();
    // Manifest is small: load it in background for counts; tiles load only on demand at zoom 16+.
    setTimeout(function () {
      ensureTwogisManifest().then(function () { syncBuildingsLayer(); }).catch(function () {
        updateBuildingHint('error');
      });
    }, 500);
  }

  // ---------- Local search ----------
  function searchLocal(query) {
    const allTokens = norm(query).split(' ').filter(Boolean);
    // Region words are not stored in addresses; street-type words are matched as substrings below.
    const tokens = allTokens.filter(function (t) { return !['курганская', 'область', 'обл', 'россия', 'рф'].includes(t); });
    if (!tokens.length) return [];
    const qJoined = tokens.join(' ');
    const results = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      let ok = true;
      for (let j = 0; j < tokens.length; j++) {
        if (it.hay.indexOf(tokens[j]) === -1) { ok = false; break; }
      }
      if (!ok) continue;
      let score = 0;
      if (it.addr.indexOf(qJoined) !== -1) score += 30;
      if (it.addr.indexOf(tokens[0]) === 0) score += 8;
      const addrTokens = it.addr.split(' ');
      let exact = 0;
      for (let j = 0; j < tokens.length; j++) {
        if (addrTokens.indexOf(tokens[j]) !== -1) exact++;
      }
      score += exact * 4;
      const last = tokens[tokens.length - 1];
      if (/^\d+[а-яa-z]?$/.test(last) && it.addr.indexOf(last) !== -1) score += 6;
      score += Math.max(0, 16 - it.hay.length / 35);
      if (it.h.needs_review) score -= 2;
      results.push({ h: it.h, score: score });
    }
    results.sort(function (a, b) { return b.score - a.score || a.h.id - b.h.id; });
    return results.slice(0, 10).map(function (r) { return r.h; });
  }

  function geoTitle(r) {
    const parts = String(r.display_name || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    return parts.slice(0, 3).join(', ') || 'Адрес';
  }
  function geoSub(r) {
    const parts = String(r.display_name || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    const rest = parts.slice(3).join(', ');
    return (rest ? rest + ' · ' : '') + fmtCoord(r.lat) + ', ' + fmtCoord(r.lon);
  }

  async function searchTwogisBuildings(query) {
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, 7000);
    try {
      const params = new URLSearchParams({
        q: query, type: 'building', region_id: '10', page_size: '5',
        fields: 'items.address,items.geometry.centroid,items.floors,items.full_name,items.purpose_name',
        key: TWOGIS_KEY
      });
      const resp = await fetch(TWOGIS_API + '?' + params.toString(), {
        signal: controller.signal, headers: { 'Accept': 'application/json' }
      });
      if (!resp.ok) return [];
      const data = await resp.json();
      const items = (data && data.result && data.result.items) || [];
      const out = [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it || it.type !== 'building') continue;
        const m = /POINT\(\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*\)/i.exec((it.geometry && it.geometry.centroid) || '');
        if (!m) continue;
        const lng = Number(m[1]), lat = Number(m[2]);
        if (!isInBbox(lat, lng)) continue;
        const f = it.floors && Number(it.floors.ground_count);
        out.push({
          i: String((it.address && it.address.building_id) || ''),
          a: it.full_name || it.address_name || it.name || 'Адрес не указан',
          f: Number.isFinite(f) && f > 0 ? f : 0,
          p: it.purpose_name || '',
          c: [lat, lng]
        });
      }
      return out;
    } catch (e) {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  function renderResults() {
    if (!state.resultsOpen) {
      searchResults.hidden = true;
      searchResults.innerHTML = '';
      return;
    }
    let html = '';
    if (state.buildingResults.length) {
      html += '<div class="result-group-title">Здания 2ГИС — ' + state.buildingResults.length + '</div>';
      state.buildingResults.forEach(function (b, idx) {
        const floors = b.f > 0 ? fmtNumber(b.f) + ' ' + plural(b.f, 'этаж', 'этажа', 'этажей') : 'этажность не указана';
        html += '<button type="button" class="result-item building-result" data-building="' + idx + '">' +
          '<span class="result-icon geo" aria-hidden="true">⌂</span>' +
          '<span class="result-main">' +
            '<span class="result-title">' + esc(b.a) + '</span>' +
            '<span class="result-sub">' + esc(floors) + (b.p ? ' · ' + esc(b.p) : '') + '</span>' +
          '</span>' +
        '</button>';
      });
    }
    if (state.buildingLoading) {
      html += '<div class="result-loading"><span class="spinner"></span>Ищем здание в 2ГИС…</div>';
    }
    if (state.geoResults.length) {
      html += '<div class="result-group-title">Адреса и населённые пункты · OpenStreetMap</div>';
      state.geoResults.forEach(function (r, idx) {
        html += '<button type="button" class="result-item geo-result" data-geo="' + idx + '">' +
          '<span class="result-icon geo" aria-hidden="true">⌖</span>' +
          '<span class="result-main">' +
            '<span class="result-title">' + esc(geoTitle(r)) + '</span>' +
            '<span class="result-sub">' + esc(geoSub(r)) + '</span>' +
          '</span>' +
        '</button>';
      });
    }
    if (state.geoLoading) {
      html += '<div class="result-loading"><span class="spinner"></span>Ищем адрес в OpenStreetMap…</div>';
    }
    if (state.localResults.length) {
      html += '<div class="result-group-title">Гидранты и объекты в базе — ' + state.localResults.length + '</div>';
      state.localResults.forEach(function (h) {
        const t = TYPES[h.type] || TYPES.other;
        const statusText = h.status_kind === 'bad' ? ' · неисправен' : '';
        const reviewText = h.needs_review ? ' · требует проверки' : '';
        html += '<button type="button" class="result-item local-result" data-id="' + h.id + '">' +
          '<span class="result-icon" style="--c:' + t.color + '" aria-hidden="true">' + esc(t.letter) + '</span>' +
          '<span class="result-main">' +
            '<span class="result-title">' + esc(h.title || 'Без названия') + (h.address ? ' — ' + esc(h.address) : '') + '</span>' +
            '<span class="result-sub">' + esc(t.label) + ' · № ' + h.id + statusText + reviewText + '</span>' +
          '</span>' +
        '</button>';
      });
    }
    if (!state.buildingResults.length && !state.buildingLoading && !state.geoResults.length && !state.geoLoading && !state.localResults.length) {
      if (state.searchMode === 'searched') {
        html = '<div class="result-empty">Ничего не найдено. Уточните населённый пункт, улицу и номер дома или название объекта.</div>';
      } else {
        html = '<div class="result-empty">Совпадений в базе нет. Нажмите Enter или «Найти», чтобы найти адрес на карте через OpenStreetMap.</div>';
      }
    }
    searchResults.innerHTML = html;
    searchResults.hidden = false;
  }

  searchResults.addEventListener('click', function (e) {
    const bldBtn = e.target.closest('.building-result');
    if (bldBtn) {
      const b = state.buildingResults[Number(bldBtn.dataset.building)];
      if (b) {
        searchInput.value = b.a || '';
        searchClear.hidden = !searchInput.value;
        focusBuilding(b);
      }
      return;
    }
    const geoBtn = e.target.closest('.geo-result');
    if (geoBtn) {
      const r = state.geoResults[Number(geoBtn.dataset.geo)];
      if (r) selectGeoResult(r, { close: true });
      return;
    }
    const localBtn = e.target.closest('.local-result');
    if (localBtn) {
      const h = DATA.find(function (x) { return x.id === Number(localBtn.dataset.id); });
      if (h) {
        searchInput.value = h.address || h.title || '';
        searchClear.hidden = !searchInput.value;
        focusHydrant(h, { closeResults: true });
      }
    }
  });

  // ---------- Geocoding (server proxy -> direct Nominatim fallback) ----------
  async function geocode(query) {
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, 9000);
    try {
      let data = null;
      const isStaticHost = /\.github\.io$/i.test(location.hostname) || /\.netlify\.app$/i.test(location.hostname) || /\.vercel\.app$/i.test(location.hostname) || /\.pages\.dev$/i.test(location.hostname);
      try {
        // On static hosting there is no server.py proxy — go straight to Nominatim.
        if (!isStaticHost) {
          const resp = await fetch('api/geocode?q=' + encodeURIComponent(query), {
            signal: controller.signal, headers: { 'Accept': 'application/json' }
          });
          if (resp.ok) {
            const ct = resp.headers.get('content-type') || '';
            if (ct.indexOf('json') !== -1) data = await resp.json();
          }
        }
      } catch (e) { data = null; }
      if (!Array.isArray(data)) {
        // Fallback for static hosting without server.py
        const params = new URLSearchParams({
          q: query, format: 'json', limit: '6', addressdetails: '1',
          countrycodes: 'ru', viewbox: '61.95,56.85,68.73,54.18', bounded: '1', 'accept-language': 'ru'
        });
        const resp2 = await fetch('https://nominatim.openstreetmap.org/search?' + params.toString(), {
          signal: controller.signal, headers: { 'Accept': 'application/json' }
        });
        if (resp2.ok) data = await resp2.json();
      }
      if (!Array.isArray(data)) return [];
      const seen = new Set();
      const out = [];
      for (let i = 0; i < data.length; i++) {
        const r = data[i];
        const lat = Number(r.lat), lon = Number(r.lon);
        if (!isInBbox(lat, lon)) continue;
        const key = String(r.display_name || '') + '|' + lat.toFixed(6) + '|' + lon.toFixed(6);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ display_name: String(r.display_name || ''), lat: lat, lon: lon, type: String(r.type || ''), category: String(r.category || '') });
        if (out.length >= 6) break;
      }
      return out;
    } catch (e) {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  function removeGeoMarker() {
    if (state.geoMarker) {
      map.removeLayer(state.geoMarker);
      state.geoMarker = null;
    }
  }

  function geoZoom(type) {
    const t = String(type || '').toLowerCase();
    if (['city', 'administrative', 'county', 'state', 'region'].indexOf(t) !== -1) return 11;
    if (['town'].indexOf(t) !== -1) return 13;
    if (['village', 'hamlet', 'locality', 'suburb', 'isolated_dwelling'].indexOf(t) !== -1) return 15;
    if (['road', 'street', 'residential', 'neighbourhood', 'quarter', 'pedestrian'].indexOf(t) !== -1) return 17;
    return 18;
  }

  function geoPopupHtml(r, lat, lng) {
    const coords = fmtCoord(lat) + ', ' + fmtCoord(lng);
    return '' +
      '<div class="popup" style="--c:#2563eb">' +
        '<div class="popup-head">' +
          '<div class="popup-type popup-geo-label">Найдено по адресу · OpenStreetMap</div>' +
          '<h3>' + esc(geoTitle(r)) + '</h3>' +
        '</div>' +
        '<div class="popup-body">' +
          '<p class="popup-address">' + esc(r.display_name) + '</p>' +
          '<dl class="popup-meta">' +
            '<dt>Координаты</dt><dd>' + coords + '</dd>' +
          '</dl>' +
          '<div class="popup-actions">' +
            '<button type="button" class="popup-btn copy-coords" data-coords="' + coords + '">Скопировать координаты</button>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  function geoPinIcon() {
    return L.divIcon({
      className: 'geo-div',
      html: '<div class="geo-pin"><svg viewBox="0 0 32 42" width="32" height="42" xmlns="http://www.w3.org/2000/svg"><path d="M16 1C8.3 1 2 7.2 2 14.8 2 24.8 16 41 16 41s14-16.2 14-26.2C30 7.2 23.7 1 16 1Z" fill="#2563eb" stroke="#fff" stroke-width="2.2"/><circle cx="16" cy="15" r="5.2" fill="#fff"/></svg></div>',
      iconSize: [32, 42],
      iconAnchor: [16, 40],
      popupAnchor: [0, -36]
    });
  }

  function selectGeoResult(r, options) {
    if (!r) return;
    const lat = Number(r.lat), lng = Number(r.lon);
    if (!isFinite(lat) || !isFinite(lng)) return;
    removeGeoMarker();
    const marker = L.marker([lat, lng], {
      icon: geoPinIcon(),
      zIndexOffset: 2000,
      title: 'Найденный адрес'
    }).addTo(map);
    marker.bindPopup(geoPopupHtml(r, lat, lng), { maxWidth: 320, minWidth: 260 });
    state.geoMarker = marker;
    const zoom = geoZoom(r.type);
    map.flyTo([lat, lng], zoom, { duration: 0.65 });
    let opened = false;
    function openPopup() {
      if (opened || state.geoMarker !== marker) return;
      opened = true;
      marker.openPopup();
    }
    map.once('moveend', openPopup);
    setTimeout(openPopup, 950);
    if (!options || options.close !== false) {
      state.resultsOpen = false;
      renderResults();
    }
    if (isMobile()) setPanelCollapsed(true);
  }

  // ---------- Focus hydrant ----------
  function ensureVisible(h) {
    let changed = false;
    if (!state.types.has(h.type)) {
      state.types.add(h.type);
      const cb = typeFiltersEl.querySelector('input[data-type="' + h.type + '"]');
      if (cb) cb.checked = true;
      changed = true;
    }
    if (state.status !== 'all' && state.status !== h.status_kind) {
      setStatus('all');
      changed = true;
    }
    if (state.reviewOnly && !h.needs_review) {
      state.reviewOnly = false;
      reviewToggle.checked = false;
      changed = true;
    }
    if (changed) applyFilters(false);
  }

  function focusHydrant(h, options) {
    if (!h) return;
    ensureVisible(h);
    removeGeoMarker();
    const marker = markersById.get(h.id);
    if (!marker) return;
    const targetZoom = 18;
    map.flyTo([h.lat, h.lng], targetZoom, { duration: 0.65 });
    let opened = false;
    function showPopup() {
      if (opened) return;
      opened = true;
      clusterGroup.zoomToShowLayer(marker, function () {
        marker.openPopup();
      });
    }
    map.once('moveend', showPopup);
    setTimeout(showPopup, 950);
    if (!options || options.closeResults !== false) {
      state.resultsOpen = false;
      renderResults();
    }
    if (isMobile()) setPanelCollapsed(true);
  }

  // ---------- Search actions ----------
  function closeResults() {
    onInput.cancel();
    state.searchSeq++;
    state.resultsOpen = false;
    state.geoLoading = false;
    state.geoResults = [];
    state.buildingLoading = false;
    state.buildingResults = [];
    state.searchMode = 'idle';
    renderResults();
  }

  async function runSearch() {
    onInput.cancel();
    const q = searchInput.value.trim();
    if (q.length < 2) {
      searchInput.focus();
      return;
    }
    const seq = ++state.searchSeq;
    state.resultsOpen = true;
    state.searchMode = 'searching';
    state.localResults = searchLocal(q);
    state.geoResults = [];
    state.buildingResults = [];
    state.geoLoading = true;
    state.buildingLoading = true;
    renderResults();

    const results = await Promise.all([geocode(q), searchTwogisBuildings(q)]);
    if (seq !== state.searchSeq) return;
    const geo = results[0] || [];
    const twogis = results[1] || [];
    state.geoLoading = false;
    state.buildingLoading = false;
    state.searchMode = 'searched';
    state.geoResults = geo;
    state.buildingResults = twogis;
    renderResults();

    if (twogis.length) {
      focusBuilding(twogis[0], { keepResults: true });
      if (isMobile()) setPanelCollapsed(true);
    } else if (geo.length) {
      selectGeoResult(geo[0], { close: false });
      if (isMobile()) setPanelCollapsed(true);
    } else if (state.localResults.length) {
      focusHydrant(state.localResults[0], { closeResults: false });
      if (isMobile()) setPanelCollapsed(true);
    } else {
      showToast('Ничего не найдено — проверьте адрес или название объекта');
    }
  }

  const onInput = debounce(function () {
    const q = searchInput.value.trim();
    searchClear.hidden = !q;
    state.searchSeq++;
    state.geoLoading = false;
    state.geoResults = [];
    state.buildingLoading = false;
    state.buildingResults = [];
    state.searchMode = 'typing';
    state.localResults = q.length >= 2 ? searchLocal(q) : [];
    state.resultsOpen = q.length >= 2;
    renderResults();
  }, 140);

  searchInput.addEventListener('input', onInput);
  searchInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      runSearch();
    } else if (e.key === 'Escape') {
      closeResults();
    }
  });
  searchInput.addEventListener('focus', function () {
    const q = searchInput.value.trim();
    if (q.length >= 2 && !state.resultsOpen) {
      state.buildingLoading = false;
      state.buildingResults = [];
      state.geoLoading = false;
      state.geoResults = [];
      state.searchMode = 'typing';
      state.localResults = searchLocal(q);
      state.resultsOpen = true;
      renderResults();
    }
  });
  searchBtn.addEventListener('click', function () { runSearch(); });
  searchClear.addEventListener('click', function () {
    searchInput.value = '';
    searchClear.hidden = true;
    closeResults();
    removeGeoMarker();
    searchInput.focus();
  });

  document.querySelectorAll('.example-chip').forEach(function (chip) {
    chip.addEventListener('click', function () {
      searchInput.value = chip.dataset.q || '';
      searchClear.hidden = !searchInput.value;
      runSearch();
    });
  });

  // ---------- Panel toggle ----------
  function setPanelCollapsed(collapsed) {
    panel.classList.toggle('collapsed', collapsed);
    panelToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    panelToggle.setAttribute('aria-label', collapsed ? 'Развернуть панель' : 'Свернуть панель');
  }
  panelToggle.addEventListener('click', function () {
    setPanelCollapsed(!panel.classList.contains('collapsed'));
  });

  // ---------- Copy coordinates ----------
  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () {
        return fallbackCopy(text);
      });
    }
    return Promise.resolve(fallbackCopy(text));
  }
  document.addEventListener('click', function (e) {
    const btn = e.target.closest ? e.target.closest('.copy-coords') : null;
    if (!btn) return;
    const text = btn.getAttribute('data-coords') || '';
    copyText(text).then(function (ok) {
      showToast(ok ? 'Координаты скопированы: ' + text : 'Не удалось скопировать координаты');
    });
  });

  // ---------- Initial render ----------
  applyFilters(false);
  initBuildingLayer();
  // On narrow screens start with a compact header so the whole region is visible;
  // tapping the chevron opens search and filters.
  if (isMobile()) setPanelCollapsed(true);
  // Give Leaflet a moment to settle, then refresh size after fonts/layout.
  setTimeout(function () { map.invalidateSize(); }, 300);
})();
