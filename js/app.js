/* Minnesota Lake Climate Futures — Leaflet web map over precomputed FLake results. */
(function () {
  'use strict';
  const C = window.APP_CONFIG;
  const $ = (id) => document.getElementById(id);
  const METRIC = Object.fromEntries(C.metrics.map((m) => [m.key, m]));
  const SCEN = Object.fromEntries(C.scenarios.map((s) => [s.key, s]));
  const PERIOD = Object.fromEntries([C.baseline, ...C.periods].map((p) => [p.key, p]));
  const FULL_N = { base: 20, fut: 85, end: 20 };   // years in each averaging window
  const MAIN = C.metrics.filter((m) => !m.extra);
  const EXTRA = C.metrics.filter((m) => m.extra);

  const ICON = {
    thermo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 14.8V5a2 2 0 10-4 0v9.8a4 4 0 104 0z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="17.5" r="1.8" fill="currentColor"/><path d="M12 15.5V9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    wave: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="17" cy="6.5" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M2 14c2.5-2 5-2 7.5 0s5 2 7.5 0 3.5-1.5 5-1M2 19c2.5-2 5-2 7.5 0s5 2 7.5 0 3.5-1.5 5-1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    freeze: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v13M6.5 5.2l11 6.3M17.5 5.2l-11 6.3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M3 19.5h18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>',
    thaw: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 1.8v1.4M5.8 8H4.4M19.6 8h-1.4M7.6 3.6l1 1M16.4 3.6l-1 1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M3 18h6M12 18h2.5M17.5 18H21M3 21.5h18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    ice: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v20M3.3 7l17.4 10M20.7 7L3.3 17" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M9.5 3.5L12 6l2.5-2.5M9.5 20.5L12 18l2.5 2.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'
  };

  const state = {
    mode: 'change', scenario: 'ssp245', metric: 'open_water_days', period: 'end', yearly: true,
    hidden: new Set(),        // scenarios hidden in the lake chart
    filters: { dmin: null, dmax: null, areas: new Set([0, 1, 2, 3]), county: '' },
    selected: null,
    exp: { form: {}, result: null, busy: false, status: '', error: '' }   // live FLake runs (Phase B)
  };
  let lakes = [];
  let byId = {};
  let summary = { meta: {}, lakes: {} };
  let visible = new Set();
  const scales = {}, valueScales = {};
  let map, lakeLayer, polyLayer, outlineLayer, countyLayer = null, countyGeo = null, legendCtl, chart = null;
  const polys = new Map();
  const chunkCache = { trends: {}, outlines: {} };
  const outlineIndex = {};

  // ---------- helpers ----------
  const fmt = (v, d) => (v == null || !isFinite(v) ? '–' : Number(v).toFixed(d));
  const signed = (v, d) => (v == null || !isFinite(v) ? '–' : (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(d));
  const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };
  const quantile = (a, q) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))]; };
  const niceCeil = (x) => { if (!(x > 0)) return 1; const p = Math.pow(10, Math.floor(Math.log10(x))); for (const f of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (f * p >= x) return f * p; return 10 * p; };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const decimals = (edges) => (edges.every((e) => Math.abs(e - Math.round(e)) < 1e-9) ? 0 : edges.every((e) => Math.abs(e * 10 - Math.round(e * 10)) < 1e-6) ? 1 : 2);
  const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')'; };
  const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);
  const isMobile = () => window.matchMedia('(max-width: 900px)').matches;
  // Season day = days since 1 July on a 365-day calendar (February 29 omitted), as in FLake Explorer.
  const MONTHS = ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'];
  const MDAYS = [31, 31, 30, 31, 30, 31, 31, 28, 31, 30, 31, 30];
  function seasonDate(day) {
    if (day == null || !isFinite(day)) return '–';
    let d = Math.floor(day + 0.5); let i = 0;
    while (i < 11 && d >= MDAYS[i]) { d -= MDAYS[i]; i++; }
    return MONTHS[i] + ' ' + (d + 1);
  }
  const scaleOf = (m) => METRIC[m].scale || 1;
  const isIceMetric = (m) => METRIC[m].date || (/ice/.test(m) && !/water/.test(m));
  const areaClass = (a) => { let i = 0; while (i < C.areaBreaks.length && a > C.areaBreaks[i]) i++; return i; };
  const depthClass = (d) => { for (let i = 0; i < C.depthColors.length; i++) if (d <= C.depthBreaks[i + 1]) return i; return C.depthColors.length - 1; };
  const showValue = (m, v, d = METRIC[m].digits) => (v == null ? '–' : METRIC[m].date ? seasonDate(v) : fmt(v, d) + ' ' + METRIC[m].unit);
  const showChange = (m, v, d = METRIC[m].digits) => (v == null ? '–' : signed(v, d) + ' ' + METRIC[m].unit);
  // Plain-language change: "15 days earlier", "0.4 °C warmer".
  const friendlyDigits = (m) => (METRIC[m].unit === '°C' ? 2 : 0);
  function phrase(m, v, d = friendlyDigits(m)) {
    if (v == null) return 'no result';
    const M = METRIC[m]; const r = Math.abs(v).toFixed(d);
    if (+r === 0) return 'about the same';
    return r + ' ' + M.unit + ' ' + (v > 0 ? M.up : M.down);
  }
  const periodText = (p) => (p === 'fut' ? 'over 2015–2099' : p === 'base' ? 'in 1995–2014' : 'by ' + PERIOD[p].years);

  // summary.json stores, per lake and scenario, one array per metric
  // [base, d_near, d_mid, d_end, sen, d_fut, n_base, n_fut, n_end] (meta.metrics order),
  // followed by [icefree base, near, mid, end]. Expanded on demand.
  const entryCache = new Map();
  function entryOf(id, scen) {
    const key = id + scen; if (entryCache.has(key)) return entryCache.get(key);
    const a = summary.lakes[id] && summary.lakes[id][scen]; let o = null;
    if (a) {
      o = {};
      summary.meta.metrics.forEach((k, i) => { const v = a[i];
        o[k] = { base: v[0], d_near: v[1], d_mid: v[2], d_end: v[3], sen: v[4], d_fut: v[5], n_base: v[6], n_fut: v[7], n_end: v[8] }; });
      const f = a[a.length - 1]; o.icefree_share = { base: f[0], near: f[1], mid: f[2], end: f[3] };
    }
    entryCache.set(key, o); return o;
  }
  function changeOf(id, scen = state.scenario, metric = state.metric, period = state.period) {
    const x = entryOf(id, scen); const e = x && x[metric];
    const v = e && period !== 'base' ? e['d_' + period] : null;
    return v == null ? null : v * scaleOf(metric);
  }
  // Period mean = baseline mean + mean change (both over valid years), as in the explorer's response table.
  function valueOf(id, scen = state.scenario, metric = state.metric, period = state.period) {
    const x = entryOf(id, scen); const e = x && x[metric];
    if (!e || e.base == null) return null;
    if (period === 'base') return e.base * scaleOf(metric);
    const d = e['d_' + period]; return d == null ? null : (e.base + d) * scaleOf(metric);
  }
  const current = (id) => (state.mode === 'value' ? valueOf(id) : changeOf(id));
  const lakeValue = (id) => (state.mode === 'depth' ? byId[id].props.depth_m : current(id));

  // Fixed class breaks per variable across all scenarios and periods, so colors compare honestly.
  function buildScales() {
    for (const m of C.metrics) {
      const ch = [], va = [];
      for (const id in summary.lakes) for (const s of C.scenarios) {
        const b = valueOf(id, s.key, m.key, 'base'); if (b != null) va.push(b);
        for (const p of C.periods) {
          const v = changeOf(id, s.key, m.key, p.key); if (v != null) ch.push(Math.abs(v));
          const w = valueOf(id, s.key, m.key, p.key); if (w != null) va.push(w);
        }
      }
      // Change: one class for the opposite of the warming direction, a near-zero class,
      // then five equal warming steps sized from the 95th percentile of all |changes|.
      const step = niceCeil((quantile(ch, 0.95) || 1) / 4); const z = niceCeil(step / 5);
      const edges = [-z, z, step, 2 * step, 3 * step, 4 * step];
      scales[m.key] = { edges, digits: decimals(edges) };
      // Period average: seven equal classes spanning the 2nd–98th percentile of all period means.
      const lo = quantile(va, 0.02), hi = quantile(va, 0.98);
      const vs = niceCeil((hi - lo) / 7); const start = Math.floor(lo / vs) * vs;
      const vedges = [1, 2, 3, 4, 5, 6].map((k) => +(start + k * vs).toFixed(6));
      valueScales[m.key] = { edges: vedges, digits: decimals(vedges), colors: isIceMetric(m.key) ? C.seqIce : C.seqWarm };
    }
  }
  function classOf(v) {
    if (state.mode === 'depth') return depthClass(v);
    const s = state.mode === 'value' ? valueScales[state.metric] : scales[state.metric];
    const w = state.mode === 'value' ? v : v * METRIC[state.metric].warm; let i = 0;
    while (i < s.edges.length && w >= s.edges[i]) i++;
    return i;
  }
  const palette = () => (state.mode === 'depth' ? C.depthColors : state.mode === 'value' ? valueScales[state.metric].colors : C.diverging);
  const colorOf = (v) => palette()[classOf(v)];

  // ---------- map ----------
  function initMap() {
    map = L.map('map', { preferCanvas: true, zoomSnap: 0.25, zoomDelta: 0.5, wheelPxPerZoomLevel: 110, minZoom: 5, maxZoom: 18, zoomControl: false })
      .setView([46.35, -94.2], 6.25);
    L.control.zoom({ position: 'topleft' }).addTo(map);
    const esri = 'Tiles © Esri — Esri, HERE, Garmin, FAO, NOAA, USGS, © OpenStreetMap contributors, and the GIS User Community';
    const bases = {
      'Light gray (Esri)': L.layerGroup([
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', { maxZoom: 16, attribution: esri }),
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}', { maxZoom: 16, pane: 'shadowPane' })]),
      'Topographic (Esri)': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: esri }),
      'Imagery (Esri)': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Tiles © Esri — Esri, Maxar, Earthstar Geographics, and the GIS User Community' }),
      'OpenStreetMap': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' })
    };
    bases['Light gray (Esri)'].addTo(map);
    const home = L.control({ position: 'topleft' });
    home.onAdd = () => { const b = L.DomUtil.create('button', 'home-btn'); b.textContent = '⤢ Minnesota'; b.title = 'Back to the statewide view';
      L.DomEvent.on(b, 'click', (e) => { L.DomEvent.stop(e); fitState(true); }); return b; };
    home.addTo(map);
    L.control.layers(bases, null, { position: 'topleft', collapsed: true }).addTo(map);
    L.control.scale({ imperial: false, position: 'bottomright' }).addTo(map);
    map.createPane('counties').style.zIndex = 350;
    map.createPane('lakepoly').style.zIndex = 380;
    map.createPane('outline').style.zIndex = 390;
    polyLayer = L.layerGroup().addTo(map);
    lakeLayer = L.layerGroup().addTo(map);
    outlineLayer = L.layerGroup().addTo(map);
    legendCtl = L.control({ position: 'bottomleft' });
    legendCtl.onAdd = () => { const d = L.DomUtil.create('div', 'legend'); L.DomEvent.disableClickPropagation(d); L.DomEvent.disableScrollPropagation(d); return d; };
    legendCtl.addTo(map);
    map.on('moveend', updatePolygons);
  }
  function fitState(animate) {
    const b = L.latLngBounds(lakes.map((l) => l.latlng));
    const pad = state.selected && !isMobile() ? { paddingTopLeft: [30, 30], paddingBottomRight: [C_panelWidth() + 30, 30] } : { padding: [30, 30] };
    if (animate) map.flyToBounds(b, Object.assign({ duration: 1.0 }, pad)); else map.fitBounds(b, pad);
  }
  const C_panelWidth = () => ($('panel').classList.contains('open') ? $('panel').offsetWidth + 12 : 0);

  function makeMarkers() {
    for (const L0 of lakes) {
      const m = L.circleMarker(L0.latlng, { radius: C.areaRadii[areaClass(L0.props.area_km2)], weight: 0.6, color: '#33414a', fillOpacity: 0.92 });
      m.bindTooltip(() => tooltipHtml(L0.id), { className: 'lake-tip', direction: 'top', offset: [0, -5] });
      m.on('click', () => selectLake(L0.id, 'map'));
      m.on('mouseover', () => { m.setStyle({ weight: 2.4, color: '#0b2545' }); m.bringToFront(); });
      m.on('mouseout', () => styleOne(L0));
      L0.marker = m;
    }
  }
  function tooltipHtml(id) {
    const p = byId[id].props; const m = METRIC[state.metric];
    let s = '<b>' + esc(p.name) + '</b><br><span style="color:#566575">' + esc(p.county) + ' County · ' + fmt(p.depth_m, 1) + ' m deep · ' + fmt(p.area_km2, 2) + ' km²</span>';
    if (state.mode === 'change') { const v = changeOf(id); s += '<br>' + m.name + ': <span class="v">' + (v == null ? 'no result' : (m.date ? phrase(m.key, v) : showChange(m.key, v))) + '</span>'; }
    if (state.mode === 'value') { const v = valueOf(id); s += '<br>' + m.name + ': <span class="v">' + (v == null ? 'no result' : showValue(m.key, v)) + '</span>'; }
    if (state.mode !== 'depth' && coverageShort(id)) s += '<br><span class="warn">' + coverageShort(id) + '</span>';
    return s;
  }

  // A lake is drawn as its outline (zoomed in) when that outline is large enough on screen; its circle is then hidden.
  function polyShown(id) {
    const g = polys.get(id); if (!g || map.getZoom() < C.polygonZoom) return false;
    const b = g.getBounds(); const a = map.latLngToLayerPoint(b.getNorthWest()), c = map.latLngToLayerPoint(b.getSouthEast());
    return Math.max(Math.abs(c.x - a.x), Math.abs(c.y - a.y)) >= 10;
  }
  function styleOne(L0) {
    const on = visible.has(L0.id); const g = polys.get(L0.id);
    const v = on ? lakeValue(L0.id) : null; const fill = v == null ? null : colorOf(v);
    const shown = on && polyShown(L0.id);
    if (g) {
      if (shown) { g.setStyle(fill ? { fillColor: fill, fillOpacity: 0.88, color: '#1d2b36', weight: 0.7 } : { fillOpacity: 0, color: '#7b878e', weight: 1 }); if (!polyLayer.hasLayer(g)) polyLayer.addLayer(g); }
      else polyLayer.removeLayer(g);
    }
    if (!on || shown) { lakeLayer.removeLayer(L0.marker); return; }
    L0.marker.setStyle(fill ? { fillColor: fill, fillOpacity: 0.92, color: '#33414a', weight: 0.6 } : { fillOpacity: 0, color: '#7b878e', weight: 1 });
    if (!lakeLayer.hasLayer(L0.marker)) lakeLayer.addLayer(L0.marker);
  }
  function styleMarkers() { for (const L0 of lakes) styleOne(L0); }

  async function findOutline(id) {
    const cc = id.slice(0, 2); const ch = await getChunk('outlines', id); if (!ch) return null;
    if (!outlineIndex[cc]) outlineIndex[cc] = new Map(ch.features.map((f) => [f.properties.id, f]));
    return outlineIndex[cc].get(id) || null;
  }
  let polySeq = 0;
  async function updatePolygons() {
    const seq = ++polySeq;
    if (map.getZoom() < C.polygonZoom) { if (polyLayer.getLayers().length) styleMarkers(); return; }
    const box = map.getBounds().pad(0.3);
    const want = lakes.filter((l) => l.props.outline && visible.has(l.id) && !polys.has(l.id) && box.contains(l.latlng));
    await Promise.all([...new Set(want.map((l) => l.id.slice(0, 2)))].map((cc) => findOutline(cc + '000000')));
    if (seq !== polySeq) return;
    for (const l of want) {
      const ft = await findOutline(l.id);
      if (!ft || polys.has(l.id)) continue;
      const g = L.geoJSON(ft, { pane: 'lakepoly', style: { weight: 0.7, color: '#1d2b36', fillOpacity: 0.88 } });
      g.bindTooltip(() => tooltipHtml(l.id), { className: 'lake-tip', sticky: true });
      g.on('click', () => selectLake(l.id, 'map'));
      g.on('mouseover', () => g.setStyle({ weight: 2.4, color: '#0b2545' }));
      g.on('mouseout', () => styleOne(l));
      polys.set(l.id, g);
    }
    styleMarkers();
  }

  // ---------- legend with a histogram of the lakes shown ----------
  function renderLegend() {
    const el = legendCtl.getContainer();
    const collapsed = el.classList.contains('collapsed');
    const cols = palette(); const counts = cols.map(() => 0); let none = 0;
    for (const id of visible) { const v = lakeValue(id); if (v == null) none++; else counts[classOf(v)]++; }
    const max = Math.max(1, ...counts);
    const bar = (i) => '<span class="barcell"><span class="bar" style="width:' + Math.round(40 * counts[i] / max) + 'px"></span><span class="cnt">' + counts[i] + '</span></span>';
    const row = (i, lbl) => '<div class="row"><i style="background:' + cols[i] + '"></i><span>' + lbl + '</span>' + bar(i) + '</div>';
    const sizes = '<div class="sizes">Lake area (km²): ' + C.areaRadii.map((r, i) => '<span><i class="dot" style="width:' + 2 * r + 'px;height:' + 2 * r + 'px"></i>' + C.areaLabels[i] + '</span>').join('') + '</div>';
    const noRes = none ? '<div class="row simple"><i style="background:transparent;border-color:#7b878e"></i><span>no result (' + none + ')</span></div>' : '';
    const toggle = '<button class="legend-toggle" type="button">' + (collapsed ? 'show' : 'hide') + '</button>';
    const rows = []; let title, sub = '', note = '';
    const m = METRIC[state.metric];
    if (state.mode === 'depth') {
      title = 'Mean lake depth (m)';
      for (let i = cols.length - 1; i >= 0; i--) rows.push(row(i, C.depthBreaks[i] + '–' + C.depthBreaks[i + 1] + ' m'));
    } else if (state.mode === 'value') {
      const s = valueScales[state.metric]; const e = s.edges;
      const lab = (v) => (m.date ? seasonDate(v) : fmt(v, s.digits));
      title = m.name + (m.date ? '' : ' (' + m.unit + ')');
      sub = (state.period === 'base' ? '1995–2014 average' : SCEN[state.scenario].label + ', ' + PERIOD[state.period].years + ' average');
      for (let i = cols.length - 1; i >= 0; i--) rows.push(row(i, i === 0 ? (m.date ? 'before ' : 'below ') + lab(e[0]) : i === cols.length - 1 ? lab(e[i - 1]) + (m.date ? ' or later' : ' or more') : lab(e[i - 1]) + ' – ' + lab(e[i])));
      note = 'Same classes for every scenario and period.';
    } else {
      const s = scales[state.metric]; const e = s.edges; const lo = [-Infinity, ...e]; const hi = [...e, Infinity];
      title = 'Change in ' + lower(m.name) + ' (' + m.unit + ')';
      sub = SCEN[state.scenario].label + ', ' + PERIOD[state.period].years + ' vs 1995–2014';
      for (let i = cols.length - 1; i >= 0; i--) {
        const a = lo[i] * m.warm, b = hi[i] * m.warm; const [x, y] = a < b ? [a, b] : [b, a]; const d = s.digits;
        rows.push(row(i, !isFinite(x) ? 'below ' + signed(y, d) : !isFinite(y) ? 'above ' + signed(x, d) : (i === 1 ? 'about 0' : signed(x, d) + ' to ' + signed(y, d))));
      }
      note = 'Red = change in the warming direction (' + (m.warm > 0 ? m.up : m.down) + '). Blue = the opposite.';
    }
    el.innerHTML = toggle + '<h4>' + title + '</h4>' + (sub ? '<div class="sub">' + sub + '</div>' : '') + '<div class="rows">' + rows.join('') + noRes + '</div>' +
      (note ? '<div class="note">' + note + '</div>' : '') + sizes;
    el.querySelector('.legend-toggle').onclick = () => { el.classList.toggle('collapsed'); renderLegend(); };
  }

  function renderMapTitle() {
    const m = METRIC[state.metric]; const sc = SCEN[state.scenario]; const per = PERIOD[state.period];
    const dot = '<span class="dot" style="background:' + sc.color + '"></span>';
    $('map-title').innerHTML = state.mode === 'depth' ? '<b>Mean lake depth</b>'
      : state.mode === 'value' ? '<b>' + m.name + '</b> · ' + (state.period === 'base' ? '1995–2014 average' : dot + sc.label + ' · ' + per.years + ' average')
      : '<b>Change in ' + lower(m.name) + '</b> · ' + dot + sc.label + ' · ' + per.years + ' vs 1995–2014';
  }

  // ---------- filtering (local or ArcGIS REST) ----------
  function localFilter() {
    const f = state.filters; const out = new Set();
    for (const L0 of lakes) {
      const p = L0.props;
      if (f.dmin != null && !(p.depth_m >= f.dmin)) continue;
      if (f.dmax != null && !(p.depth_m <= f.dmax)) continue;
      if (!f.areas.has(areaClass(p.area_km2))) continue;
      if (f.county && p.county !== f.county) continue;
      out.add(L0.id);
    }
    return out;
  }
  function whereClause() {
    const f = state.filters; const w = ["scenario = '" + state.scenario + "'"];
    if (f.dmin != null) w.push('depth_w >= ' + f.dmin);
    if (f.dmax != null) w.push('depth_w <= ' + f.dmax);
    if (f.areas.size < 4) {
      const b = [0, ...C.areaBreaks, 1e9];
      w.push('(' + [...f.areas].map((i) => '(area_km2 > ' + b[i] + ' AND area_km2 <= ' + b[i + 1] + ')').join(' OR ') + ')');
    }
    if (f.county) w.push("county = '" + f.county.replace(/'/g, "''") + "'");
    return w.join(' AND ');
  }
  async function serviceFilter() {
    const where = whereClause(); const ids = new Set(); let offset = 0;
    for (;;) {
      const url = C.agolLakesLayer + '/query?' + new URLSearchParams({ where, outFields: 'lake_id', returnGeometry: 'false', resultOffset: offset, resultRecordCount: 2000, f: 'json' });
      const r = await fetch(url); const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      for (const ft of j.features) ids.add(String(ft.attributes.lake_id).replace(/^L/, ''));
      if (!j.exceededTransferLimit) break; offset += j.features.length;
    }
    $('s-engine').innerHTML = '· filtered by ArcGIS REST query <code>' + esc(where) + '</code>';
    return ids;
  }
  let filterSeq = 0;
  async function applyFilters() {
    const seq = ++filterSeq;
    let ids;
    if (C.agolLakesLayer) {
      try { ids = await serviceFilter(); } catch (err) { ids = localFilter(); $('s-engine').textContent = '· ArcGIS service unavailable, filtered locally'; }
    } else { ids = localFilter(); $('s-engine').textContent = ''; }
    if (seq !== filterSeq) return;
    visible = ids; refresh(); updatePolygons();
  }

  function refresh() {
    styleMarkers(); renderLegend(); renderMapTitle(); updateSummary(); styleCounties(); syncControls(); writeHash();
    if (state.selected) renderPanel(state.selected);
  }
  function updateSummary() {
    $('s-count').textContent = visible.size.toLocaleString();
    const m = METRIC[state.metric]; const sc = SCEN[state.scenario]; const per = PERIOD[state.period];
    if (state.mode === 'depth') {
      $('sum-kicker').textContent = 'Typical lake';
      $('s-median').textContent = fmt(median([...visible].map((id) => byId[id].props.depth_m)), 1) + ' m';
      $('sum-text').textContent = 'Median mean depth of the lakes shown.';
      return;
    }
    const vals = [...visible].map(current).filter((v) => v != null); const md = median(vals);
    $('sum-kicker').textContent = 'Typical lake · ' + (state.mode === 'value' && state.period === 'base' ? '1995–2014' : sc.label + ' · ' + per.years);
    if (state.mode === 'value') {
      $('s-median').textContent = vals.length ? showValue(state.metric, md, friendlyDigits(state.metric)) : '–';
      $('sum-text').textContent = 'Median ' + lower(m.name) + ', ' + (state.period === 'base' ? '1995–2014' : per.years) + ' average.';
    } else {
      $('s-median').textContent = vals.length ? (m.date ? phrase(state.metric, md) : showChange(state.metric, md, m.digits)) : '–';
      $('sum-text').textContent = 'Median change in ' + lower(m.name) + ' compared with 1995–2014' + (vals.length < visible.size ? ' (' + vals.length + ' lakes with a result).' : '.');
    }
  }

  // ---------- county layer from a live ArcGIS REST service ----------
  async function loadCounties() {
    const q = C.countiesService + '/query?' + new URLSearchParams({ where: "STATE_NAME = 'Minnesota'", outFields: 'NAME,FIPS', outSR: '4326', geometryPrecision: '4', f: 'geojson' });
    $('county-status').textContent = 'Loading counties from ArcGIS REST…';
    const r = await fetch(q); if (!r.ok) throw new Error('HTTP ' + r.status);
    countyGeo = await r.json();
    countyLayer = L.geoJSON(countyGeo, { pane: 'counties', style: () => ({ weight: 0.8, color: '#6b7780', fillOpacity: 0.55 }),
      onEachFeature: (ft, layer) => layer.bindTooltip(() => countyTip(ft.properties.FIPS, ft.properties.NAME), { sticky: true, className: 'lake-tip' }) });
    $('county-status').textContent = countyGeo.features.length + ' counties loaded live. Color = median of the lakes shown in each county.';
  }
  function countyStats() {
    const g = {};
    for (const id of visible) { const f = byId[id].props.fips; (g[f] = g[f] || []).push(lakeValue(id)); }
    return g;
  }
  function countyTip(fips, name) {
    const a = (countyStats()[fips] || []); const v = a.filter((x) => x != null); const md = median(v);
    const txt = state.mode === 'depth' ? fmt(md, 1) + ' m mean depth' : state.mode === 'value' ? showValue(state.metric, md) : showChange(state.metric, md);
    return '<b>' + esc(name) + ' County</b><br>' + a.length + ' lakes shown' + (v.length ? '<br>Median: <span class="v">' + txt + '</span>' : '');
  }
  function styleCounties() {
    if (!countyLayer) return;
    const g = countyStats();
    countyLayer.setStyle((ft) => {
      const v = (g[ft.properties.FIPS] || []).filter((x) => x != null);
      return { weight: 0.8, color: '#6b7780', fillColor: v.length ? colorOf(median(v)) : '#ffffff', fillOpacity: v.length ? 0.5 : 0.05 };
    });
  }

  // ---------- lake selection and smooth camera ----------
  async function getChunk(kind, id) {
    const cc = id.slice(0, 2);
    if (!chunkCache[kind][cc]) chunkCache[kind][cc] = fetch('data/' + kind + '/' + cc + '.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
    return chunkCache[kind][cc];
  }
  // Move the camera so the lake sits in the visible part of the map (beside or above the panel).
  // Clicking on the map zooms only a little; searching zooms closer. Never closer than C.selectZoom.
  function flyToLake(bounds, how) {
    const panel = $('panel');
    const pad = isMobile() ? L.point(60, 60 + panel.offsetHeight) : L.point(80 + panel.offsetWidth + 12, 80);
    const fit = map.getBoundsZoom(bounds, false, pad); const cur = map.getZoom();
    const z = how === 'map' ? Math.max(cur, Math.min(fit, 9.5)) : Math.min(fit, C.selectZoom);
    const target = Math.round(z * 4) / 4;
    const p = map.project(bounds.getCenter(), target);
    const off = isMobile() ? L.point(0, panel.offsetHeight / 2) : L.point((panel.offsetWidth + 12) / 2, 0);
    const center = map.unproject(p.add(off), target);
    const far = map.getCenter().distanceTo(center) > 150000 || Math.abs(map.getZoom() - target) > 2;
    if (far) map.flyTo(center, target, { duration: 1.2, easeLinearity: 0.25 });
    else map.setView(center, target, { animate: true, duration: 0.6 });
  }
  async function selectLake(id, how) {
    if (!byId[id]) return;
    state.selected = id; writeHash();
    $('panel').classList.add('open'); $('panel').setAttribute('aria-hidden', 'false');
    $('panel').closest('.map-wrap').classList.add('panel-open');
    renderPanel(id, true);
    outlineLayer.clearLayers();
    const L0 = byId[id];
    L.circleMarker(L0.latlng, { radius: 11, color: '#0b2545', weight: 2.5, fill: false, pane: 'outline', interactive: false }).addTo(outlineLayer);
    const ft = L0.props.outline ? await findOutline(id) : null;
    if (state.selected !== id) return;
    let bounds = L.latLng(L0.latlng).toBounds(800);
    if (ft) {
      outlineLayer.clearLayers();
      const g = L.geoJSON(ft, { pane: 'outline', style: { color: '#0b2545', weight: 3, fill: false }, interactive: false }).addTo(outlineLayer);
      L.circleMarker(L0.latlng, { radius: 11, color: '#0b2545', weight: 2, fill: false, pane: 'outline', interactive: false, opacity: 0.6 }).addTo(outlineLayer);
      bounds = g.getBounds();
    }
    if (how) flyToLake(bounds, how);
  }
  function closePanel() {
    state.selected = null; writeHash();
    $('panel').classList.remove('open'); $('panel').setAttribute('aria-hidden', 'true');
    $('panel').closest('.map-wrap').classList.remove('panel-open');
    outlineLayer.clearLayers();
    if (chart) { chart.destroy(); chart = null; }
  }

  // ---------- lake panel ----------
  function coverageShort(id) {
    const x = entryOf(id, state.scenario); const e = x && x[state.metric]; if (!e || !METRIC[state.metric].date) return '';
    const parts = [];
    if (e.n_base != null && e.n_base < FULL_N.base) parts.push(e.n_base + '/20 baseline winters');
    if (state.period === 'fut' && e.n_fut != null && e.n_fut < FULL_N.fut) parts.push(e.n_fut + '/85 future winters');
    else if (state.period !== 'fut' && e.n_end != null && e.n_end < FULL_N.end) parts.push(e.n_end + '/20 winters in 2080–2099');
    return parts.length ? 'Ice dates from ' + parts.join(', ') : '';
  }
  function badge(m, d) {
    if (d == null) return '<span class="badge flat">no result</span>';
    const t = phrase(m, d); if (t === 'about the same') return '<span class="badge flat">about the same</span>';
    const warmDir = Math.sign(d) === METRIC[m].warm;
    return '<span class="badge' + (warmDir ? '' : ' cool') + '">' + t + '</span>';
  }

  function renderPanel(id, fresh) {
    const keepScroll = fresh ? 0 : $('panel').scrollTop;
    const p = byId[id].props; const sc = SCEN[state.scenario];
    const per = state.period === 'base' ? 'end' : state.period; const P = PERIOD[per];
    const r = entryOf(id, state.scenario);
    let html = '<div class="panel-head"><button id="close-panel" class="panel-close" aria-label="Close lake details">×</button>' +
      '<h2>' + esc(p.name) + '</h2><p class="sub">' + esc(p.county) + ' County · DOW ' + id + '</p>' +
      '<div class="facts"><span>' + fmt(p.depth_m, 1) + ' m mean depth</span><span>' + fmt(p.max_depth_m, 1) + ' m max depth</span><span>' + fmt(p.area_km2, 2) + ' km²</span></div></div>' +
      '<div class="panel-inner">';
    html += '<div class="panel-scen" role="radiogroup" aria-label="Scenario">' + C.scenarios.map((s) =>
      '<button role="radio" data-scen="' + s.key + '" aria-checked="' + (s.key === state.scenario) + '" title="' + s.note + '"><i style="background:' + s.color + '"></i>' + s.label + '</button>').join('') + '</div>';
    if (!r) {
      html += '<p class="note">Climate results for this lake are not available.</p>';
    } else {
      const d = (k) => (r[k] && r[k]['d_' + per] != null ? r[k]['d_' + per] * scaleOf(k) : null);
      const ow = d('open_water_days'), on = d('ice_on_season_day'), off = d('ice_off_season_day');
      const owTxt = ow == null ? '' : Math.abs(ow) < 0.5 ? 'about the same open-water duration' : '<em>' + Math.abs(ow).toFixed(0) + (ow > 0 ? ' more' : ' fewer') + ' open-water days</em> a year';
      html += '<p class="headline">Under <b>' + sc.label + '</b> (' + lower(sc.note) + '), ' + esc(p.name) + ' is projected to have ' + owTxt +
        ' ' + periodText(per) + ' than in 1995–2014, with ice-off <em>' + phrase('ice_off_season_day', off) + '</em> and ice-on <em>' + phrase('ice_on_season_day', on) + '</em>.</p>';
      html += '<div class="cards">' + MAIN.map((m) => {
        const e = r[m.key]; const k = scaleOf(m.key);
        const now = e.base == null || e['d_' + per] == null ? null : (e.base + e['d_' + per]) * k;
        const was = e.base == null ? null : e.base * k;
        const fd = friendlyDigits(m.key);
        return '<button class="card" data-metric="' + m.key + '" aria-pressed="' + (m.key === state.metric) + '" title="' + esc(m.def) + '">' +
          '<span class="lbl">' + ICON[m.icon] + m.name + '</span>' +
          '<span class="big">' + (now == null ? '–' : showValue(m.key, now, fd)) + '</span>' +
          '<span class="from">' + P.years + ' · was ' + (was == null ? '–' : showValue(m.key, was, fd)) + '</span>' +
          badge(m.key, d(m.key)) + '</button>';
      }).join('') + '</div>';
      const cov = C.metrics.filter((m) => m.date).map((m) => { const e = r[m.key]; return (e.n_base < 20 || e.n_end < 20 || e.n_fut < 85) ? m.name + ': ' + e.n_base + '/20 baseline, ' + e.n_fut + '/85 future, ' + e.n_end + '/20 end-of-century winters' : ''; }).filter(Boolean);
      if (cov.length) html += '<p class="note warn">Some winters had no persistent ice, so they have no ice dates. Averages use the winters with dates (' + cov.join('; ') + ').</p>';

      const m = METRIC[state.metric];
      html += '<h3>Every year, 1995–2099</h3>' +
        '<div class="chart-tabs" role="radiogroup" aria-label="Chart variable">' + C.metrics.map((x) => '<button role="radio" data-metric="' + x.key + '" aria-checked="' + (x.key === state.metric) + '">' + x.short + '</button>').join('') + '</div>' +
        '<div class="chart-tools"><div class="chart-legend">' + C.scenarios.map((x) => '<button data-toggle="' + x.key + '" aria-checked="' + (x.key === state.scenario) + '" title="Show or hide ' + x.label + '" style="opacity:' + (state.hidden.has(x.key) ? 0.4 : 1) + '"><i style="background:' + x.color + ';height:' + (x.key === state.scenario ? 4 : 2.5) + 'px"></i>' + x.label + '</button>').join('') +
        (state.exp.result && state.exp.result.lake.id === id && state.exp.result.scenario === state.scenario ? '<span class="you"><i></i>Your settings</span>' : '') + '</div>' +
        '<div class="seg mini" role="radiogroup" id="yearly"><button role="radio" data-value="1" aria-checked="' + state.yearly + '">Yearly + trend</button><button role="radio" data-value="0" aria-checked="' + !state.yearly + '">Trend only</button></div></div>' +
        '<div class="chart-box"><canvas id="lake-chart" role="img"></canvas></div>' +
        '<p class="chart-cap">Lines: 11-year running mean for each scenario. Dots: single years for ' + sc.label + '. Dashed: 1995–2014 average. ' + esc(m.def) + '</p>';

      if (C.flakeService) html += experimentHtml(id, r, per);
      html += '<details class="more"><summary>More indicators (web-app extras)</summary><dl class="kv">' + EXTRA.map((x) => {
        const e = r[x.key]; const k = scaleOf(x.key); const dv = e['d_' + per];
        return '<dt title="' + esc(x.def) + '">' + x.name + '</dt><dd>' + showValue(x.key, e.base == null ? null : e.base * k, x.digits) + ' → ' + (dv == null ? '–' : showValue(x.key, (e.base + dv) * k, x.digits)) + '</dd>';
      }).join('') + '<dt>Winters without persistent ice</dt><dd>' + Math.round((r.icefree_share.base || 0) * 100) + '% → ' + (per === 'fut' ? '–' : Math.round((r.icefree_share[per] || 0) * 100) + '%') + '</dd></dl>' +
        '<p class="note">1995–2014 average → ' + P.years + ' average, ' + sc.label + '. Extras are not part of FLake Explorer\'s standard statistics.</p></details>';
      html += '<details class="more"><summary>Lake characteristics</summary><dl class="kv">' +
        '<dt>Mean depth (used by the model)</dt><dd>' + fmt(p.depth_m, 1) + ' m</dd><dt>Maximum depth</dt><dd>' + fmt(p.max_depth_m, 1) + ' m</dd>' +
        '<dt>Surface area</dt><dd>' + fmt(p.area_km2, 2) + ' km²</dd><dt>Fetch</dt><dd>' + (p.fetch_m == null ? '–' : (p.fetch_m / 1000).toFixed(2) + ' km') + '</dd>' +
        '<dt>Secchi depth</dt><dd>' + fmt(p.secchi_m, 1) + ' m</dd><dt>Light extinction (k<sub>d</sub>)</dt><dd>' + fmt(p.kd_m, 2) + ' m⁻¹</dd></dl></details>';
      html += '<details class="more"><summary>Trends, 2015–2099 (Sen\'s slope per decade)</summary><dl class="kv">' + C.metrics.map((x) => {
        const e = r[x.key]; return '<dt>' + x.name + '</dt><dd>' + showChange(x.key, e.sen == null ? null : e.sen * scaleOf(x.key), x.digits) + '</dd>'; }).join('') + '</dl></details>';
    }
    html += '<div class="actions"><a class="btn primary" href="' + C.colabUrl + '" target="_blank" rel="noopener">Run this lake in FLake Explorer ↗</a>' +
      (r ? '<button class="btn" id="dl-csv">Download yearly data (CSV)</button>' : '') + '<button class="btn" id="copy-link">Copy link</button></div>' +
      '<p class="note">In Colab, search for DOW <b>' + id + '</b> to rerun this lake with your own settings.</p></div>';
    $('panel-body').innerHTML = html;
    $('panel').scrollTop = keepScroll;
    $('close-panel').onclick = closePanel;
    $('panel-body').querySelectorAll('[data-scen]').forEach((b) => b.addEventListener('click', () => setScenario(b.dataset.scen)));
    $('panel-body').querySelectorAll('.card[data-metric], .chart-tabs [data-metric]').forEach((b) => b.addEventListener('click', () => setMetric(b.dataset.metric)));
    $('copy-link').onclick = () => { try { navigator.clipboard.writeText(location.href); $('copy-link').textContent = 'Link copied'; } catch (e) { /* ignore */ } };
    if (r) {
      $('dl-csv').onclick = () => downloadCsv(id);
      $('panel-body').querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', () => {
        const k = b.dataset.toggle; if (k === state.scenario) return;
        state.hidden.has(k) ? state.hidden.delete(k) : state.hidden.add(k); b.style.opacity = state.hidden.has(k) ? 0.4 : 1; drawChart(id);
      }));
      $('yearly').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { state.yearly = b.dataset.value === '1'; setSeg($('yearly'), b.dataset.value); drawChart(id); }));
      if (C.flakeService) wireExperiment(id);
      drawChart(id);
    }
  }
  // ---------- Phase B: run FLake live through the OGC API - Processes service ----------
  const svc = (path) => C.flakeService.replace(/\/$/, '') + path;
  const featureCache = {};
  // Lake defaults come from the service's OGC API - Features collection.
  function lakeFeature(id) {
    if (!featureCache[id]) featureCache[id] = fetch(svc('/collections/lakes/items/' + id + '?f=json')).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    return featureCache[id];
  }
  function expForm(id) {
    const p = byId[id].props;
    if (!state.exp.form[id]) state.exp.form[id] = { depth: p.depth_m, fetchKm: p.fetch_m == null ? null : p.fetch_m / 1000, retention: null, snow: true, sediments: true, kdMode: 'supplied', kd: p.kd_m };
    return state.exp.form[id];
  }
  function experimentHtml(id, r, per) {
    const f = expForm(id); const x = state.exp.result; const P = PERIOD[per];
    const have = x && x.lake.id === id && x.scenario === state.scenario;
    let h = '<section class="exp"><div class="exp-head"><h3>Try your own settings</h3><span class="tag">live FLake run</span></div>' +
      '<p class="note" style="margin-top:0">Change this lake and rerun the model from 1950 to 2099 under <b>' + SCEN[state.scenario].label + '</b>. The run happens on our server through an OGC API – Processes service and usually takes 10–30 seconds.</p>' +
      '<div class="exp-grid">' +
      '<label>Mean depth (m)<input type="number" id="x-depth" min="0.5" max="100" step="0.1" value="' + fmt(f.depth, 2) + '"></label>' +
      '<label>Fetch (km)<input type="number" id="x-fetch" min="0.01" max="100" step="0.01" value="' + (f.fetchKm == null ? '' : fmt(f.fetchKm, 3)) + '"></label>' +
      '<label>Snow retention (0–1)<input type="number" id="x-ret" min="0" max="1" step="0.01" value="' + (f.retention == null ? '' : fmt(f.retention, 3)) + '" placeholder="default"></label>' +
      '<label>Light extinction<select id="x-kdmode"><option value="supplied"' + (f.kdMode === 'supplied' ? ' selected' : '') + '>Daily values (default)</option><option value="constant"' + (f.kdMode === 'constant' ? ' selected' : '') + '>Constant value</option></select></label>' +
      '<label class="' + (f.kdMode === 'constant' ? '' : 'off') + '" id="x-kd-wrap"><span>Constant k<sub>d</sub> (m⁻¹)</span><input type="number" id="x-kd" min="0.05" max="20" step="0.01" value="' + fmt(f.kd, 2) + '"></label>' +
      '<div class="exp-toggles"><label class="toggle"><input type="checkbox" id="x-snow"' + (f.snow ? ' checked' : '') + '> Snow on ice</label>' +
      '<label class="toggle"><input type="checkbox" id="x-sed"' + (f.sediments ? ' checked' : '') + '> Sediment heat</label></div></div>' +
      '<div class="exp-actions"><button class="btn primary" id="x-run"' + (state.exp.busy ? ' disabled' : '') + '>' + (state.exp.busy ? '<span class="spinner sm"></span>Running…' : 'Run FLake') + '</button>' +
      '<button class="btn" id="x-reset"' + (state.exp.busy ? ' disabled' : '') + '>Lake defaults</button></div>' +
      '<p class="exp-status' + (state.exp.error ? ' err' : '') + '" id="x-status" aria-live="polite">' + esc(state.exp.error || state.exp.status) + '</p>';
    if (have) {
      const rows = MAIN.map((m) => {
        const k = scaleOf(m.key); const e = r[m.key]; const d0 = e['d_' + per] == null ? null : e['d_' + per] * k;
        const s = x.statistics[m.key]; const d1 = s['d_' + per] == null ? null : s['d_' + per] * k;
        return '<tr><td>' + m.name + '</td><td>' + badge(m.key, d0) + '</td><td>' + badge(m.key, d1) + '</td></tr>';
      }).join('');
      const NAMES = { mean_depth_m: 'mean depth', fetch_m: 'fetch', snow_retention: 'snow retention', snow: 'snow switched off', sediments: 'sediment heat switched off', light_extinction_m_inv: 'constant light extinction' };
      const changed = x.settings.changed.length ? x.settings.changed.map((c) => NAMES[c] || c).join(', ') : 'nothing (same settings as the map)';
      h += '<table class="exp-table"><thead><tr><th>Change, ' + P.years + ' vs 1995–2014</th><th>Default</th><th>Your settings</th></tr></thead><tbody>' + rows + '</tbody></table>' +
        '<p class="note">Changed: ' + esc(changed) + '. The dashed navy line in the chart above is your run (11-year mean). Run time ' + x.provenance.runtime_seconds + ' s.</p>';
    }
    return h + '</section>';
  }
  function readForm(id) {
    const f = expForm(id); const num = (el) => (el.value === '' ? null : +el.value);
    f.depth = num($('x-depth')); f.fetchKm = num($('x-fetch')); f.retention = num($('x-ret'));
    f.kdMode = $('x-kdmode').value; f.kd = num($('x-kd')); f.snow = $('x-snow').checked; f.sediments = $('x-sed').checked;
    return f;
  }
  function wireExperiment(id) {
    lakeFeature(id).then((ft) => {    // fill model defaults from OGC API - Features
      const f = expForm(id); if (!ft || f.filled) return; f.filled = true;
      const q = ft.properties; f.fetchKm = q.fetch_m / 1000; f.retention = q.snow_retention; f.kd = q.kd_median_m_inv;
      f.defaults = { depth: q.mean_depth_m, fetchKm: q.fetch_m / 1000, retention: q.snow_retention, kd: q.kd_median_m_inv };
      if (state.selected === id && $('x-fetch')) { $('x-fetch').value = fmt(f.fetchKm, 3); $('x-ret').value = fmt(f.retention, 3); $('x-kd').value = fmt(f.kd, 2); }
    });
    ['x-depth', 'x-fetch', 'x-ret', 'x-kd', 'x-snow', 'x-sed'].forEach((k) => $(k).addEventListener('change', () => readForm(id)));
    $('x-kdmode').addEventListener('change', () => { readForm(id); $('x-kd-wrap').classList.toggle('off', $('x-kdmode').value !== 'constant'); });
    $('x-reset').onclick = () => {
      const f = expForm(id); const d = f.defaults || {};
      Object.assign(f, { depth: d.depth || byId[id].props.depth_m, fetchKm: d.fetchKm != null ? d.fetchKm : f.fetchKm, retention: d.retention != null ? d.retention : null, kd: d.kd != null ? d.kd : f.kd, kdMode: 'supplied', snow: true, sediments: true });
      state.exp.error = ''; renderPanel(id);
    };
    $('x-run').onclick = () => runExperiment(id);
  }
  function setExpStatus(text, isError) {
    state.exp.status = isError ? '' : text; state.exp.error = isError ? text : '';
    const el = $('x-status'); if (el) { el.textContent = text; el.classList.toggle('err', !!isError); }
  }
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  async function runExperiment(id) {
    const f = readForm(id); const d = f.defaults || {};
    const inputs = { lake_id: id, scenario: state.scenario };
    const differs = (a, b, tol) => a != null && (b == null || Math.abs(a - b) > tol);
    if (differs(f.depth, d.depth != null ? d.depth : byId[id].props.depth_m, 0.005)) inputs.mean_depth_m = f.depth;
    if (differs(f.fetchKm, d.fetchKm, 0.0005)) inputs.fetch_m = f.fetchKm * 1000;
    if (differs(f.retention, d.retention, 0.0005)) inputs.snow_retention = f.retention;
    if (!f.snow) inputs.snow = false;
    if (!f.sediments) inputs.sediments = false;
    if (f.kdMode === 'constant' && f.kd != null) inputs.light_extinction_m_inv = f.kd;
    state.exp.busy = true; state.exp.error = ''; renderPanel(id);
    const t0 = Date.now(); const tick = setInterval(() => setExpStatus('Running FLake for ' + byId[id].props.name + '… ' + Math.round((Date.now() - t0) / 1000) + ' s'), 1000);
    try {
      setExpStatus('Sending the job to the FLake service…');
      const r = await fetch(svc('/processes/flake-lake-simulation/execution'), {
        method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'respond-async' }, body: JSON.stringify({ inputs }) });
      let out;
      if (r.status === 201 || r.status === 202) {
        // OGC API - Processes asynchronous pattern: poll /jobs/{jobId}, then read /jobs/{jobId}/results.
        const loc = r.headers.get('Location') || ''; const jobId = (loc.match(/jobs\/([^/?#]+)/) || [])[1];
        if (!jobId) throw new Error('the service did not return a job location');
        for (let i = 0; i < 180; i++) {
          await sleep(i < 5 ? 1500 : 3000);
          const j = await (await fetch(svc('/jobs/' + jobId + '?f=json'))).json();
          if (j.status === 'successful') break;
          if (j.status === 'failed' || j.status === 'dismissed') throw new Error(j.message || 'the run failed');
          if (i === 179) throw new Error('the run took too long');
        }
        out = await (await fetch(svc('/jobs/' + jobId + '/results?f=json'))).json();
      } else {
        out = await r.json();
        if (!r.ok) throw new Error(out.description || 'HTTP ' + r.status);
      }
      const value = out.value || (out.simulation && out.simulation.value) || out;
      if (!value || !value.statistics) throw new Error(out.description || 'unexpected response');
      state.exp.result = value;
      setExpStatus('Done in ' + Math.round((Date.now() - t0) / 1000) + ' s.');
    } catch (err) {
      setExpStatus('Could not run FLake: ' + err.message + '. The service may be waking up; please try again in a minute.', true);
    } finally {
      clearInterval(tick); state.exp.busy = false;
      if (state.selected === id) renderPanel(id);
    }
  }
  // Wake a sleeping free-tier host as soon as the page opens.
  function pingService() { if (C.flakeService) fetch(svc('/processes/flake-lake-simulation?f=json')).catch(() => {}); }

  // Shaded reference windows, as in FLake Explorer's annual figures.
  const windowPlugin = {
    id: 'windows',
    beforeDatasetsDraw(c) {
      const { ctx, chartArea: a, scales: { x } } = c; if (!a) return;
      const wins = [[1995, 2014, 'Baseline', 'rgba(120,130,140,0.12)'], [2020, 2040, 'Near', 'rgba(22,103,183,0.06)'], [2050, 2070, 'Mid', 'rgba(22,103,183,0.06)'], [2080, 2099, 'End', 'rgba(22,103,183,0.06)']];
      ctx.save(); ctx.font = '500 10px Inter, system-ui, sans-serif';
      for (const [s, e, lbl, col] of wins) {
        const x0 = x.getPixelForValue(s - 0.5), x1 = x.getPixelForValue(e + 0.5);
        ctx.fillStyle = col; ctx.fillRect(x0, a.top, x1 - x0, a.bottom - a.top);
        ctx.fillStyle = '#8794a1'; ctx.textAlign = 'center'; ctx.fillText(lbl, (x0 + x1) / 2, a.top + 10);
      }
      ctx.restore();
    }
  };
  // Centered 11-year running mean of the valid years (needs at least 6 of 11).
  function smooth(arr) {
    return arr.map((_, i) => {
      let s = 0, n = 0;
      for (let j = Math.max(0, i - 5); j <= Math.min(arr.length - 1, i + 5); j++) if (arr[j] != null) { s += arr[j]; n++; }
      return n >= 6 ? s / n : null;
    });
  }

  async function drawChart(id) {
    const t = await getChunk('trends', id); const lake = t && t[id];
    if (!lake || state.selected !== id || !$('lake-chart')) return;
    const m = METRIC[state.metric]; const k = scaleOf(m.key);
    $('lake-chart').setAttribute('aria-label', m.name + ' for ' + byId[id].props.name + ' under four scenarios, 1995 to 2099');
    const e = entryOf(id, state.scenario); const base = e && e[m.key].base != null ? e[m.key].base * k : null;
    const order = [...C.scenarios].sort((a, b) => (a.key === state.scenario) - (b.key === state.scenario));
    const datasets = [];
    for (const s of order) {
      if (!lake[s.key] || (state.hidden.has(s.key) && s.key !== state.scenario)) continue;
      const raw = lake[s.key][m.key].map((v) => (v == null ? null : v * k));
      const sel = s.key === state.scenario;
      if (sel && state.yearly) datasets.push({ label: s.label + ' (single years)', type: 'line', showLine: false, pointRadius: 2, pointHoverRadius: 4,
        pointBackgroundColor: rgba(s.color, 0.35), pointBorderWidth: 0, borderColor: rgba(s.color, 0.35), data: lake.years.map((y, i) => ({ x: y, y: raw[i] })), order: 3, yearly: true });
      datasets.push({ label: s.label, borderColor: sel ? s.color : rgba(s.color, 0.6), backgroundColor: s.color, borderWidth: sel ? 3 : 1.8,
        pointRadius: 0, pointHoverRadius: 4, pointHitRadius: 6, spanGaps: false, tension: 0.35, cubicInterpolationMode: 'monotone',
        data: lake.years.map((y, i) => ({ x: y, y: smooth(raw)[i] })), order: sel ? 0 : 1 });
    }
    const x = state.exp.result;
    if (x && x.lake.id === id && x.scenario === state.scenario && x.annual[m.key]) {
      const ys = smooth(x.annual[m.key].map((v) => (v == null ? null : v * k)));
      datasets.push({ label: 'Your settings', borderColor: '#0b2545', backgroundColor: '#0b2545', borderWidth: 2.6, borderDash: [7, 4],
        pointRadius: 0, pointHoverRadius: 4, pointHitRadius: 6, tension: 0.35, cubicInterpolationMode: 'monotone', order: -1,
        data: x.years.map((y, i) => ({ x: y, y: ys[i] })) });
    }
    if (base != null) datasets.push({ label: '1995–2014 average', borderColor: '#566575', borderDash: [5, 4], borderWidth: 1.2, pointRadius: 0, pointHitRadius: 0,
      data: [{ x: 1995, y: base }, { x: 2099, y: base }], order: 2, ref: true });
    if (chart) chart.destroy();
    const yTitle = m.date ? m.name.replace(' date', '') + ' (date)' : m.unit;
    chart = new Chart($('lake-chart'), {
      type: 'line', data: { datasets }, plugins: [windowPlugin],
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 350 }, parsing: false, normalized: true,
        layout: { padding: { top: 4, right: 6 } },
        interaction: { mode: 'nearest', axis: 'x', intersect: false },
        scales: {
          x: { type: 'linear', min: 1995, max: 2099, title: { display: true, text: m.yearKind, color: '#8794a1', font: { size: 10.5 } },
            ticks: { stepSize: 20, callback: (v) => String(v), color: '#566575', font: { size: 10.5 } }, grid: { color: '#eef2f5' }, border: { display: false } },
          y: { title: { display: true, text: yTitle, color: '#8794a1', font: { size: 10.5 } }, grid: { color: '#eef2f5' }, border: { display: false },
            ticks: { color: '#566575', font: { size: 10.5 }, maxTicksLimit: 6, callback: (v) => (m.date ? seasonDate(v) : v) } }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#0b2545', titleFont: { family: 'Inter', weight: '600' }, bodyFont: { family: 'Inter' }, padding: 10, cornerRadius: 8, boxPadding: 4,
            filter: (it) => !it.dataset.ref && it.parsed.y != null, itemSort: (a, b) => a.datasetIndex - b.datasetIndex,
            callbacks: {
              title: (it) => (m.date ? 'Winter ending ' : '') + it[0].parsed.x,
              label: (it) => ' ' + it.dataset.label.replace(' (single years)', ' this year') + (it.dataset.yearly ? '' : ' (11-yr mean)') + ': ' + (m.date ? seasonDate(it.parsed.y) : fmt(it.parsed.y, m.digits) + ' ' + m.unit)
            }
          }
        }
      }
    });
  }

  const statusName = (c) => (typeof c === 'number' ? (summary.meta.winter_status_codes || [])[c] || '' : c || '');
  async function downloadCsv(id) {
    const t = await getChunk('trends', id); const lake = t && t[id]; if (!lake) return;
    const cols = C.metrics.map((m) => m.key);
    const lines = ['DOWLKNUM,scenario,year,' + cols.join(',') + ',winter_status'];
    for (const s of C.scenarios) if (lake[s.key]) lake.years.forEach((y, i) => lines.push([id, s.key, y, ...cols.map((c) => (lake[s.key][c][i] == null ? '' : lake[s.key][c][i])), statusName(lake[s.key].winter_status[i])].join(',')));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
    a.download = 'flake_' + id + '_annual.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------- controls ----------
  function setSeg(el, value) { el.querySelectorAll('[role=radio]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.value === value))); }
  function setMetric(k) { state.metric = k; if (state.mode === 'depth') state.mode = 'change'; refresh(); }
  function setScenario(k) { state.scenario = k; state.hidden.delete(k); C.agolLakesLayer ? applyFilters() : refresh(); }
  function setMode(mode) { state.mode = mode; buildPeriods(); refresh(); }
  function buildPeriods() {
    const list = (state.mode === 'value' ? [C.baseline] : []).concat(C.periods);
    if (!list.some((p) => p.key === state.period)) state.period = 'end';
    $('period').innerHTML = list.map((p) => '<button role="radio" data-value="' + p.key + '" aria-checked="' + (p.key === state.period) + '" title="' + p.long + ', ' + p.years + '">' + p.label + '<br><small>' + p.years.replace(/^(\d{4})–\d\d(\d\d)$/, '$1–$2') + '</small></button>').join('');
    $('period').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { state.period = b.dataset.value; refresh(); }));
  }
  function syncControls() {
    $('metric-cards').querySelectorAll('[data-value]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.value === state.metric)));
    $('extra-chips').querySelectorAll('[data-value]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.value === state.metric)));
    if (METRIC[state.metric].extra) $('extras-box').open = true;
    $('scenario').querySelectorAll('[data-value]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.value === state.scenario)));
    setSeg($('period'), state.period); setSeg($('mode'), state.mode);
    $('metric-def').textContent = METRIC[state.metric].def;
    $('climate-controls').classList.toggle('dim', state.mode === 'depth');
  }
  function initControls() {
    $('metric-cards').innerHTML = MAIN.map((m) => '<button class="mcard" role="radio" data-value="' + m.key + '" aria-checked="false">' + ICON[m.icon] + '<b>' + m.short + '</b><span>' + m.sub + '</span></button>').join('');
    $('extra-chips').innerHTML = EXTRA.map((m) => '<button class="chip" role="radio" data-value="' + m.key + '" aria-checked="false" title="' + esc(m.def) + '">' + m.name + '</button>').join('');
    document.querySelectorAll('#metric-cards [data-value], #extra-chips [data-value]').forEach((b) => b.addEventListener('click', () => setMetric(b.dataset.value)));
    $('scenario').innerHTML = C.scenarios.map((s) => '<button class="scen" role="radio" data-value="' + s.key + '" aria-checked="false"><i style="background:' + s.color + '"></i><span><b>' + s.label + '</b><span>' + s.note + '</span></span></button>').join('');
    $('scenario').querySelectorAll('[data-value]').forEach((b) => b.addEventListener('click', () => setScenario(b.dataset.value)));
    $('mode').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.value)));
    buildPeriods();

    $('f-area').insertAdjacentHTML('beforeend', C.areaLabels.map((l, i) => '<label><input type="checkbox" value="' + i + '" checked>' + l + '</label>').join(''));
    $('f-area').addEventListener('change', () => { state.filters.areas = new Set([...$('f-area').querySelectorAll('input:checked')].map((x) => +x.value)); applyFilters(); });
    const num = (v) => (v === '' ? null : +v);
    $('f-dmin').addEventListener('change', (e) => { state.filters.dmin = num(e.target.value); applyFilters(); });
    $('f-dmax').addEventListener('change', (e) => { state.filters.dmax = num(e.target.value); applyFilters(); });
    const counties = [...new Set(lakes.map((l) => l.props.county))].sort();
    $('f-county').insertAdjacentHTML('beforeend', counties.map((c) => '<option>' + esc(c) + '</option>').join(''));
    $('f-county').addEventListener('change', (e) => { state.filters.county = e.target.value; applyFilters(); });
    $('f-reset').addEventListener('click', () => {
      state.filters = { dmin: null, dmax: null, areas: new Set([0, 1, 2, 3]), county: '' };
      $('f-dmin').value = ''; $('f-dmax').value = ''; $('f-county').value = '';
      $('f-area').querySelectorAll('input').forEach((x) => (x.checked = true)); applyFilters();
    });
    $('l-counties').addEventListener('change', async (e) => {
      if (e.target.checked) {
        try { if (!countyLayer) await loadCounties(); countyLayer.addTo(map); styleCounties(); }
        catch (err) { $('county-status').textContent = 'County service unavailable: ' + err.message; e.target.checked = false; }
      } else if (countyLayer) map.removeLayer(countyLayer);
    });

    $('lake-list').innerHTML = lakes.map((l) => '<option value="' + esc(l.props.name + ' — ' + l.props.county + ' County (' + l.id + ')') + '">').join('');
    $('search').addEventListener('change', (e) => {
      const v = e.target.value.trim(); const m = v.match(/\((\d{8})\)$/) || v.match(/^(\d{8})$/);
      let id = m && m[1];
      if (!id) { const hit = lakes.find((l) => l.props.name.toLowerCase() === v.toLowerCase()); id = hit && hit.id; }
      if (id && byId[id]) { selectLake(id, 'search'); closeMobileControls(); e.target.blur(); }
    });
    $('open-about').onclick = () => $('about').showModal();
    $('close-about').onclick = () => $('about').close();
    for (const d of ['about', 'welcome']) $(d).addEventListener('click', (e) => { if (e.target === $(d)) $(d).close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.selected && !document.querySelector('dialog[open]')) closePanel(); });
    $('toggle-controls').onclick = () => { const o = $('controls').classList.toggle('open'); $('toggle-controls').setAttribute('aria-expanded', String(o)); };
    map.on('click', closeMobileControls);
    $('nav-colab').href = $('about-colab').href = C.colabUrl;
    $('nav-github').href = C.siteRepo || C.modelRepo; $('about-github').href = C.modelRepo;
    $('defs').innerHTML = C.metrics.map((m) => '<dt>' + m.name + (m.extra ? ' <span class="tag">web-app extra</span>' : '') + '</dt><dd>' + esc(m.def.replace(/^Web-app extra: (.)/, (x, c) => c.toUpperCase())) + '</dd>').join('');
    $('services-list').innerHTML =
      '<li>County boundaries, queried live: <code>' + esc(C.countiesService) + '/query</code></li>' +
      (C.agolLakesLayer ? '<li>Lake results, hosted feature layer queried with ArcGIS REST: <code>' + esc(C.agolLakesLayer) + '</code></li>' : '<li>Lake results: static GeoJSON/JSON files in this site\'s <code>data/</code> folder.</li>') +
      (C.flakeService ? '<li>Live model runs: pygeoapi (OGC API – Processes <code>' + esc(C.flakeService) + '/processes/flake-lake-simulation</code>) and lake defaults from OGC API – Features (<code>/collections/lakes</code>), in a Docker container.</li>' : '') +
      '<li>Basemaps: Esri Light Gray Canvas, Topographic and World Imagery (ArcGIS tile services); OpenStreetMap.</li>';
  }
  function closeMobileControls() { $('controls').classList.remove('open'); $('toggle-controls').setAttribute('aria-expanded', 'false'); }

  // First-visit welcome card; the "don't show again" choice is a per-browser convenience only.
  const WELCOME_KEY = 'mnlf-welcome-hidden';
  function maybeWelcome() {
    let hidden = false;
    try { hidden = localStorage.getItem(WELCOME_KEY) === '1'; } catch (e) { /* storage blocked */ }
    if (hidden) return;
    $('welcome-start').onclick = () => {
      if ($('welcome-hide').checked) { try { localStorage.setItem(WELCOME_KEY, '1'); } catch (e) { /* ignore */ } }
      $('welcome').close();
    };
    $('welcome').showModal();
  }

  // ---------- shareable URL ----------
  function writeHash() {
    const h = new URLSearchParams({ ssp: state.scenario, v: state.metric, p: state.period, mode: state.mode });
    if (state.selected) h.set('lake', state.selected);
    history.replaceState(null, '', '#' + h.toString());
  }
  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    if (SCEN[h.get('ssp')]) state.scenario = h.get('ssp');
    if (METRIC[h.get('v')]) state.metric = h.get('v');
    if (['change', 'value', 'depth'].includes(h.get('mode'))) state.mode = h.get('mode');
    if (PERIOD[h.get('p')]) state.period = h.get('p');
    if (state.period === 'base' && state.mode !== 'value') state.period = 'end';
    return h.get('lake');
  }

  // ---------- start ----------
  async function start() {
    const initialLake = readHash();
    const [geo, sum] = await Promise.all([fetch('data/lakes.geojson').then((r) => r.json()), fetch('data/summary.json').then((r) => r.json())]);
    summary = sum;
    lakes = geo.features.map((f) => ({ id: f.properties.id, props: f.properties, latlng: [f.geometry.coordinates[1], f.geometry.coordinates[0]] }));
    byId = Object.fromEntries(lakes.map((l) => [l.id, l]));
    const n = summary.meta.lakes_with_results || 0;
    if (n < lakes.length) {
      const b = $('dev-banner'); b.hidden = false;
      b.textContent = n === 0 ? 'Climate results are not loaded yet. Showing lake locations and traits only.'
        : 'Development data: climate results are loaded for ' + n + ' of ' + lakes.length.toLocaleString() + ' lakes.';
    }
    if (n === 0) state.mode = 'depth';
    buildScales(); initMap(); makeMarkers(); initControls(); pingService();
    fitState(false);
    await applyFilters();
    $('loading').hidden = true;
    if (initialLake && byId[initialLake]) selectLake(initialLake, 'search'); else maybeWelcome();
  }
  start().catch((err) => { $('loading').hidden = true; const b = $('dev-banner'); b.hidden = false; b.textContent = 'Could not load data: ' + err.message; console.error(err); });
})();
