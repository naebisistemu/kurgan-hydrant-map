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
  const TWOGIS_GEOCODE_API = 'https://catalog.api.2gis.com/3.0/items/geocode';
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
  const topbar = document.getElementById('topbar');
  const panel = document.getElementById('panel');
  const panelToggle = document.getElementById('panel-toggle');
  const panelTitle = document.getElementById('panel-title');
  const navTabs = Array.prototype.slice.call(document.querySelectorAll('.nav-tab'));
  const panelSections = Array.prototype.slice.call(document.querySelectorAll('.panel-section'));
  const SECTION_TITLES = { search: 'Поиск', route: 'Построение маршрута', hydrants: 'НППВ (гидранты)' };
  function syncTopbarHeight() {
    if (!topbar) return;
    const h = Math.round(topbar.getBoundingClientRect().height);
    if (h > 0) document.documentElement.style.setProperty('--topbar-h', h + 'px');
  }
  syncTopbarHeight();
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

  function isPhotoKey(key) {
    return /фото|photo|изображен|image|снимок/i.test(String(key || ''));
  }
  function isUrlLike(value) {
    return /^(https?:\/\/|data\/|\/)/i.test(String(value || '').trim());
  }
  function linkifyEscaped(text) {
    return esc(text).replace(/(https?:\/\/[^\s<]+)/g, function (url) {
      const clean = url.replace(/[.,;:!?)]+$/, '');
      const tail = url.slice(clean.length);
      return '<a href="' + clean + '" target="_blank" rel="noopener">' + clean + '</a>' + tail;
    });
  }
  function hydrantPhotos(h) {
    const out = [];
    const push = function (src) {
      const s = String(src == null ? '' : src).trim();
      if (s && out.indexOf(s) === -1 && (isUrlLike(s) || /^[\w./-]+\.(jpg|jpeg|png|webp|gif|avif)(\?.*)?$/i.test(s))) out.push(s);
    };
    if (Array.isArray(h.photos)) h.photos.forEach(push);
    if (h.extra && typeof h.extra === 'object') {
      Object.keys(h.extra).forEach(function (key) {
        if (!isPhotoKey(key)) return;
        const val = h.extra[key];
        if (Array.isArray(val)) val.forEach(push);
        else if (typeof val === 'string') val.split(/[\s,;]+/).forEach(push);
      });
    }
    return out;
  }
  function extraInfoHtml(h) {
    if (!h.extra || typeof h.extra !== 'object') return '';
    const keys = Object.keys(h.extra).filter(function (key) {
      const val = h.extra[key];
      if (val == null || val === '') return false;
      // Photo URLs are rendered in the photo gallery instead of the text table.
      if (isPhotoKey(key) && !Array.isArray(val) && (isUrlLike(val) || /\.(jpg|jpeg|png|webp|gif|avif)(\?.*)?$/i.test(String(val).trim()))) return false;
      return true;
    });
    if (!keys.length) return '';
    let rows = '';
    keys.forEach(function (key) {
      let val = h.extra[key];
      if (Array.isArray(val)) val = val.join(', ');
      const text = String(val);
      const isLink = /^https?:\/\//i.test(text.trim()) || (isUrlLike(text.trim()) && /^[\w./-]+\.(jpg|jpeg|png|webp|gif|avif|pdf)(\?.*)?$/i.test(text.trim()));
      let rendered;
      if (isLink) {
        const href = /^https?:\/\//i.test(text.trim()) ? text.trim() : text.trim();
        rendered = '<a class="popup-link" href="' + esc(href) + '" target="_blank" rel="noopener">' + esc(text.trim()) + '</a>';
      } else if (/^mailto:|^tel:/i.test(text.trim())) {
        rendered = '<a class="popup-link" href="' + esc(text.trim()) + '">' + esc(text.replace(/^mailto:|^tel:/i, '').trim()) + '</a>';
      } else {
        rendered = linkifyEscaped(text).replace(/\n/g, '<br>');
      }
      rows += '<dt>' + esc(key) + '</dt><dd class="plain">' + rendered + '</dd>';
    });
    return '<div class="popup-section-title">Дополнительная информация</div>' +
      '<dl class="popup-meta popup-extra">' + rows + '</dl>';
  }
  function extraPhotosHtml(h) {
    const photos = hydrantPhotos(h);
    if (!photos.length) return '';
    let thumbs = '';
    photos.forEach(function (src, idx) {
      thumbs += '<button type="button" class="popup-photo" data-photo-src="' + esc(src) + '" data-photo-caption="' +
        esc((h.title || 'Объект') + ' · № ' + h.id + (h.address ? ' · ' + h.address : '')) +
        '" aria-label="Открыть фотографию ' + (idx + 1) + '">' +
        '<img src="' + esc(src) + '" alt="Фото объекта № ' + esc(h.id) + '" loading="lazy"></button>';
    });
    return '<div class="popup-section-title">Фотографии</div>' +
      '<div class="popup-photos">' + thumbs + '</div>';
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
          '<div class="popup-section-title">Характеристики объекта</div>' +
          '<dl class="popup-meta">' +
            '<dt>Тип</dt><dd class="plain">' + esc(h.type_label || t.label) + '</dd>' +
            '<dt>Состояние</dt><dd class="plain">' + esc(h.status || 'не указан') + '</dd>' +
            '<dt>Координаты</dt><dd>' + coords + '</dd>' +
            '<dt>ID в базе</dt><dd>№ ' + h.id + '</dd>' +
          '</dl>' +
          extraInfoHtml(h) +
          extraPhotosHtml(h) +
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
    orgResults: [],
    orgTotal: 0,
    orgHasMore: false,
    orgLoading: false,
    buildingsEnabled: true,
    section: 'search'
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
    const floorsText = b.f > 0
      ? fmtNumber(b.f) + ' ' + plural(b.f, 'этаж', 'этажа', 'этажей')
      : 'нет данных';
    const underText = b.u ? ' + ' + fmtNumber(b.u) + ' ' + plural(b.u, 'подземный', 'подземных', 'подземных') + ' ' + plural(b.u, 'этаж', 'этажа', 'этажей') : '';
    const orgsCountText = orgs.length
      ? fmtNumber(orgs.length) + ' ' + plural(orgs.length, 'организация', 'организации', 'организаций')
      : 'нет';
    const propsBlock = '<div class="popup-section-title">Характеристики здания</div>' +
      '<div class="bld-props">' +
        '<div class="bld-prop bld-prop-floor"><span>Этажность</span><strong' + (b.f > 0 ? '' : ' class="unknown"') + '>' + esc(floorsText) + esc(underText) + '</strong></div>' +
        '<div class="bld-prop"><span>Назначение</span><strong>' + esc(b.p || 'не указано') + '</strong></div>' +
        '<div class="bld-prop"><span>Организаций</span><strong>' + esc(orgsCountText) + '</strong></div>' +
      '</div>' +
      (b.f > 0 ? '' : '<div class="bld-no-floor">В базе 2ГИС для этого объекта этажность не указана (обычно это нежилые объекты, гаражи, сооружения или площадки).</div>');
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
          propsBlock +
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

  function highlightPopupOrg(orgName) {
    if (!orgName) return;
    setTimeout(function () {
      const items = document.querySelectorAll('.bld-popup .bld-org');
      for (let i = 0; i < items.length; i++) {
        const el = items[i];
        const nm = el.querySelector('.bld-org-name');
        if (nm && nm.textContent.trim() === String(orgName).trim()) {
          el.classList.add('highlight');
          const list = el.closest('.bld-org-list');
          if (list) {
            const er = el.getBoundingClientRect(), lr = list.getBoundingClientRect();
            if (er.top < lr.top || er.bottom > lr.bottom) list.scrollTop += (er.top - lr.top) - 8;
          }
          break;
        }
      }
    }, 160);
  }

  function focusOrganization(o) {
    if (!o) return;
    const fallbackOrg = [o.name || 'Без названия', (o.rubrics || []).join('|'), o.comment || ''];
    focusBuilding({
      i: o.buildingId,
      a: o.address || 'Адрес не указан',
      f: 0,
      p: '',
      c: [o.lat, o.lng],
      o: [fallbackOrg]
    }, { keepResults: false, orgName: o.name });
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
        if (options && options.orgName) highlightPopupOrg(options.orgName);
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
      if (options && options.orgName) highlightPopupOrg(options.orgName);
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

  // ---------- Route builder (A -> B, distance in km) ----------
  const routeAInput = document.getElementById('route-a');
  const routeBInput = document.getElementById('route-b');
  const routePickA = document.getElementById('route-pick-a');
  const routePickB = document.getElementById('route-pick-b');
  const routeBuildBtn = document.getElementById('route-build');
  const routeClearBtn = document.getElementById('route-clear');
  const routeResultEl = document.getElementById('route-result');
  const routePane = map.createPane('routePane');
  routePane.style.zIndex = '450';
  const routePathLayer = L.layerGroup().addTo(map);
  map.attributionControl.addAttribution('Маршруты: OSRM');
  let routeA = null;
  let routeB = null;
  let routePickMode = null;
  let routeSeq = 0;
  let routeLabel = null;
  let lastReverseAt = 0;
  const routePoints = { a: null, b: null };

  function parseCoords(text) {
    const m = String(text || '').trim().match(/^(-?\d+(?:[.,]\d+)?)\s*[,; ]\s*(-?\d+(?:[.,]\d+)?)$/);
    if (!m) return null;
    const a = parseFloat(m[1].replace(',', '.'));
    const b = parseFloat(m[2].replace(',', '.'));
    // Map is restricted to Kurgan Oblast: lat 54.18..56.85, lng 61.95..68.73.
    if (a >= BBOX.minLat && a <= BBOX.maxLat && b >= BBOX.minLng && b <= BBOX.maxLng) return { lat: a, lng: b };
    if (b >= BBOX.minLat && b <= BBOX.maxLat && a >= BBOX.minLng && a <= BBOX.maxLng) return { lat: b, lng: a };
    return null;
  }

  function fmtPoint(p) {
    return fmtCoord(p.lat) + ', ' + fmtCoord(p.lng);
  }

  function routePinIcon(letter, cls) {
    return L.divIcon({
      className: 'route-div-icon',
      html: '<div class="route-pin ' + cls + '">' + letter + '</div>',
      iconSize: [28, 28],
      iconAnchor: [14, 14]
    });
  }

  function setRouteMarker(key, p) {
    if (routePoints[key]) map.removeLayer(routePoints[key]);
    routePoints[key] = L.marker([p.lat, p.lng], {
      icon: routePinIcon(key === 'a' ? 'А' : 'Б', key),
      zIndexOffset: 1800,
      interactive: false,
      keyboard: false
    }).addTo(map);
  }

  function removeRouteMarker(key) {
    if (routePoints[key]) {
      map.removeLayer(routePoints[key]);
      routePoints[key] = null;
    }
  }

  function clearRoutePath() {
    routePathLayer.clearLayers();
    if (routeLabel) {
      map.removeLayer(routeLabel);
      routeLabel = null;
    }
  }

  function hideRouteResult() {
    routeResultEl.hidden = true;
    routeResultEl.innerHTML = '';
    routeResultEl.className = 'route-result';
  }

  function showRouteError(message) {
    routeResultEl.className = 'route-result error';
    routeResultEl.innerHTML = '<strong>Не удалось построить маршрут</strong><span class="route-meta">' + esc(message) + '</span>';
    routeResultEl.hidden = false;
  }

  function updatePickButtons() {
    routePickA.classList.toggle('active', routePickMode === 'a');
    routePickB.classList.toggle('active', routePickMode === 'b');
    map.getContainer().classList.toggle('picking-route', !!routePickMode);
  }

  function setPickMode(mode) {
    routePickMode = routePickMode === mode ? null : mode;
    updatePickButtons();
    if (routePickMode) {
      showToast(routePickMode === 'a' ? 'Кликните на карту — точка А (откуда)' : 'Кликните на карту — точка Б (куда)');
    }
  }

  // Address normalization for the route builder:
  // - Kurgan city is the default context: "улица Томина 12", "2 микрорайон 20" work without "Курган".
  // - For settlements of the oblast the resolved label is "район, село, улица, дом".
  const STREET_WORDS = ['улица', 'ул', 'проспект', 'пр', 'пр-т', 'переулок', 'пер', 'бульвар', 'б-р', 'шоссе',
    'микрорайон', 'мкр', 'м-н', 'площадь', 'пл', 'набережная', 'тракт', 'аллея', 'проезд', 'тупик', 'квартал', 'линия'];

  function cleanAdm(value) {
    return String(value == null ? '' : value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function admName(adm, type) {
    const list = Array.isArray(adm) ? adm : [];
    for (let i = 0; i < list.length; i++) {
      if (list[i] && list[i].type === type && list[i].name) return cleanAdm(list[i].name);
    }
    return '';
  }
  function stripSettlementPrefix(name) {
    const s = cleanAdm(name);
    const m = s.match(/^(?:с|село|д|деревня|п|посёлок|поселок|рп|р\.п\.|пгт|г|город|ст-ца|станица|х|хутор|аул)\.?\s+(.+)$/i);
    return m ? cleanAdm(m[1]) : s;
  }
  function normalizeSettlementName(raw, fallbackType) {
    const s = cleanAdm(raw);
    if (!s) return '';
    const m = s.match(/^(с|село|д|деревня|п|посёлок|поселок|рп|р\.п\.|пгт|г|город|ст-ца|станица|х|хутор|аул)\.?\s+(.+)$/i);
    if (m) {
      const map = {
        'с': 'село', 'село': 'село', 'д': 'деревня', 'деревня': 'деревня',
        'п': 'посёлок', 'поселок': 'посёлок', 'посёлок': 'посёлок',
        'рп': 'рабочий посёлок', 'р.п.': 'рабочий посёлок', 'пгт': 'посёлок городского типа',
        'г': 'город', 'город': 'город', 'ст-ца': 'станица', 'станица': 'станица',
        'х': 'хутор', 'хутор': 'хутор', 'аул': 'аул'
      };
      const key = m[1].toLowerCase();
      return (map[key] || key) + ' ' + cleanAdm(m[2]);
    }
    if (fallbackType === 'village') return 'село ' + s;
    if (fallbackType === 'hamlet') return 'посёлок ' + s;
    if (fallbackType === 'town' || fallbackType === 'city') return 'город ' + s;
    if (fallbackType === 'settlement') return 'село ' + s;
    return s;
  }
  function normalizeDistrictName(raw) {
    let s = cleanAdm(raw);
    if (!s) return '';
    s = s.replace(/\s+муниципальный\s+округ$/i, ' район');
    s = s.replace(/\s+городской\s+округ$/i, ' район');
    return s;
  }
  function isKurganAdm(adm) {
    const city = admName(adm, 'city');
    if (city && norm(city) === 'курган') return true;
    const da = admName(adm, 'district_area');
    return /курган\s+городской\s+округ/i.test(da) || norm(da) === 'курган';
  }
  function format2GisAddress(it) {
    const adm = (it && it.adm_div) || [];
    const addressName = cleanAdm((it && (it.address_name || it.name)) || '');
    const fullName = cleanAdm((it && it.full_name) || '');
    if (isKurganAdm(adm)) {
      let street = addressName;
      if (!street && fullName) street = fullName.replace(/^Курган\s*,\s*/i, '');
      return street || 'Курган';
    }
    const district = normalizeDistrictName(admName(adm, 'district_area'));
    let settlementRaw = '';
    let fallbackType = '';
    const variants = [['settlement', 'settlement'], ['village', 'village'], ['town', 'town'], ['hamlet', 'hamlet'], ['city', 'city']];
    for (let i = 0; i < variants.length; i++) {
      const val = admName(adm, variants[i][0]);
      if (val && norm(val) !== 'курган') {
        settlementRaw = val;
        fallbackType = variants[i][1];
        break;
      }
    }
    const settlement = normalizeSettlementName(settlementRaw, fallbackType);
    let street = addressName;
    if (!street && fullName) {
      const parts = fullName.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      if (parts.length > 1) street = parts.slice(1).join(', ');
    }
    return [district, settlement, street].filter(Boolean).join(', ');
  }
  function formatNominatimAddress(a, lat, lng) {
    if (!a || typeof a !== 'object') return '';
    const cityName = cleanAdm(a.city || '');
    const road = cleanAdm(a.road || '');
    const house = cleanAdm(a.house_number || '');
    const street = [road, house].filter(Boolean).join(', ');
    if (norm(cityName) === 'курган') {
      return street || ('Курган · ' + fmtPoint({ lat: lat, lng: lng }));
    }
    const county = cleanAdm(a.county || a.city_district || a.district || '');
    const district = normalizeDistrictName(county);
    let settlementRaw = '';
    let fallbackType = '';
    if (a.village) { settlementRaw = a.village; fallbackType = 'village'; }
    else if (a.town) { settlementRaw = a.town; fallbackType = 'town'; }
    else if (a.hamlet) { settlementRaw = a.hamlet; fallbackType = 'hamlet'; }
    else if (a.city) { settlementRaw = a.city; fallbackType = 'city'; }
    else if (a.municipality) { settlementRaw = a.municipality; fallbackType = 'settlement'; }
    const settlement = normalizeSettlementName(settlementRaw, fallbackType);
    const parts = [district, settlement, street].filter(Boolean);
    if (!parts.length) return '';
    let label = parts.join(', ');
    if (!street) label += ' · ' + fmtPoint({ lat: lat, lng: lng });
    return label;
  }
  function isKurganNominatim(r) {
    return !!(r && r.address && norm(r.address.city || '') === 'курган');
  }
  function routePointFromNominatim(r) {
    if (!r) return null;
    const lat = Number(r.lat), lng = Number(r.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    const label = formatNominatimAddress(r.address, lat, lng) || geoTitle(r);
    return { lat: lat, lng: lng, label: label };
  }
  function candidateNameInQuery(candidate, qNorm) {
    const adm = candidate.adm_div || [];
    const names = [];
    ['city', 'settlement', 'village', 'town', 'hamlet', 'district_area'].forEach(function (t) {
      const n = admName(adm, t);
      if (n) {
        names.push(n);
        names.push(stripSettlementPrefix(n));
      }
    });
    for (let i = 0; i < names.length; i++) {
      const nn = norm(names[i]);
      if (nn && nn.length >= 3 && qNorm.indexOf(nn) !== -1) return true;
    }
    return false;
  }
  function hasExplicitPlacePrefix(query) {
    const raw = String(query || '').trim();
    if (!raw) return false;
    const words = norm(raw).split(' ').filter(Boolean);
    if (!words.length) return false;
    const first = words[0];
    if (STREET_WORDS.indexOf(first) !== -1 || /^\d/.test(first)) return false;
    if (/[,;]/.test(raw)) return true;
    for (let i = 1; i < words.length; i++) {
      if (STREET_WORDS.indexOf(words[i]) !== -1) return true;
    }
    const nonStreet = words.filter(function (w) { return STREET_WORDS.indexOf(w) === -1 && !/^\d/.test(w); });
    const hasNumber = words.some(function (w) { return /^\d/.test(w); });
    return nonStreet.length >= 2 && hasNumber;
  }

  function pickMatchingAddressPart(label, query) {
    if (!label || label.indexOf('/') === -1) return label;
    const qWords = norm(query).split(' ').filter(function (w) {
      return w.length >= 3 && !/^\d+$/.test(w) && STREET_WORDS.indexOf(w) === -1;
    });
    if (!qWords.length) return label;
    const parts = label.split('/').map(function (s) { return s.trim(); }).filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const pWords = norm(parts[i]).split(' ');
      for (let j = 0; j < pWords.length; j++) {
        if (qWords.indexOf(pWords[j]) !== -1) return parts[i];
      }
    }
    return label;
  }

  async function searchTwogisGeocode(query) {
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, 7000);
    try {
      const params = new URLSearchParams({
        q: query, region_id: '10',
        fields: 'items.point,items.address,items.full_name,items.address_name,items.adm_div,items.name',
        key: TWOGIS_KEY
      });
      const resp = await fetch(TWOGIS_GEOCODE_API + '?' + params.toString(), {
        signal: controller.signal, headers: { 'Accept': 'application/json' }
      });
      if (!resp.ok) return [];
      const data = await resp.json();
      const items = (data && data.result && data.result.items) || [];
      const out = [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it) continue;
        const pt = it.point || {};
        const lat = Number(pt.lat), lng = Number(pt.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || !isInBbox(lat, lng)) continue;
        const adm = Array.isArray(it.adm_div) ? it.adm_div : [];
        let inRegion = true;
        adm.forEach(function (x) {
          if (x && x.type === 'region' && x.name && !/Курганская\s+область/i.test(x.name)) inRegion = false;
        });
        if (!inRegion) continue;
        out.push({
          lat: lat, lng: lng, label: pickMatchingAddressPart(format2GisAddress(it), query),
          adm_div: adm, isKurgan: isKurganAdm(adm)
        });
      }
      return out;
    } catch (e) {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  async function reverseGeocodeTwogis(lat, lng) {
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, 6000);
    try {
      const params = new URLSearchParams({
        lat: String(lat), lon: String(lng), region_id: '10', type: 'building',
        fields: 'items.point,items.full_name,items.address,items.address_name,items.adm_div,items.name',
        key: TWOGIS_KEY
      });
      const resp = await fetch(TWOGIS_GEOCODE_API + '?' + params.toString(), {
        signal: controller.signal, headers: { 'Accept': 'application/json' }
      });
      if (!resp.ok) return '';
      const data = await resp.json();
      const items = (data && data.result && data.result.items) || [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it) continue;
        const adm = Array.isArray(it.adm_div) ? it.adm_div : [];
        const region = admName(adm, 'region');
        if (region && !/Курганская\s+область/i.test(region)) continue;
        const label = format2GisAddress(it);
        if (label) return label;
      }
      return '';
    } catch (e) {
      return '';
    } finally {
      clearTimeout(timer);
    }
  }

  function reverseGeocode(lat, lng) {
    return new Promise(function (resolve) {
      reverseGeocodeTwogis(lat, lng).then(function (twogisLabel) {
        if (twogisLabel) { resolve(twogisLabel); return; }
        const wait = Math.max(0, 1100 - (Date.now() - lastReverseAt));
        setTimeout(function () {
          lastReverseAt = Date.now();
          const ctrl = new AbortController();
          const timer = setTimeout(function () { ctrl.abort(); }, 8000);
          const params = new URLSearchParams({
            format: 'jsonv2', lat: String(lat), lon: String(lng), zoom: '18',
            addressdetails: '1', 'accept-language': 'ru'
          });
          fetch('https://nominatim.openstreetmap.org/reverse?' + params.toString(), {
            signal: ctrl.signal, headers: { 'Accept': 'application/json' }
          }).then(function (resp) {
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            return resp.json();
          }).then(function (d) {
            const label = d && d.address ? formatNominatimAddress(d.address, lat, lng) : '';
            if (label) resolve(label);
            else if (d && d.display_name) resolve(String(d.display_name).split(',').slice(0, 4).join(', '));
            else resolve('');
          }).catch(function () { resolve(''); }).finally(function () { clearTimeout(timer); });
        }, wait);
      });
    });
  }

  function applyRoutePoint(mode, p, fromInput) {
    const point = { lat: Number(p.lat), lng: Number(p.lng), label: p.label || '' };
    if (mode === 'a') routeA = point; else routeB = point;
    setRouteMarker(mode, point);
    const input = mode === 'a' ? routeAInput : routeBInput;
    input.classList.remove('route-invalid');
    input.value = point.label || fmtPoint(point);
    if (!fromInput) {
      reverseGeocode(point.lat, point.lng).then(function (label) {
        if (!label) return;
        const current = mode === 'a' ? routeA : routeB;
        if (current !== point) return;
        current.label = label;
        input.value = label;
      });
    }
    if (routeA && routeB) buildRoute();
  }

  function invalidateRoutePoint(mode) {
    if (mode === 'a') routeA = null; else routeB = null;
    removeRouteMarker(mode);
    clearRoutePath();
    hideRouteResult();
    routeSeq++;
    routeBuildBtn.disabled = false;
  }

  async function resolveRouteText(text) {
    const coord = parseCoords(text);
    if (coord) return { lat: coord.lat, lng: coord.lng, label: fmtPoint(coord) };
    const qNorm = norm(text);
    const explicit = hasExplicitPlacePrefix(text);
    const candidates = await searchTwogisGeocode(text);
    let named = null;
    let kurgan = null;
    for (let i = 0; i < candidates.length; i++) {
      if (!named && candidateNameInQuery(candidates[i], qNorm)) named = candidates[i];
      if (!kurgan && candidates[i].isKurgan) kurgan = candidates[i];
    }
    // 1. A place/settlement explicitly named in the query and present in results.
    if (named) return { lat: named.lat, lng: named.lng, label: named.label };
    // 2. Explicit other settlement/address → let Nominatim try first (e.g. Шадринск, ...).
    if (explicit || !kurgan) {
      const nom = await geocode(text);
      if (nom && nom.length) {
        let pick = nom[0];
        if (!explicit) {
          const k = nom.find(isKurganNominatim);
          if (k) pick = k;
        }
        const pt = routePointFromNominatim(pick);
        if (pt) return pt;
      }
    }
    // 3. Default for bare street addresses is Kurgan city (no need to type "Курган").
    if (kurgan) return { lat: kurgan.lat, lng: kurgan.lng, label: kurgan.label };
    if (candidates.length) {
      const c = candidates[0];
      return { lat: c.lat, lng: c.lng, label: c.label };
    }
    // 4. 2GIS geocoder unavailable: try Nominatim, preferring Kurgan city.
    if (!explicit) {
      const withCity = await geocode(/курган/i.test(text) ? text : ('Курган, ' + text));
      if (withCity && withCity.length) {
        const k = withCity.find(isKurganNominatim) || withCity[0];
        const pt = routePointFromNominatim(k);
        if (pt) return pt;
      }
    }
    const nom = await geocode(text);
    if (nom && nom.length) {
      const pt = routePointFromNominatim(nom[0]);
      if (pt) return pt;
    }
    const local = searchLocal(text);
    if (local && local.length) return { lat: local[0].lat, lng: local[0].lng, label: text };
    return null;
  }

  function haversineKm(a, b) {
    const R = 6371.0088;
    const toRad = function (v) { return v * Math.PI / 180; };
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  function fmtKm(km) {
    const digits = km < 1 ? 2 : 1;
    return km.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits }) + ' км';
  }

  function fmtDuration(seconds) {
    const mins = Math.max(1, Math.round(seconds / 60));
    if (mins < 60) return mins + ' мин';
    const h = Math.floor(mins / 60), m = mins % 60;
    return h + ' ч' + (m ? ' ' + m + ' мин' : '');
  }

  async function fetchOsrmRoute(a, b) {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, 15000);
    try {
      const coords = a.lng.toFixed(6) + ',' + a.lat.toFixed(6) + ';' + b.lng.toFixed(6) + ',' + b.lat.toFixed(6);
      const url = 'https://router.project-osrm.org/route/v1/driving/' + coords +
        '?overview=full&geometries=geojson&steps=false&alternatives=false';
      const resp = await fetch(url, { signal: ctrl.signal, headers: { 'Accept': 'application/json' } });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      const r = data && data.routes && data.routes[0];
      if (!data || data.code !== 'Ok' || !r) throw new Error('OSRM: no route');
      return {
        type: 'road',
        distance: Number(r.distance) || 0,
        duration: Number(r.duration) || null,
        coords: (r.geometry && r.geometry.coordinates) || []
      };
    } catch (e) {
      return { type: 'straight', distance: haversineKm(a, b) * 1000, duration: null, coords: [[a.lng, a.lat], [b.lng, b.lat]] };
    } finally {
      clearTimeout(timer);
    }
  }

  function drawRoute(result, a, b) {
    clearRoutePath();
    let latlngs = result.coords.map(function (c) { return [c[1], c[0]]; });
    if (latlngs.length < 2) latlngs = [[a.lat, a.lng], [b.lat, b.lng]];
    let line;
    if (result.type === 'road') {
      const casing = L.polyline(latlngs, {
        pane: 'routePane', color: '#ffffff', weight: 9, opacity: 0.9,
        lineCap: 'round', lineJoin: 'round', interactive: false
      });
      line = L.polyline(latlngs, {
        pane: 'routePane', color: '#2563eb', weight: 5, opacity: 0.95,
        lineCap: 'round', lineJoin: 'round', interactive: false
      });
      routePathLayer.addLayer(casing);
      routePathLayer.addLayer(line);
    } else {
      line = L.polyline(latlngs, {
        pane: 'routePane', color: '#dc2626', weight: 4, opacity: 0.9,
        dashArray: '8 8', interactive: false
      });
      routePathLayer.addLayer(line);
    }
    const km = result.distance / 1000;
    const mid = latlngs[Math.floor(latlngs.length / 2)];
    routeLabel = L.tooltip({
      permanent: true, direction: 'top', className: 'route-dist-label', interactive: false, offset: [0, -6]
    }).setLatLng(mid).setContent((result.type === 'road' ? '' : 'по прямой: ') + fmtKm(km)).addTo(map);
    const bounds = line.getBounds();
    if (bounds && bounds.isValid()) {
      map.fitBounds(bounds, {
        paddingTopLeft: isMobile() ? [16, 84] : [430, 30],
        paddingBottomRight: [30, 30],
        maxZoom: 17
      });
    }
  }

  function renderRouteResult(result) {
    const km = result.distance / 1000;
    let meta;
    if (result.type === 'road') {
      meta = 'по дорогам' + (result.duration ? ' · ~' + fmtDuration(result.duration) : '') + ' · точка А → точка Б';
    } else {
      meta = 'по прямой · сервис маршрутов OSRM недоступен, показано расстояние по прямой';
    }
    routeResultEl.className = 'route-result';
    routeResultEl.innerHTML = '<strong>' + esc(fmtKm(km)) + '</strong><span class="route-meta">' + esc(meta) + '</span>';
    routeResultEl.hidden = false;
  }

  async function buildRoute() {
    if (routePickMode) {
      routePickMode = null;
      updatePickButtons();
    }
    const seq = ++routeSeq;
    routeAInput.classList.remove('route-invalid');
    routeBInput.classList.remove('route-invalid');
    const textA = routeAInput.value.trim();
    const textB = routeBInput.value.trim();
    if (!textA || !textB) {
      showRouteError('Укажите обе точки: введите адрес или координаты либо кликните по карте кнопкой с прицелом.');
      return;
    }
    routeBuildBtn.disabled = true;
    clearRoutePath();
    routeResultEl.className = 'route-result';
    routeResultEl.innerHTML = '<span class="route-meta">Строим маршрут по дорогам…</span>';
    routeResultEl.hidden = false;
    try {
      let a = routeA;
      let b = routeB;
      if (!a) a = parseCoords(textA) || await resolveRouteText(textA);
      if (seq !== routeSeq) return;
      if (!b) b = parseCoords(textB) || await resolveRouteText(textB);
      if (seq !== routeSeq) return;
      if (!a || !b) {
        if (!a) routeAInput.classList.add('route-invalid');
        if (!b) routeBInput.classList.add('route-invalid');
        showRouteError('Не удалось найти ' + (!a && !b ? 'точки А и Б' : (!a ? 'точку А' : 'точку Б')) +
          '. Для Кургана город можно не указывать; для области укажите «район, село, улица, дом» или кликните точку на карте.');
        return;
      }
      if (haversineKm(a, b) < 0.005) {
        showRouteError('Точки А и Б совпадают — выберите разные точки.');
        return;
      }
      if (!routeA) {
        routeA = { lat: a.lat, lng: a.lng, label: a.label || textA };
        setRouteMarker('a', routeA);
        if (routeA.label) routeAInput.value = routeA.label;
      }
      if (!routeB) {
        routeB = { lat: b.lat, lng: b.lng, label: b.label || textB };
        setRouteMarker('b', routeB);
        if (routeB.label) routeBInput.value = routeB.label;
      }
      const result = await fetchOsrmRoute(a, b);
      if (seq !== routeSeq) return;
      drawRoute(result, a, b);
      renderRouteResult(result);
      if (isMobile()) setPanelCollapsed(true);
    } catch (e) {
      if (seq === routeSeq) showRouteError('Проверьте точки А и Б и попробуйте ещё раз.');
    } finally {
      if (seq === routeSeq) routeBuildBtn.disabled = false;
    }
  }

  function clearRoute() {
    routeSeq++;
    routePickMode = null;
    updatePickButtons();
    routeA = null;
    routeB = null;
    removeRouteMarker('a');
    removeRouteMarker('b');
    clearRoutePath();
    routeAInput.value = '';
    routeBInput.value = '';
    routeAInput.classList.remove('route-invalid');
    routeBInput.classList.remove('route-invalid');
    routeBuildBtn.disabled = false;
    hideRouteResult();
  }

  function initRouteBuilder() {
    routeAInput.addEventListener('input', function () { invalidateRoutePoint('a'); });
    routeBInput.addEventListener('input', function () { invalidateRoutePoint('b'); });
    routeAInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); buildRoute(); } });
    routeBInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); buildRoute(); } });
    routePickA.addEventListener('click', function () { setPickMode('a'); });
    routePickB.addEventListener('click', function () { setPickMode('b'); });
    routeBuildBtn.addEventListener('click', function () { buildRoute(); });
    routeClearBtn.addEventListener('click', clearRoute);
    map.on('click', function (e) {
      if (!routePickMode) return;
      const mode = routePickMode;
      routePickMode = null;
      updatePickButtons();
      map.closePopup();
      applyRoutePoint(mode, { lat: e.latlng.lat, lng: e.latlng.lng }, false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && routePickMode) {
        routePickMode = null;
        updatePickButtons();
      }
    });
    document.querySelectorAll('.route-example').forEach(function (chip) {
      chip.addEventListener('click', function () {
        routeSeq++;
        routeA = null;
        routeB = null;
        removeRouteMarker('a');
        removeRouteMarker('b');
        clearRoutePath();
        hideRouteResult();
        routeAInput.value = chip.dataset.a || '';
        routeBInput.value = chip.dataset.b || '';
        routeAInput.classList.remove('route-invalid');
        routeBInput.classList.remove('route-invalid');
        buildRoute();
      });
    });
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

  async function searchTwogisOrganizations(query) {
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, 10000);
    const base = {
      q: query, type: 'branch', region_id: '10', page_size: '50',
      fields: 'items.address,items.address_comment,items.name,items.rubrics,items.point,items.full_address_name,items.adm_div',
      key: TWOGIS_KEY
    };
    async function fetchPage(page) {
      const params = new URLSearchParams(Object.assign({}, base, { page: String(page) }));
      const resp = await fetch(TWOGIS_API + '?' + params.toString(), {
        signal: controller.signal, headers: { 'Accept': 'application/json' }
      });
      if (!resp.ok) return null;
      return resp.json();
    }
    try {
      const first = await fetchPage(1);
      if (!first || !first.result) return { items: [], total: 0, fetchedAll: true };
      const total = Number(first.result.total) || 0;
      let raw = (first.result.items || []).slice();
      let page = 2;
      // Collect at most 150 organizations (3 pages of 50) for broad queries.
      while (raw.length < total && raw.length < 150 && page <= 3) {
        const next = await fetchPage(page);
        const its = (next && next.result && next.result.items) || [];
        if (!its.length) break;
        raw = raw.concat(its);
        page++;
      }
      const out = [];
      const seen = new Set();
      for (let i = 0; i < raw.length; i++) {
        const it = raw[i];
        if (!it || it.type !== 'branch') continue;
        const addr = it.address || {};
        const bid = String(addr.building_id || '');
        const pt = it.point || {};
        const lat = Number(pt.lat), lng = Number(pt.lon);
        // Only Kurgan Oblast organizations located in a building we can open.
        if (!bid || !Number.isFinite(lat) || !Number.isFinite(lng) || !isInBbox(lat, lng)) continue;
        const adm = Array.isArray(it.adm_div) ? it.adm_div : [];
        let inRegion = true;
        adm.forEach(function (x) {
          if (x && x.type === 'region' && x.name && !/Курганская\s+область/i.test(x.name)) inRegion = false;
        });
        if (!inRegion) continue;
        const key = String(it.id || (bid + '|' + (it.name || '')));
        if (seen.has(key)) continue;
        seen.add(key);
        const rubrics = (it.rubrics || []).map(function (r) { return r && r.name; }).filter(Boolean).slice(0, 3);
        let address = it.full_address_name || '';
        if (!address) {
          const city = (adm.find(function (x) { return x && x.type === 'city'; }) || {}).name || '';
          address = [city, it.address_name || ''].filter(Boolean).join(', ');
        }
        out.push({
          id: key,
          name: it.name || 'Без названия',
          rubrics: rubrics,
          address: address || 'Адрес не указан',
          comment: it.address_comment || '',
          buildingId: bid,
          lat: lat,
          lng: lng
        });
      }
      return { items: out, total: total, fetchedAll: raw.length >= total };
    } catch (e) {
      return { items: [], total: 0, fetchedAll: true };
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
    if (state.orgResults.length) {
      const orgTitle = 'Организации 2ГИС — ' + state.orgResults.length +
        (state.orgHasMore ? ' (показаны первые ' + state.orgResults.length + ' из ' + fmtNumber(state.orgTotal) + ')' : '');
      html += '<div class="result-group-title">' + orgTitle + '</div>';
      state.orgResults.forEach(function (o, idx) {
        const details = [];
        if (o.rubrics && o.rubrics.length) details.push(o.rubrics.join(' · '));
        if (o.comment) details.push(o.comment);
        const sub = details.join(' · ');
        html += '<button type="button" class="result-item org-result" data-org="' + idx + '">' +
          '<span class="result-icon org" aria-hidden="true">' +
            '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10v9h16v-9"/><path d="M3 10l2-5h14l2 5"/><path d="M9 19v-5h6v5"/></svg>' +
          '</span>' +
          '<span class="result-main">' +
            '<span class="result-title">' + esc(o.name) + '</span>' +
            (sub ? '<span class="result-sub">' + esc(sub) + '</span>' : '') +
            '<span class="result-sub">' + esc(o.address) + '</span>' +
          '</span>' +
        '</button>';
      });
    }
    if (state.buildingLoading || state.orgLoading) {
      html += '<div class="result-loading"><span class="spinner"></span>Ищем в 2ГИС…</div>';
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
    if (!state.buildingResults.length && !state.orgResults.length && !state.buildingLoading && !state.orgLoading &&
        !state.geoResults.length && !state.geoLoading && !state.localResults.length) {
      if (state.searchMode === 'searched') {
        html = '<div class="result-empty">Ничего не найдено в Курганской области. Уточните населённый пункт, улицу, номер дома или название организации.</div>';
      } else {
        html = '<div class="result-empty">Совпадений в базе нет. Нажмите Enter или «Найти», чтобы искать по Курганской области.</div>';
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
    const orgBtn = e.target.closest('.org-result');
    if (orgBtn) {
      const o = state.orgResults[Number(orgBtn.dataset.org)];
      if (o) {
        searchInput.value = o.name || '';
        searchClear.hidden = !searchInput.value;
        focusOrganization(o);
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
        out.push({ display_name: String(r.display_name || ''), lat: lat, lon: lon, type: String(r.type || ''), category: String(r.category || ''), address: r.address || null });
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
    state.orgLoading = false;
    state.orgResults = [];
    state.orgTotal = 0;
    state.orgHasMore = false;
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
    state.orgResults = [];
    state.orgTotal = 0;
    state.orgHasMore = false;
    state.geoLoading = true;
    state.buildingLoading = true;
    state.orgLoading = true;
    renderResults();

    const results = await Promise.all([geocode(q), searchTwogisBuildings(q), searchTwogisOrganizations(q)]);
    if (seq !== state.searchSeq) return;
    const geo = results[0] || [];
    const twogisBuildings = results[1] || [];
    const twogisOrgs = results[2] || { items: [], total: 0, fetchedAll: true };
    state.geoLoading = false;
    state.buildingLoading = false;
    state.orgLoading = false;
    state.searchMode = 'searched';
    state.geoResults = geo;
    state.buildingResults = twogisBuildings;
    state.orgResults = twogisOrgs.items || [];
    state.orgTotal = Number(twogisOrgs.total) || 0;
    state.orgHasMore = twogisOrgs.fetchedAll === false;
    renderResults();

    if (twogisBuildings.length) {
      focusBuilding(twogisBuildings[0], { keepResults: true });
      if (isMobile()) setPanelCollapsed(true);
    } else if (state.orgResults.length) {
      // Keep the panel open so all found organizations are visible for selection.
      // (Do not auto-open the first one on mobile: the user chooses from the list.)
    } else if (geo.length) {
      selectGeoResult(geo[0], { close: false });
      if (isMobile()) setPanelCollapsed(true);
    } else if (state.localResults.length) {
      focusHydrant(state.localResults[0], { closeResults: false });
      if (isMobile()) setPanelCollapsed(true);
    } else {
      showToast('Ничего не найдено в Курганской области — проверьте адрес или название организации');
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
    state.orgLoading = false;
    state.orgResults = [];
    state.orgTotal = 0;
    state.orgHasMore = false;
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
      state.orgLoading = false;
      state.orgResults = [];
      state.orgTotal = 0;
      state.orgHasMore = false;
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

  // ---------- Navigation tabs & collapsible panel ----------
  function syncNavState() {
    const collapsed = panel.classList.contains('collapsed');
    navTabs.forEach(function (btn) {
      const isActive = btn.dataset.section === state.section;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-expanded', String(isActive && !collapsed));
    });
    panelToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    panelToggle.setAttribute('aria-label', collapsed ? 'Развернуть панель' : 'Свернуть панель');
    panelToggle.setAttribute('title', collapsed ? 'Развернуть панель' : 'Свернуть панель');
  }

  function showSection(section) {
    if (!SECTION_TITLES[section]) section = 'search';
    state.section = section;
    panelSections.forEach(function (sec) {
      sec.hidden = sec.dataset.section !== section;
    });
    if (panelTitle) panelTitle.textContent = SECTION_TITLES[section];
    syncNavState();
  }

  function setPanelCollapsed(collapsed) {
    panel.classList.toggle('collapsed', collapsed);
    syncNavState();
  }

  navTabs.forEach(function (btn) {
    btn.addEventListener('click', function () {
      const section = btn.dataset.section;
      const collapsed = panel.classList.contains('collapsed');
      if (!collapsed && state.section === section) {
        setPanelCollapsed(true);
      } else {
        showSection(section);
        setPanelCollapsed(false);
        if (section === 'search' && !isMobile()) {
          setTimeout(function () { searchInput.focus(); }, 60);
        }
      }
    });
  });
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

  // ---------- Photo lightbox ----------
  const photoLightbox = document.getElementById('photo-lightbox');
  const photoLightboxImg = document.getElementById('photo-lightbox-img');
  const photoLightboxCaption = document.getElementById('photo-lightbox-caption');
  function openPhotoLightbox(src, caption) {
    if (!photoLightbox || !photoLightboxImg || !src) return;
    photoLightboxImg.src = src;
    photoLightboxImg.alt = caption || 'Фотография объекта';
    if (photoLightboxCaption) photoLightboxCaption.textContent = caption || '';
    photoLightbox.hidden = false;
    document.body.classList.add('lightbox-open');
  }
  function closePhotoLightbox() {
    if (!photoLightbox || photoLightbox.hidden) return;
    photoLightbox.hidden = true;
    document.body.classList.remove('lightbox-open');
    if (photoLightboxImg) photoLightboxImg.src = '';
  }
  if (photoLightbox) {
    document.addEventListener('click', function (e) {
      const thumb = e.target.closest ? e.target.closest('.popup-photo') : null;
      if (thumb) {
        openPhotoLightbox(thumb.getAttribute('data-photo-src'), thumb.getAttribute('data-photo-caption'));
        return;
      }
      if (e.target === photoLightbox || (e.target.closest && e.target.closest('#photo-lightbox-close'))) closePhotoLightbox();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !photoLightbox.hidden) closePhotoLightbox();
    });
    if (photoLightboxImg) {
      photoLightboxImg.addEventListener('error', function () {
        if (photoLightboxCaption && photoLightboxImg.getAttribute('src')) {
          photoLightboxCaption.textContent = 'Не удалось загрузить фотографию по ссылке';
        }
      });
    }
  }

  // ---------- Initial render ----------
  applyFilters(false);
  initBuildingLayer();
  initRouteBuilder();
  showSection('search');
  // On narrow screens start with the panel collapsed so the map is visible;
  // the top navigation tabs expand the needed section.
  if (isMobile()) setPanelCollapsed(true);
  syncTopbarHeight();
  window.addEventListener('resize', function () {
    syncTopbarHeight();
    map.invalidateSize();
  });
  if (window.ResizeObserver && topbar) {
    new ResizeObserver(function () { syncTopbarHeight(); }).observe(topbar);
  }
  // Give Leaflet a moment to settle, then refresh size after fonts/layout.
  setTimeout(function () { syncTopbarHeight(); map.invalidateSize(); }, 300);
})();
