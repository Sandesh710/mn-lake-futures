/* Minnesota Lake Climate Futures — Leaflet web map over precomputed FLake results. */
(function () {
  'use strict';
  const C = window.APP_CONFIG;
  const $ = (id) => document.getElementById(id);
  const METRIC = Object.fromEntries(C.metrics.map((m) => [m.key, m]));
  const SCEN = Object.fromEntries(C.scenarios.map((s) => [s.key, s]));
  const BASE_PERIOD = { key: 'base', label: 'Base', years: '1995–2014' };
  const PERIOD = Object.fromEntries([BASE_PERIOD, ...C.periods].map((p) => [p.key, p]));
  const FULL_N = { base: 20, fut: 85, end: 20 };   // years in each averaging window

  const state = {
    mode: 'change', scenario: 'ssp245', metric: 'open_water_days', period: 'end', smooth: false,
    filters: { dmin: null, dmax: null, areas: new Set([0, 1, 2, 3]), county: '' },
    selected: null
  };
  let lakes = [];            // [{id, props, latlng, marker}]
  let byId = {};
  let summary = { meta: {}, lakes: {} };
  let visible = new Set();
  const scales = {}, valueScales = {};
  let map, lakeLayer, polyLayer, outlineLayer, countyLayer = null, countyGeo = null, legendCtl, chart = null;
  const polys = new Map();   // lake id -> L.GeoJSON outline colored like its circle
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
  // Season day = days since 1 July on a 365-day calendar (February 29 omitted).
  const MONTHS = ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'];
  const MDAYS = [31, 31, 30, 31, 30, 31, 31, 28, 31, 30, 31, 30];
  function seasonDate(day) {
    if (day == null || !isFinite(day)) return '–';
    let d = Math.floor(day + 0.5); let i = 0;
    while (i < 11 && d >= MDAYS[i]) { d -= MDAYS[i]; i++; }
    return MONTHS[i] + ' ' + String(d + 1).padStart(2, '0');
  }
  const scaleOf = (m) => METRIC[m].scale || 1;
  const isIceMetric = (m) => METRIC[m].date || /ice/.test(m) && !/water/.test(m);
  const areaClass = (a) => { let i = 0; while (i < C.areaBreaks.length && a > C.areaBreaks[i]) i++; return i; };
  const depthClass = (d) => { for (let i = 0; i < C.depthColors.length; i++) if (d <= C.depthBreaks[i + 1]) return i; return C.depthColors.length - 1; };
  // Format a value of metric m (already scaled); dates as calendar days.
  const showValue = (m, v) => (v == null ? '–' : METRIC[m].date ? seasonDate(v) : fmt(v, METRIC[m].digits) + ' ' + METRIC[m].unit);
  const showChange = (m, v) => (v == null ? '–' : signed(v, METRIC[m].digits) + ' ' + METRIC[m].unit);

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
      // Change: one class for the opposite of the warming direction, a near-zero class, then five equal
      // warming steps sized from the 95th percentile of all |changes|.
      const step = niceCeil((quantile(ch, 0.95) || 1) / 4);
      const z = niceCeil(step / 5);
      const edges = [-z, z, step, 2 * step, 3 * step, 4 * step];
      scales[m.key] = { edges, digits: decimals(edges) };
      // Projected value: seven equal classes spanning the 2nd–98th percentile of baseline and future means.
      const lo = quantile(va, 0.02), hi = quantile(va, 0.98);
      const vs = niceCeil((hi - lo) / 7); const start = Math.floor(lo / vs) * vs;
      const vedges = [1, 2, 3, 4, 5, 6].map((k) => +(start + k * vs).toFixed(6));
      valueScales[m.key] = { edges: vedges, digits: decimals(vedges), colors: isIceMetric(m.key) ? C.seqIce : C.seqWarm };
    }
  }
  function classOf(v, metric = state.metric, mode = state.mode) {
    if (mode === 'depth') return depthClass(v);
    const s = mode === 'value' ? valueScales[metric] : scales[metric];
    const w = mode === 'value' ? v : v * METRIC[metric].warm; let i = 0;
    while (i < s.edges.length && w >= s.edges[i]) i++;
    return i;
  }
  const palette = (mode = state.mode) => (mode === 'depth' ? C.depthColors : mode === 'value' ? valueScales[state.metric].colors : C.diverging);
  const colorOf = (v) => palette()[classOf(v)];
  const lakeValue = (id) => (state.mode === 'depth' ? byId[id].props.depth_m : current(id));

  // ---------- map ----------
  function initMap() {
    map = L.map('map', { preferCanvas: true, zoomSnap: 0.25, minZoom: 5, maxZoom: 18 }).setView([46.35, -94.2], 6.25);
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
    L.control.layers(bases, null, { position: 'topright', collapsed: true }).addTo(map);
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
    map.createPane('counties').style.zIndex = 350;
    map.createPane('lakepoly').style.zIndex = 380;
    map.createPane('outline').style.zIndex = 390;
    polyLayer = L.layerGroup().addTo(map);
    lakeLayer = L.layerGroup().addTo(map);
    outlineLayer = L.layerGroup().addTo(map);
    const home = L.control({ position: 'topleft' });
    home.onAdd = () => { const b = L.DomUtil.create('button', 'btn small'); b.textContent = 'Minnesota'; b.title = 'Back to statewide view';
      L.DomEvent.on(b, 'click', (e) => { L.DomEvent.stop(e); fitState(); }); return b; };
    home.addTo(map);
    legendCtl = L.control({ position: 'bottomright' });
    legendCtl.onAdd = () => { const d = L.DomUtil.create('div', 'legend'); L.DomEvent.disableScrollPropagation(d); return d; };
    legendCtl.addTo(map);
    map.on('moveend', () => updatePolygons());
  }

  function fitState() { map.fitBounds(L.latLngBounds(lakes.map((l) => l.latlng)), { padding: [20, 20] }); }

  function makeMarkers() {
    for (const L0 of lakes) {
      const m = L.circleMarker(L0.latlng, { radius: C.areaRadii[areaClass(L0.props.area_km2)], weight: 0.6, color: '#33414a', fillOpacity: 0.92 });
      m.bindTooltip(() => tooltipHtml(L0.id), { className: 'lake-tip', direction: 'top', offset: [0, -4] });
      m.on('click', () => selectLake(L0.id, true));
      m.on('mouseover', () => { m.setStyle({ weight: 2.4, color: '#0b2545' }); m.bringToFront(); });
      m.on('mouseout', () => styleOne(L0));
      L0.marker = m;
    }
  }
  function tooltipHtml(id) {
    const p = byId[id].props; const m = METRIC[state.metric]; const per = PERIOD[state.period];
    let s = '<b>' + esc(p.name) + '</b> · ' + esc(p.county) + '<br>Mean depth ' + fmt(p.depth_m, 1) + ' m · ' + fmt(p.area_km2, 2) + ' km²';
    if (state.mode === 'change') s += '<br>' + m.label + ', ' + per.years + ': ' + (changeOf(id) == null ? 'no result' : showChange(m.key, changeOf(id)));
    if (state.mode === 'value') s += '<br>' + m.label + ', ' + per.years + ' mean: ' + (valueOf(id) == null ? 'no result' : showValue(m.key, valueOf(id)));
    const cov = coverage(id, state.metric); if (state.mode !== 'depth' && cov) s += '<br><span style="color:#8a4b00">' + cov + '</span>';
    return s + '<br><i>Click for details</i>';
  }

  // Lake drawn as a polygon (zoomed in) and large enough on screen to read -> hide its circle.
  function polyShown(id) {
    const g = polys.get(id); if (!g || map.getZoom() < C.polygonZoom) return false;
    const b = g.getBounds(); const a = map.latLngToLayerPoint(b.getNorthWest()), c = map.latLngToLayerPoint(b.getSouthEast());
    return Math.max(Math.abs(c.x - a.x), Math.abs(c.y - a.y)) >= 10;
  }
  function styleOne(L0) {
    const on = visible.has(L0.id); const g = polys.get(L0.id);
    const v = on ? lakeValue(L0.id) : null; const fill = v == null ? null : colorOf(v);
    if (g) {
      if (on && polyShown(L0.id)) { g.setStyle(fill ? { fillColor: fill, fillOpacity: 0.85, color: '#1d2b36', weight: 0.8 } : { fillOpacity: 0, color: '#7b878e', weight: 1 }); if (!polyLayer.hasLayer(g)) polyLayer.addLayer(g); }
      else polyLayer.removeLayer(g);
    }
    if (!on || polyShown(L0.id)) { lakeLayer.removeLayer(L0.marker); return; }
    L0.marker.setStyle(fill ? { fillColor: fill, fillOpacity: 0.92, color: '#33414a', weight: 0.6 } : { fillOpacity: 0, color: '#7b878e', weight: 1 });
    if (!lakeLayer.hasLayer(L0.marker)) lakeLayer.addLayer(L0.marker);
  }
  function styleMarkers() {
    for (const L0 of lakes) styleOne(L0);
    if (state.selected && visible.has(state.selected) && lakeLayer.hasLayer(byId[state.selected].marker)) byId[state.selected].marker.bringToFront();
  }

  async function findOutline(id) {
    const cc = id.slice(0, 2); const ch = await getChunk('outlines', id); if (!ch) return null;
    if (!outlineIndex[cc]) outlineIndex[cc] = new Map(ch.features.map((f) => [f.properties.id, f]));
    return outlineIndex[cc].get(id) || null;
  }
  let polySeq = 0;
  async function updatePolygons() {
    const seq = ++polySeq;
    if (map.getZoom() < C.polygonZoom) { if (polys.size) styleMarkers(); return; }
    const box = map.getBounds().pad(0.3);
    const want = lakes.filter((l) => l.props.outline && visible.has(l.id) && !polys.has(l.id) && box.contains(l.latlng));
    for (const l of want) {
      const ft = await findOutline(l.id); if (seq !== polySeq) return;
      if (!ft || polys.has(l.id)) continue;
      const g = L.geoJSON(ft, { pane: 'lakepoly', style: { weight: 0.8, color: '#1d2b36', fillOpacity: 0.85 } });
      g.bindTooltip(() => tooltipHtml(l.id), { className: 'lake-tip', sticky: true });
      g.on('click', () => selectLake(l.id, false));
      g.on('mouseover', () => g.setStyle({ weight: 2.4, color: '#0b2545' }));
      g.on('mouseout', () => styleOne(l));
      polys.set(l.id, g);
    }
    styleMarkers();
  }

  // ---------- legend with a histogram of the lakes shown ----------
  function renderLegend() {
    const el = legendCtl.getContainer();
    const cols = palette(); const counts = cols.map(() => 0); let none = 0;
    for (const id of visible) { const v = lakeValue(id); if (v == null) none++; else counts[classOf(v)]++; }
    const max = Math.max(1, ...counts);
    const bar = (i) => '<span class="barcell"><span class="bar" style="width:' + Math.round(38 * counts[i] / max) + 'px"></span><span class="cnt">' + counts[i] + '</span></span>';
    const row = (i, lbl) => '<div class="row"><i style="background:' + cols[i] + '"></i><span>' + lbl + '</span>' + bar(i) + '</div>';
    const sizes = '<div class="sizes">' + C.areaRadii.map((r, i) => '<span><i class="dot" style="width:' + 2 * r + 'px;height:' + 2 * r + 'px"></i>' + C.areaLabels[i] + '</span>').join('') + '</div><div class="hint">Circle size = surface area, km². Bars = lakes shown per class.</div>';
    const noRes = none ? '<div class="row simple"><i style="background:transparent;border-color:#7b878e"></i><span>no result (' + none + ')</span></div>' : '';
    const rows = [];
    if (state.mode === 'depth') {
      for (let i = cols.length - 1; i >= 0; i--) rows.push(row(i, C.depthBreaks[i] + '–' + C.depthBreaks[i + 1] + ' m'));
      el.innerHTML = '<h4>Mean depth (m)</h4>' + rows.join('') + sizes; return;
    }
    const m = METRIC[state.metric]; const per = PERIOD[state.period]; const k = 1;
    if (state.mode === 'value') {
      const s = valueScales[state.metric]; const e = s.edges;
      const lab = (v) => (m.date ? seasonDate(v) : fmt(v * k, s.digits));
      for (let i = cols.length - 1; i >= 0; i--) rows.push(row(i, i === 0 ? (m.date ? 'before ' : 'below ') + lab(e[0]) : i === cols.length - 1 ? lab(e[i - 1]) + ' or ' + (m.date ? 'later' : 'more') : lab(e[i - 1]) + ' – ' + lab(e[i])));
      el.innerHTML = '<h4>' + m.label + (m.date ? '' : ' (' + m.unit + ')') + '</h4><div class="hint">' + (state.period === 'base' ? 'Mean 1995–2014 (all scenarios)' : SCEN[state.scenario].label + ', mean ' + per.years) + '</div>' +
        rows.join('') + noRes + '<div class="hint" style="margin-top:3px">Same classes for every scenario and period.</div>' + sizes;
      return;
    }
    const s = scales[state.metric]; const e = s.edges; const lo = [-Infinity, ...e]; const hi = [...e, Infinity];
    for (let i = cols.length - 1; i >= 0; i--) {
      // edges are in the warming direction; convert back to the variable's own sign for labels
      const a = lo[i] * m.warm, b = hi[i] * m.warm; const [x, y] = a < b ? [a, b] : [b, a]; const d = s.digits;
      rows.push(row(i, !isFinite(x) ? '< ' + signed(y, d) : !isFinite(y) ? '> ' + signed(x, d) : (i === 1 ? 'about 0 (' + signed(x, d) + ' to ' + signed(y, d) + ')' : signed(x, d) + ' to ' + signed(y, d))));
    }
    el.innerHTML = '<h4>Change in ' + m.label.toLowerCase() + ' (' + m.unit + ')</h4><div class="hint">' + SCEN[state.scenario].label + ', ' + per.years + ' vs 1995–2014</div>' +
      rows.join('') + noRes +
      '<div class="hint" style="margin-top:3px">Darker red = bigger change toward ' + m.warmWord + ' (the warming direction). Blue = the opposite direction.</div>' + sizes;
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
    $('s-engine').innerHTML = 'Filtered by ArcGIS REST query: <code>' + esc(where) + '</code>';
    return ids;
  }
  let filterSeq = 0;
  async function applyFilters() {
    const seq = ++filterSeq;
    let ids;
    if (C.agolLakesLayer) {
      try { ids = await serviceFilter(); } catch (err) { ids = localFilter(); $('s-engine').textContent = 'ArcGIS service unavailable (' + err.message + '); filtered locally.'; }
    } else { ids = localFilter(); $('s-engine').textContent = ''; }
    if (seq !== filterSeq) return;
    visible = ids; refresh(); updatePolygons();
  }

  function refresh() {
    styleMarkers(); renderLegend(); updateStats(); styleCounties(); writeHash();
    if (state.selected) renderPanel(state.selected);
  }
  function updateStats() {
    $('s-count').textContent = visible.size.toLocaleString();
    if (state.mode === 'depth') {
      $('s-median').textContent = fmt(median([...visible].map((id) => byId[id].props.depth_m)), 1) + ' m';
      $('s-median-lbl').textContent = 'median mean depth';
      return;
    }
    const vals = [...visible].map(current).filter((v) => v != null); const md = median(vals);
    $('s-median').textContent = !vals.length ? '–' : state.mode === 'value' ? showValue(state.metric, md) : showChange(state.metric, md);
    $('s-median-lbl').textContent = (state.mode === 'value' ? 'median ' + PERIOD[state.period].years + ' mean' : 'median change') + (vals.length < visible.size ? ' (' + vals.length + ' with results)' : '');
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
    return '<b>' + esc(name) + '</b><br>' + a.length + ' lakes shown' + (v.length ? '<br>Median: ' + txt : '');
  }
  function styleCounties() {
    if (!countyLayer) return;
    const g = countyStats();
    countyLayer.setStyle((ft) => {
      const v = (g[ft.properties.FIPS] || []).filter((x) => x != null);
      return { weight: 0.8, color: '#6b7780', fillColor: v.length ? colorOf(median(v)) : '#ffffff', fillOpacity: v.length ? 0.55 : 0.05 };
    });
  }

  // ---------- lake detail ----------
  async function getChunk(kind, id) {
    const cc = id.slice(0, 2);
    if (!chunkCache[kind][cc]) chunkCache[kind][cc] = fetch('data/' + kind + '/' + cc + '.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
    return chunkCache[kind][cc];
  }
  async function selectLake(id, fly) {
    if (!byId[id]) return;
    const first = $('panel').hidden;
    state.selected = id; $('panel').hidden = false; writeHash();
    renderPanel(id);
    if (first) map.invalidateSize();   // the panel narrows the map; measure before zooming
    outlineLayer.clearLayers();
    const L0 = byId[id];
    L.circleMarker(L0.latlng, { radius: 9, color: '#0b2545', weight: 2.5, fill: false, pane: 'outline', interactive: false }).addTo(outlineLayer);
    const ft = L0.props.outline ? await findOutline(id) : null;
    if (state.selected !== id) return;
    if (ft) {
      outlineLayer.clearLayers();
      const g = L.geoJSON(ft, { pane: 'outline', style: { color: '#0b2545', weight: 3, fill: false }, interactive: false }).addTo(outlineLayer);
      if (fly) map.flyToBounds(g.getBounds(), { padding: [40, 40], maxZoom: 15, duration: 0.8 });
    } else if (fly) map.flyTo(L0.latlng, 12, { duration: 0.8 });
  }
  function closePanel() {
    state.selected = null; $('panel').hidden = true; outlineLayer.clearLayers(); writeHash();
    if (chart) { chart.destroy(); chart = null; }
    setTimeout(() => map.invalidateSize(), 50);
  }

  // Note when a mean rests on fewer years than the window holds (winters without lasting ice have no dates).
  function coverage(id, metric) {
    const x = entryOf(id, state.scenario); const e = x && x[metric]; if (!e || !METRIC[metric].date) return '';
    const parts = [];
    if (e.n_base != null && e.n_base < FULL_N.base) parts.push('baseline ' + e.n_base + '/20');
    if ((state.period === 'end' || state.period === 'near' || state.period === 'mid') && e.n_end != null && e.n_end < FULL_N.end) parts.push('2080–2099 ' + e.n_end + '/20');
    if (state.period === 'fut' && e.n_fut != null && e.n_fut < FULL_N.fut) parts.push('2015–2099 ' + e.n_fut + '/85');
    return parts.length ? 'Fewer winters with ice dates: ' + parts.join(', ') : '';
  }

  function kpiTiles(r, period) {
    const per = PERIOD[period];
    const tile = (val, txt, warm) => '<div class="kpi' + (warm ? ' warm' : '') + '"><b>' + val + '</b><span>' + txt + '</span></div>';
    const d = (k) => (r[k] && r[k]['d_' + period] != null ? r[k]['d_' + period] * scaleOf(k) : null);
    const days = (v) => (v == null ? '–' : Math.abs(v).toFixed(0) + ' days');
    const ow = d('open_water_days'), off = d('ice_off_season_day'), on = d('ice_on_season_day'), st = d('extra_summer_surface_temperature_c');
    return '<div class="kpis">' +
      tile(ow == null ? '–' : signed(ow, 0) + ' days', 'open-water season ' + (ow < 0 ? 'shorter' : 'longer'), ow > 0) +
      tile(days(off), 'ice-off ' + (off > 0 ? 'later' : 'earlier'), off < 0) +
      tile(days(on), 'freeze-up ' + (on < 0 ? 'earlier' : 'later'), on > 0) +
      tile(st == null ? '–' : signed(st, 1) + ' °C', 'June–August surface water', st > 0) +
      '</div><p class="kpi-cap">' + SCEN[state.scenario].label + ', ' + per.years + ' mean vs 1995–2014.</p>';
  }

  function renderPanel(id) {
    const p = byId[id].props; const res = summary.lakes[id]; const sc = SCEN[state.scenario];
    const traits = [['Mean depth', fmt(p.depth_m, 1) + ' m'], ['Max depth', fmt(p.max_depth_m, 1) + ' m'], ['Area', fmt(p.area_km2, 2) + ' km²'],
      ['Fetch', p.fetch_m == null ? '–' : (p.fetch_m / 1000).toFixed(2) + ' km'], ['Secchi depth', fmt(p.secchi_m, 1) + ' m'], ['Light extinction', fmt(p.kd_m, 2) + ' m⁻¹']];
    let html = '<div class="panel-head"><button id="close-panel" class="panel-close" aria-label="Close lake details">×</button>' +
      '<h2>' + esc(p.name) + '</h2><p class="sub">' + esc(p.county) + ' County · DOW ' + id + (p.outline ? '' : ' · outline unavailable') + '</p></div><div class="panel-inner">';
    const r = entryOf(id, state.scenario);
    if (r) html += kpiTiles(r, state.period === 'base' ? 'end' : state.period);
    html += '<div class="traits">' + traits.map((t) => '<div class="trait"><b>' + t[1] + '</b><span>' + t[0] + '</span></div>').join('') + '</div>';
    if (!r) {
      html += '<p class="note">Climate results for this lake are not loaded yet.</p>';
    } else {
      const asValue = state.mode === 'value'; const cols = ['near', 'mid', 'end', 'fut']; let short = false;
      html += '<h3>' + sc.label + ': ' + (asValue ? 'period means' : 'change from 1995–2014') + '</h3><div class="tablewrap"><table class="stats-table"><thead><tr><th>Variable</th><th>1995–<br>2014</th><th>Near</th><th>Mid</th><th>End</th><th>2015–<br>2099</th><th>Trend<br>/decade</th></tr></thead><tbody>';
      for (const m of C.metrics) {
        const e = r[m.key]; const k = scaleOf(m.key);
        const mark = m.date && ((e.n_base != null && e.n_base < 20) || (e.n_end != null && e.n_end < 20) || (e.n_fut != null && e.n_fut < 85));
        short = short || mark;
        const base = e.base == null ? '–' : m.date ? seasonDate(e.base) : fmt(e.base * k, m.digits);
        const cell = (w) => { const dv = e['d_' + w]; if (dv == null) return '–'; return asValue ? (m.date ? seasonDate(e.base + dv) : fmt((e.base + dv) * k, m.digits)) : signed(dv * k, m.digits); };
        html += '<tr data-metric="' + m.key + '" class="' + (m.extra ? 'extra ' : '') + (m.key === state.metric ? 'sel' : '') + '"><td>' + m.label + (m.extra ? ' *' : '') + (mark ? ' †' : '') + ' <span class="hint">' + (m.date ? (asValue ? 'date' : 'days') : m.unit) + '</span></td><td>' + base + '</td>' +
          cols.map((w) => '<td>' + cell(w) + '</td>').join('') + '<td>' + signed(e.sen == null ? null : e.sen * k, m.digits) + '</td></tr>';
      }
      const s = r.icefree_share;
      html += '<tr><td>Winters without lasting ice</td>' + ['base', 'near', 'mid', 'end'].map((w) => '<td>' + (s[w] == null ? '–' : Math.round(s[w] * 100) + '%') + '</td>').join('') + '<td></td><td></td></tr></tbody></table></div>';
      let cov = '';
      if (short) {
        const parts = C.metrics.filter((m) => m.date).map((m) => { const e = r[m.key]; return m.label + ': baseline ' + e.n_base + '/20, 2015–2099 ' + e.n_fut + '/85, 2080–2099 ' + e.n_end + '/20'; });
        cov = ' † Some winters had no lasting ice and give no date; means use the winters with dates (' + parts.join('; ') + ').';
      }
      html += '<p class="note">Near 2020–2040 · Mid 2050–2070 · End 2080–2099. ' + (asValue ? 'Values are period means (ice dates as calendar days). ' : 'Change = period mean − 1995–2014 mean. ') + 'Trend = Sen slope over 2015–2099. * Web-app extra.' + cov + ' Click a row to map it.</p>';
      html += '<h3 id="chart-title"></h3><div class="chart-tools"><div class="chart-legend">' +
        C.scenarios.map((x) => '<span><i style="background:' + x.color + ';height:' + (x.key === state.scenario ? 4 : 2) + 'px"></i>' + x.label + '</span>').join('') +
        '</div><div class="seg mini" role="radiogroup" id="smooth"><button role="radio" data-value="0" aria-checked="' + !state.smooth + '">Yearly</button><button role="radio" data-value="1" aria-checked="' + state.smooth + '" title="Centered 11-year running mean">11-yr mean</button></div></div>' +
        '<div class="chart-box"><canvas id="lake-chart" role="img"></canvas></div>';
    }
    html += '<div class="actions"><a class="btn primary" href="' + C.colabUrl + '" target="_blank" rel="noopener">Run this lake in Colab</a>' +
      (res ? '<button class="btn" id="dl-csv">Download yearly data (CSV)</button>' : '') + '</div>' +
      '<p class="note">In Colab, search for DOW <b>' + id + '</b> to run the full model with your own lake settings.</p></div>';
    $('panel-body').innerHTML = html;
    $('close-panel').onclick = closePanel;
    $('panel-body').querySelectorAll('tr[data-metric]').forEach((tr) => tr.addEventListener('click', () => {
      state.metric = tr.dataset.metric; $('variable').value = state.metric; $('variable-hint').textContent = METRIC[state.metric].hint;
      if (state.mode === 'depth') setMode('change'); else refresh();
    }));
    if (res) {
      $('dl-csv').onclick = () => downloadCsv(id);
      $('smooth').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { state.smooth = b.dataset.value === '1'; setSeg($('smooth'), b.dataset.value); drawChart(id); }));
      drawChart(id);
    }
  }

  // Shaded reference windows, as in the model explorer's annual figures.
  const windowPlugin = {
    id: 'windows',
    beforeDatasetsDraw(c) {
      const { ctx, chartArea: a, scales: { x } } = c; if (!a) return;
      const wins = [[1995, 2014, 'Baseline', 'rgba(120,130,140,0.13)'], [2020, 2040, 'Near', 'rgba(22,103,183,0.07)'], [2050, 2070, 'Mid', 'rgba(22,103,183,0.07)'], [2080, 2099, 'End', 'rgba(22,103,183,0.07)']];
      ctx.save(); ctx.font = '11px Inter, system-ui, sans-serif';
      for (const [s, e, lbl, col] of wins) {
        const x0 = x.getPixelForValue(s - 0.5), x1 = x.getPixelForValue(e + 0.5);
        ctx.fillStyle = col; ctx.fillRect(x0, a.top, x1 - x0, a.bottom - a.top);
        ctx.fillStyle = '#536271'; ctx.textAlign = 'center'; ctx.fillText(lbl, (x0 + x1) / 2, a.top + 11);
      }
      ctx.restore();
    }
  };
  // Direct labels at each line's end (text in ink color, colored tick for identity).
  const endLabelPlugin = {
    id: 'endLabels',
    afterDatasetsDraw(c) {
      const { ctx, chartArea: a } = c; ctx.save(); ctx.font = '11px Inter, system-ui, sans-serif'; ctx.textBaseline = 'middle';
      const pts = [];
      c.data.datasets.forEach((ds, i) => {
        const meta = c.getDatasetMeta(i); if (meta.hidden) return;
        for (let j = meta.data.length - 1; j >= 0; j--) if (ds.data[j] && ds.data[j].y != null) { pts.push({ y: meta.data[j].y, ds }); break; }
      });
      pts.sort((p, q) => p.y - q.y);
      for (let i = 1; i < pts.length; i++) if (pts[i].y - pts[i - 1].y < 12) pts[i].y = pts[i - 1].y + 12;
      for (const p of pts) {
        ctx.fillStyle = p.ds.borderColor; ctx.fillRect(a.right + 4, p.y - 1, 8, 3);
        ctx.fillStyle = '#172331'; ctx.textAlign = 'left'; ctx.fillText(p.ds.label.replace('SSP', ''), a.right + 15, p.y);
      }
      ctx.restore();
    }
  };
  // Centered 11-year running mean of the valid years (needs at least 6 of 11).
  function smooth(arr) {
    return arr.map((_, i) => {
      let s = 0, n = 0;
      for (let j = Math.max(0, i - 5); j <= Math.min(arr.length - 1, i + 5); j++) if (arr[j] != null) { s += arr[j]; n++; }
      return n >= 6 && arr[i] !== undefined ? s / n : null;
    });
  }

  async function drawChart(id) {
    const t = await getChunk('trends', id); const lake = t && t[id];
    if (!lake || state.selected !== id || !$('lake-chart')) return;
    const m = METRIC[state.metric]; const k = scaleOf(m.key);
    $('chart-title').textContent = m.label + (m.date ? '' : ' (' + m.unit + ')') + ', ' + (state.smooth ? '11-year running mean' : 'every year') + ', 1995–2099';
    $('lake-chart').setAttribute('aria-label', m.label + ' for ' + byId[id].props.name + ' under four scenarios, 1995 to 2099');
    const datasets = C.scenarios.filter((s) => lake[s.key]).map((s) => {
      const raw = lake[s.key][m.key].map((v) => (v == null ? null : v * k));
      const ys = state.smooth ? smooth(raw) : raw;
      return { label: s.label, borderColor: s.color, backgroundColor: s.color,
        borderWidth: s.key === state.scenario ? 2.6 : 1.3, pointRadius: 0, pointHitRadius: 6, spanGaps: false, tension: 0,
        order: s.key === state.scenario ? 0 : 1, data: lake.years.map((y, i) => ({ x: y, y: ys[i] })) };
    });
    if (chart) chart.destroy();
    chart = new Chart($('lake-chart'), {
      type: 'line', data: { datasets }, plugins: [windowPlugin, endLabelPlugin],
      options: {
        responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
        layout: { padding: { right: 44, top: 4 } },
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: { type: 'linear', min: 1995, max: 2099, ticks: { stepSize: 20, callback: (v) => String(v), font: { family: 'Inter' } }, grid: { color: '#eef1f3' } },
          y: { grid: { color: '#eef1f3' }, ticks: { font: { family: 'Inter' }, callback: (v) => (m.date ? seasonDate(v) : v) } }
        },
        plugins: {
          legend: { display: false },
          tooltip: { itemSort: (a, b) => a.datasetIndex - b.datasetIndex, callbacks: {
            title: (it) => (m.date ? 'Winter ending ' : '') + it[0].parsed.x,
            label: (it) => it.dataset.label + ': ' + (it.parsed.y == null ? (m.date ? 'no lasting ice' : '–') : m.date ? seasonDate(it.parsed.y) : fmt(it.parsed.y, m.digits) + ' ' + m.unit) } }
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
  function seg(el, items, current, onPick) {
    el.innerHTML = items.map((it) => '<button role="radio" data-value="' + it.value + '" aria-checked="' + (it.value === current) + '" title="' + esc(it.title || '') + '">' + it.label + '</button>').join('');
    el.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      el.querySelectorAll('button').forEach((x) => x.setAttribute('aria-checked', String(x === b))); onPick(b.dataset.value);
    }));
  }
  function setSeg(el, value) { el.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.value === value))); }
  // Value mode adds the baseline period; change mode cannot show it.
  function buildPeriods() {
    const list = (state.mode === 'value' ? [BASE_PERIOD] : []).concat(C.periods);
    if (!list.some((p) => p.key === state.period)) state.period = 'end';
    $('period').className = 'seg seg-' + list.length;
    seg($('period'), list.map((p) => ({ value: p.key, label: p.label + '<br><small>' + p.years.replace(/^(\d{4})–\d\d(\d\d)$/, '$1–$2') + '</small>' })), state.period, (v) => { state.period = v; refresh(); });
  }
  function setMode(mode) {
    state.mode = mode; setSeg($('mode'), mode); buildPeriods();
    $('climate-controls').style.opacity = mode === 'depth' ? 0.45 : 1;
    refresh();
  }
  function initControls() {
    $('mode').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.value)));
    seg($('scenario'), C.scenarios.map((s) => ({ value: s.key, label: s.short, title: s.label + ': ' + s.note })), state.scenario, (v) => { state.scenario = v; scenarioHint(); applyFilters(); });
    buildPeriods();
    const sel = $('variable');
    sel.innerHTML = '<optgroup label="Model explorer variables">' + C.metrics.filter((m) => !m.extra).map((m) => '<option value="' + m.key + '">' + m.label + '</option>').join('') + '</optgroup>' +
      '<optgroup label="Web-app extras">' + C.metrics.filter((m) => m.extra).map((m) => '<option value="' + m.key + '">' + m.label + '</option>').join('') + '</optgroup>';
    sel.value = state.metric;
    sel.addEventListener('change', () => { state.metric = sel.value; $('variable-hint').textContent = METRIC[state.metric].hint; if (state.mode === 'depth') setMode('change'); else refresh(); });
    $('variable-hint').textContent = METRIC[state.metric].hint; scenarioHint();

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

    $('lake-list').innerHTML = lakes.map((l) => '<option value="' + esc(l.props.name + ' — ' + l.props.county + ' (' + l.id + ')') + '">').join('');
    $('search').addEventListener('change', (e) => {
      const v = e.target.value.trim(); const m = v.match(/\((\d{8})\)$/) || v.match(/^(\d{8})$/);
      let id = m && m[1];
      if (!id) { const hit = lakes.find((l) => l.props.name.toLowerCase() === v.toLowerCase()); id = hit && hit.id; }
      if (id && byId[id]) { selectLake(id, true); closeMobileControls(); }
    });
    $('open-about').onclick = () => $('about').showModal();
    $('close-about').onclick = () => $('about').close();
    for (const d of ['about', 'welcome']) $(d).addEventListener('click', (e) => { if (e.target === $(d)) $(d).close(); });
    $('toggle-controls').onclick = () => { const o = $('controls').classList.toggle('open'); $('toggle-controls').setAttribute('aria-expanded', String(o)); };
    $('nav-colab').href = $('about-colab').href = C.colabUrl;
    $('nav-github').href = C.siteRepo || C.modelRepo; $('about-github').href = C.modelRepo;
    $('services-list').innerHTML =
      '<li>County boundaries, queried live: <code>' + esc(C.countiesService) + '/query</code></li>' +
      (C.agolLakesLayer ? '<li>Lake results, hosted feature layer queried with ArcGIS REST: <code>' + esc(C.agolLakesLayer) + '</code></li>' : '<li>Lake results: static GeoJSON/JSON files in this site\'s <code>data/</code> folder.</li>') +
      '<li>Basemaps: Esri Light Gray Canvas, Topographic and World Imagery (ArcGIS tile services); OpenStreetMap.</li>';
  }
  function closeMobileControls() { $('controls').classList.remove('open'); $('toggle-controls').setAttribute('aria-expanded', 'false'); }
  function scenarioHint() { $('scenario-hint').textContent = SCEN[state.scenario].label + ': ' + SCEN[state.scenario].note.toLowerCase() + '.'; }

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
        : 'Development data: climate results are loaded for ' + n + ' of ' + lakes.length.toLocaleString() + ' lakes. Lakes without results appear as hollow circles.';
    }
    if (n === 0) state.mode = 'depth';
    buildScales(); initMap(); makeMarkers(); initControls();
    setSeg($('mode'), state.mode); setSeg($('scenario'), state.scenario); $('variable').value = state.metric; $('variable-hint').textContent = METRIC[state.metric].hint;
    $('climate-controls').style.opacity = state.mode === 'depth' ? 0.45 : 1;
    fitState();
    await applyFilters();
    $('loading').hidden = true;
    if (initialLake && byId[initialLake]) selectLake(initialLake, true); else maybeWelcome();
  }
  start().catch((err) => { $('loading').hidden = true; const b = $('dev-banner'); b.hidden = false; b.textContent = 'Could not load data: ' + err.message; console.error(err); });
})();
