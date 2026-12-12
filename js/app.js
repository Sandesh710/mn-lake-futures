/* Minnesota Lake Climate Futures — Leaflet web map over precomputed FLake results. */
(function () {
  'use strict';
  const C = window.APP_CONFIG;
  const $ = (id) => document.getElementById(id);
  const METRIC = Object.fromEntries(C.metrics.map((m) => [m.key, m]));
  const SCEN = Object.fromEntries(C.scenarios.map((s) => [s.key, s]));

  const state = {
    mode: 'change', scenario: 'ssp245', metric: 'open_water_days', period: 'end',
    filters: { dmin: null, dmax: null, areas: new Set([0, 1, 2, 3]), county: '', icefree: 0 },
    selected: null
  };
  let lakes = [];            // [{id, props, latlng, marker}]
  let byId = {};
  let summary = { meta: {}, lakes: {} };
  let visible = new Set();
  let scales = {};
  let map, lakeLayer, outlineLayer, countyLayer = null, countyGeo = null, legendCtl, chart = null;
  const chunkCache = { trends: {}, outlines: {} };

  // ---------- helpers ----------
  const fmt = (v, d) => (v == null || !isFinite(v) ? '–' : Number(v).toFixed(d));
  const signed = (v, d) => (v == null || !isFinite(v) ? '–' : (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(d));
  const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };
  const quantile = (a, q) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))]; };
  const niceCeil = (x) => { if (!(x > 0)) return 1; const p = Math.pow(10, Math.floor(Math.log10(x))); for (const f of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (f * p >= x) return f * p; return 10 * p; };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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
  const areaClass = (a) => { let i = 0; while (i < C.areaBreaks.length && a > C.areaBreaks[i]) i++; return i; };
  const depthColor = (d) => { for (let i = 0; i < C.depthColors.length; i++) if (d <= C.depthBreaks[i + 1]) return C.depthColors[i]; return C.depthColors[C.depthColors.length - 1]; };

  // summary.json stores, per lake and scenario, one array per metric [base, d_near, d_mid, d_end, sen]
  // (in meta.metrics order) followed by [icefree base, near, mid, end]. Expand on demand.
  const entryCache = new Map();
  function entryOf(id, scen) {
    const key = id + scen; if (entryCache.has(key)) return entryCache.get(key);
    const a = summary.lakes[id] && summary.lakes[id][scen]; let o = null;
    if (a) {
      o = {};
      summary.meta.metrics.forEach((k, i) => { const v = a[i]; o[k] = { base: v[0], d_near: v[1], d_mid: v[2], d_end: v[3], sen: v[4] }; });
      const f = a[a.length - 1]; o.icefree_share = { base: f[0], near: f[1], mid: f[2], end: f[3] };
    }
    entryCache.set(key, o); return o;
  }
  function changeOf(id, scen = state.scenario, metric = state.metric, period = state.period) {
    const x = entryOf(id, scen); const e = x && x[metric];
    const v = e ? e['d_' + period] : null;
    return v == null ? null : v * scaleOf(metric);
  }
  function icefreeEnd(id, scen = state.scenario) {
    const e = entryOf(id, scen);
    return e ? e.icefree_share.end : null;
  }

  // Fixed class breaks per variable across all scenarios and periods, so colors compare honestly.
  function buildScales() {
    for (const m of C.metrics) {
      const vals = [];
      for (const id in summary.lakes) for (const s of C.scenarios) for (const p of C.periods) {
        const v = changeOf(id, s.key, m.key, p.key); if (v != null) vals.push(Math.abs(v));
      }
      // Nearly all changes point in the warming direction, so: one class for the opposite direction,
      // a near-zero class, then five equal warming steps sized from the 95th percentile (fixed across
      // scenarios and periods so colors compare honestly).
      const step = niceCeil((quantile(vals, 0.95) || 1) / 4);
      const edges = [-step / 4, step / 4, step, 2 * step, 3 * step, 4 * step];
      const digits = edges.every((e) => Math.abs(e - Math.round(e)) < 1e-9) ? 0 : edges.every((e) => Math.abs(e * 10 - Math.round(e * 10)) < 1e-6) ? 1 : 2;
      scales[m.key] = { step, edges, digits };
    }
  }
  function divergingColor(metric, v) {
    const s = scales[metric]; const w = v * METRIC[metric].warm; let i = 0;
    while (i < s.edges.length && w >= s.edges[i]) i++;
    return C.diverging[i];
  }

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
    map.createPane('outline').style.zIndex = 390;
    lakeLayer = L.layerGroup().addTo(map);
    outlineLayer = L.layerGroup().addTo(map);
    const home = L.control({ position: 'topleft' });
    home.onAdd = () => { const b = L.DomUtil.create('button', 'btn small'); b.textContent = 'Minnesota'; b.title = 'Back to statewide view';
      L.DomEvent.on(b, 'click', (e) => { L.DomEvent.stop(e); fitState(); }); return b; };
    home.addTo(map);
    legendCtl = L.control({ position: 'bottomright' });
    legendCtl.onAdd = () => L.DomUtil.create('div', 'legend');
    legendCtl.addTo(map);
  }

  function fitState() { map.fitBounds(L.latLngBounds(lakes.map((l) => l.latlng)), { padding: [20, 20] }); }

  function makeMarkers() {
    for (const L0 of lakes) {
      const m = L.circleMarker(L0.latlng, { radius: C.areaRadii[areaClass(L0.props.area_km2)], weight: 0.6, color: '#33414a', fillOpacity: 0.92 });
      m.bindTooltip(() => tooltipHtml(L0.id), { className: 'lake-tip', direction: 'top', offset: [0, -4] });
      m.on('click', () => selectLake(L0.id, true));
      L0.marker = m;
    }
  }
  function tooltipHtml(id) {
    const p = byId[id].props;
    let s = '<b>' + esc(p.name) + '</b> · ' + esc(p.county) + '<br>Mean depth ' + fmt(p.depth_m, 1) + ' m · ' + fmt(p.area_km2, 2) + ' km²';
    if (state.mode === 'change') {
      const m = METRIC[state.metric]; const v = changeOf(id);
      s += '<br>' + m.label + ': ' + (v == null ? 'no result' : signed(v, m.digits) + ' ' + m.unit);
    }
    return s;
  }

  function styleMarkers() {
    for (const L0 of lakes) {
      const on = visible.has(L0.id);
      if (!on) { lakeLayer.removeLayer(L0.marker); continue; }
      let fill, hollow = false;
      if (state.mode === 'depth') fill = depthColor(L0.props.depth_m);
      else { const v = changeOf(L0.id); if (v == null) hollow = true; else fill = divergingColor(state.metric, v); }
      L0.marker.setStyle(hollow ? { fillOpacity: 0, color: '#7b878e', weight: 1 } : { fillColor: fill, fillOpacity: 0.92, color: '#33414a', weight: 0.6 });
      if (!lakeLayer.hasLayer(L0.marker)) lakeLayer.addLayer(L0.marker);
    }
    if (state.selected && byId[state.selected].marker && visible.has(state.selected)) byId[state.selected].marker.bringToFront();
  }

  function renderLegend() {
    const el = legendCtl.getContainer();
    const sizes = '<div class="sizes">' + C.areaRadii.map((r, i) => '<span class="row"><i class="dot" style="width:' + 2 * r + 'px;height:' + 2 * r + 'px"></i>' + C.areaLabels[i] + '</span>').join('') + '</div><div class="hint">Surface area, km²</div>';
    if (state.mode === 'depth') {
      el.innerHTML = '<h4>Mean depth (m)</h4>' + C.depthColors.map((c, i) => '<div class="row"><i style="background:' + c + '"></i>' + C.depthBreaks[i] + '–' + C.depthBreaks[i + 1] + '</div>').join('') + sizes;
      return;
    }
    const m = METRIC[state.metric]; const s = scales[state.metric];
    const e = s.edges; const lo = [-Infinity, ...e]; const hi = [...e, Infinity];
    const rows = [];
    for (let i = C.diverging.length - 1; i >= 0; i--) {
      // edges are in the warming direction; convert back to the variable's own sign for labels
      const a = lo[i] * m.warm, b = hi[i] * m.warm; const [x, y] = a < b ? [a, b] : [b, a];
      const d = s.digits;
      const lbl = !isFinite(x) ? '< ' + signed(y, d) : !isFinite(y) ? '> ' + signed(x, d) : (i === 1 ? 'about 0 (' + signed(x, d) + ' to ' + signed(y, d) + ')' : signed(x, d) + ' to ' + signed(y, d));
      rows.push('<div class="row"><i style="background:' + C.diverging[i] + '"></i>' + lbl + '</div>');
    }
    const per = C.periods.find((p) => p.key === state.period);
    el.innerHTML = '<h4>Change in ' + m.label.toLowerCase() + ' (' + m.unit + ')</h4><div class="hint">' + SCEN[state.scenario].label + ', ' + per.years + ' vs 1995–2014</div>' +
      rows.join('') +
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
      if (f.icefree > 0) { const s = icefreeEnd(L0.id); if (s == null || s * 100 < f.icefree) continue; }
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
    if (f.icefree > 0) w.push('icefree_end >= ' + (f.icefree / 100));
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
    } else { ids = localFilter(); $('s-engine').textContent = 'Filtered in the browser.'; }
    if (seq !== filterSeq) return;
    visible = ids; refresh();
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
    const m = METRIC[state.metric];
    const vals = [...visible].map((id) => changeOf(id)).filter((v) => v != null);
    $('s-median').textContent = vals.length ? signed(median(vals), m.digits) + ' ' + m.unit : '–';
    $('s-median-lbl').textContent = 'median change' + (vals.length < visible.size ? ' (' + vals.length + ' with results)' : '');
  }

  // ---------- county layer from a live ArcGIS REST service ----------
  async function loadCounties() {
    const q = C.countiesService + '/query?' + new URLSearchParams({ where: "STATE_NAME = 'Minnesota'", outFields: 'NAME,FIPS', outSR: '4326', geometryPrecision: '4', f: 'geojson' });
    $('county-status').textContent = 'Loading counties from ArcGIS REST…';
    const r = await fetch(q); if (!r.ok) throw new Error('HTTP ' + r.status);
    countyGeo = await r.json();
    countyLayer = L.geoJSON(countyGeo, { pane: 'counties', style: () => ({ weight: 0.8, color: '#6b7780', fillOpacity: 0.55 }),
      onEachFeature: (ft, layer) => layer.bindTooltip(() => countyTip(ft.properties.FIPS, ft.properties.NAME), { sticky: true, className: 'lake-tip' }) });
    $('county-status').textContent = countyGeo.features.length + ' counties loaded live. Color = median change of the lakes shown in each county.';
  }
  function countyStats() {
    const g = {};
    for (const id of visible) { const v = changeOf(id); const f = byId[id].props.fips; (g[f] = g[f] || []).push(v); }
    return g;
  }
  function countyTip(fips, name) {
    const a = (countyStats()[fips] || []); const v = a.filter((x) => x != null); const m = METRIC[state.metric];
    return '<b>' + esc(name) + '</b><br>' + a.length + ' lakes shown' + (state.mode === 'change' ? '<br>Median change: ' + (v.length ? signed(median(v), m.digits) + ' ' + m.unit : 'no results') : '');
  }
  function styleCounties() {
    if (!countyLayer) return;
    const g = countyStats();
    countyLayer.setStyle((ft) => {
      const v = (g[ft.properties.FIPS] || []).filter((x) => x != null);
      const fill = state.mode === 'change' && v.length ? divergingColor(state.metric, median(v)) : '#ffffff';
      return { weight: 0.8, color: '#6b7780', fillColor: fill, fillOpacity: state.mode === 'change' && v.length ? 0.55 : 0.05 };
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
    state.selected = id; $('panel').hidden = false; writeHash();
    renderPanel(id);
    map.invalidateSize();   // the panel narrows the map; measure before zooming
    outlineLayer.clearLayers();
    const L0 = byId[id];
    L.circleMarker(L0.latlng, { radius: 9, color: '#111', weight: 2, fill: false, pane: 'outline', interactive: false }).addTo(outlineLayer);
    const oc = L0.props.outline ? await getChunk('outlines', id) : null;
    const ft = oc && oc.features.find((f) => f.properties.id === id);
    if (state.selected !== id) return;
    if (ft) {
      const g = L.geoJSON(ft, { pane: 'outline', style: { color: '#0b3d91', weight: 2, fillColor: '#4a90d9', fillOpacity: 0.35 }, interactive: false }).addTo(outlineLayer);
      if (fly) map.flyToBounds(g.getBounds(), { padding: [40, 40], maxZoom: 15, duration: 0.8 });
    } else if (fly) map.flyTo(L0.latlng, 12, { duration: 0.8 });
  }
  function closePanel() {
    state.selected = null; $('panel').hidden = true; outlineLayer.clearLayers(); writeHash();
    if (chart) { chart.destroy(); chart = null; }
    setTimeout(() => map.invalidateSize(), 50);
  }

  function renderPanel(id) {
    const p = byId[id].props; const res = summary.lakes[id]; const sc = SCEN[state.scenario];
    const traits = [['Mean depth', fmt(p.depth_m, 1) + ' m'], ['Max depth', fmt(p.max_depth_m, 1) + ' m'], ['Area', fmt(p.area_km2, 2) + ' km²'],
      ['Fetch', p.fetch_m == null ? '–' : (p.fetch_m / 1000).toFixed(2) + ' km'], ['Secchi depth', fmt(p.secchi_m, 1) + ' m'], ['Light extinction', fmt(p.kd_m, 2) + ' m⁻¹']];
    let html = '<button id="close-panel-2" class="panel-close" aria-label="Close lake details">×</button>' +
      '<h2>' + esc(p.name) + '</h2><p class="sub">' + esc(p.county) + ' County · ID ' + id + (p.outline ? '' : ' · outline unavailable') + '</p>' +
      '<div class="traits">' + traits.map((t) => '<div class="trait"><b>' + t[1] + '</b><span>' + t[0] + '</span></div>').join('') + '</div>';
    if (!entryOf(id, state.scenario)) {
      html += '<p class="note">Climate results for this lake are not loaded yet.</p>';
    } else {
      const r = entryOf(id, state.scenario);
      html += '<h3>' + sc.label + ': change from 1995–2014</h3><table class="stats-table"><thead><tr><th>Variable</th><th>1995–2014</th><th>Near</th><th>Mid</th><th>End</th><th>Trend /decade</th></tr></thead><tbody>';
      for (const m of C.metrics) {
        const e = r[m.key]; const k = scaleOf(m.key);
        const base = m.date ? seasonDate(e.base) : fmt(e.base == null ? null : e.base * k, m.digits);
        const cells = ['near', 'mid', 'end'].map((w) => '<td>' + signed(e['d_' + w] == null ? null : e['d_' + w] * k, m.digits) + '</td>').join('');
        html += '<tr data-metric="' + m.key + '" class="' + (m.extra ? 'extra ' : '') + (m.key === state.metric ? 'sel' : '') + '" style="cursor:pointer"><td>' + m.label + (m.extra ? ' *' : '') + ' <span class="hint">' + m.unit + '</span></td><td>' + base + '</td>' + cells + '<td>' + signed(e.sen == null ? null : e.sen * k, m.digits) + '</td></tr>';
      }
      const s = r.icefree_share;
      html += '<tr><td>Winters without lasting ice</td>' + ['base', 'near', 'mid', 'end'].map((w) => '<td>' + (s[w] == null ? '–' : Math.round(s[w] * 100) + '%') + '</td>').join('') + '<td></td></tr></tbody></table>';
      html += '<p class="note">Near 2020–2040 · Mid 2050–2070 · End 2080–2099. Trend = Sen slope 2015–2099. Ice dates: winters without lasting ice are omitted. * Web-app extra. Click a row to map it.</p>';
      html += '<h3 id="chart-title"></h3><div class="chart-box"><canvas id="lake-chart" role="img"></canvas></div>';
    }
    html += '<div class="actions"><a class="btn primary" href="' + C.colabUrl + '" target="_blank" rel="noopener">Run this lake in Colab</a>' +
      (res ? '<button class="btn" id="dl-csv">Download yearly data (CSV)</button>' : '') + '</div>' +
      '<p class="note">In Colab, search for ID <b>' + id + '</b> to run the full model with your own settings.</p>';
    $('panel-body').innerHTML = html;
    $('close-panel-2').onclick = closePanel;
    $('panel-body').querySelectorAll('tr[data-metric]').forEach((tr) => tr.addEventListener('click', () => { state.metric = tr.dataset.metric; $('variable').value = state.metric; setMode('change'); }));
    if (res) { $('dl-csv').onclick = () => downloadCsv(id); drawChart(id); }
  }

  // Shaded reference windows, as in the model explorer's annual figures.
  const windowPlugin = {
    id: 'windows',
    beforeDatasetsDraw(c) {
      const { ctx, chartArea: a, scales: { x } } = c; if (!a) return;
      const wins = [[1995, 2014, 'Baseline', 'rgba(120,130,140,0.12)'], [2020, 2040, 'Near', 'rgba(27,100,190,0.07)'], [2050, 2070, 'Mid', 'rgba(27,100,190,0.07)'], [2080, 2099, 'End', 'rgba(27,100,190,0.07)']];
      ctx.save(); ctx.font = '11px system-ui, sans-serif'; ctx.fillStyle = '#555f66';
      for (const [s, e, lbl, col] of wins) {
        const x0 = x.getPixelForValue(s - 0.5), x1 = x.getPixelForValue(e + 0.5);
        ctx.fillStyle = col; ctx.fillRect(x0, a.top, x1 - x0, a.bottom - a.top);
        ctx.fillStyle = '#555f66'; ctx.textAlign = 'center'; ctx.fillText(lbl, (x0 + x1) / 2, a.top + 11);
      }
      ctx.restore();
    }
  };
  // Direct labels at each line's end (text in ink color, colored tick for identity).
  const endLabelPlugin = {
    id: 'endLabels',
    afterDatasetsDraw(c) {
      const { ctx, chartArea: a } = c; ctx.save(); ctx.font = '11px system-ui, sans-serif'; ctx.textBaseline = 'middle';
      const placed = [];
      c.data.datasets.forEach((ds, i) => {
        const meta = c.getDatasetMeta(i); if (meta.hidden) return;
        let pt = null; for (let j = meta.data.length - 1; j >= 0; j--) if (ds.data[j] && ds.data[j].y != null) { pt = meta.data[j]; break; }
        if (!pt) return;
        let y = pt.y; for (const py of placed) if (Math.abs(py - y) < 12) y = py + (y >= py ? 12 : -12);
        placed.push(y);
        ctx.fillStyle = ds.borderColor; ctx.fillRect(a.right + 4, y - 1, 8, 3);
        ctx.fillStyle = '#191919'; ctx.textAlign = 'left'; ctx.fillText(ds.label.replace('SSP', ''), a.right + 15, y);
      });
      ctx.restore();
    }
  };

  async function drawChart(id) {
    const t = await getChunk('trends', id); const lake = t && t[id];
    if (!lake || state.selected !== id || !$('lake-chart')) return;
    const m = METRIC[state.metric]; const k = scaleOf(m.key);
    $('chart-title').textContent = m.label + ' (' + (m.date ? 'date' : m.unit) + '), every year, all scenarios';
    $('lake-chart').setAttribute('aria-label', m.label + ' for ' + byId[id].props.name + ' under four scenarios, 1995 to 2099');
    const datasets = C.scenarios.filter((s) => lake[s.key]).map((s) => ({
      label: s.label, borderColor: s.color, backgroundColor: s.color,
      borderWidth: s.key === state.scenario ? 2.5 : 1.4, pointRadius: 0, pointHitRadius: 6, spanGaps: false, tension: 0,
      order: s.key === state.scenario ? 0 : 1,
      data: lake.years.map((y, i) => ({ x: y, y: lake[s.key][m.key][i] == null ? null : lake[s.key][m.key][i] * k }))
    }));
    if (chart) chart.destroy();
    chart = new Chart($('lake-chart'), {
      type: 'line', data: { datasets }, plugins: [windowPlugin, endLabelPlugin],
      options: {
        responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
        layout: { padding: { right: 44, top: 4 } },
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: { type: 'linear', min: 1995, max: 2099, ticks: { stepSize: 20, callback: (v) => String(v) }, grid: { color: '#eef1f3' } },
          y: { grid: { color: '#eef1f3' }, ticks: { callback: (v) => (m.date ? seasonDate(v) : v) } }
        },
        plugins: {
          legend: { position: 'top', labels: { boxWidth: 12, boxHeight: 3, font: { size: 11 }, sort: (a, b) => a.datasetIndex - b.datasetIndex } },
          tooltip: { callbacks: {
            title: (it) => (m.date ? 'Winter ending ' : '') + it[0].parsed.x,
            label: (it) => it.dataset.label + ': ' + (it.parsed.y == null ? 'no lasting ice' : m.date ? seasonDate(it.parsed.y) : fmt(it.parsed.y, m.digits) + ' ' + m.unit) } }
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
  function setMode(mode) {
    state.mode = mode; setSeg($('mode'), mode);
    $('climate-controls').style.opacity = mode === 'depth' ? 0.45 : 1;
    applyFilters();
  }
  function initControls() {
    $('mode').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.value)));
    seg($('scenario'), C.scenarios.map((s) => ({ value: s.key, label: s.short, title: s.label + ': ' + s.note })), state.scenario, (v) => { state.scenario = v; scenarioHint(); applyFilters(); });
    seg($('period'), C.periods.map((p) => ({ value: p.key, label: p.label + '<br><small>' + p.years + '</small>' })), state.period, (v) => { state.period = v; refresh(); });
    const sel = $('variable');
    sel.innerHTML = '<optgroup label="Model explorer variables">' + C.metrics.filter((m) => !m.extra).map((m) => '<option value="' + m.key + '">' + m.label + '</option>').join('') + '</optgroup>' +
      '<optgroup label="Web-app extras">' + C.metrics.filter((m) => m.extra).map((m) => '<option value="' + m.key + '">' + m.label + '</option>').join('') + '</optgroup>';
    sel.value = state.metric;
    sel.addEventListener('change', () => { state.metric = sel.value; $('variable-hint').textContent = METRIC[state.metric].hint; if (state.mode !== 'change') setMode('change'); else refresh(); });
    $('variable-hint').textContent = METRIC[state.metric].hint; scenarioHint();

    $('f-area').insertAdjacentHTML('beforeend', C.areaLabels.map((l, i) => '<label><input type="checkbox" value="' + i + '" checked>' + l + '</label>').join(''));
    $('f-area').addEventListener('change', () => { state.filters.areas = new Set([...$('f-area').querySelectorAll('input:checked')].map((x) => +x.value)); applyFilters(); });
    const num = (v) => (v === '' ? null : +v);
    $('f-dmin').addEventListener('change', (e) => { state.filters.dmin = num(e.target.value); applyFilters(); });
    $('f-dmax').addEventListener('change', (e) => { state.filters.dmax = num(e.target.value); applyFilters(); });
    const counties = [...new Set(lakes.map((l) => l.props.county))].sort();
    $('f-county').insertAdjacentHTML('beforeend', counties.map((c) => '<option>' + esc(c) + '</option>').join(''));
    $('f-county').addEventListener('change', (e) => { state.filters.county = e.target.value; applyFilters(); });
    $('f-icefree').addEventListener('input', (e) => { $('f-icefree-out').textContent = e.target.value + '%'; });
    $('f-icefree').addEventListener('change', (e) => { state.filters.icefree = +e.target.value; applyFilters(); });
    $('f-reset').addEventListener('click', () => {
      state.filters = { dmin: null, dmax: null, areas: new Set([0, 1, 2, 3]), county: '', icefree: 0 };
      $('f-dmin').value = ''; $('f-dmax').value = ''; $('f-county').value = ''; $('f-icefree').value = 0; $('f-icefree-out').textContent = '0%';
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
    $('toggle-controls').onclick = () => { const o = $('controls').classList.toggle('open'); $('toggle-controls').setAttribute('aria-expanded', String(o)); };
    $('services-list').innerHTML =
      '<li>County boundaries, queried live: <code>' + esc(C.countiesService) + '/query</code></li>' +
      (C.agolLakesLayer ? '<li>Lake results, hosted feature layer queried with ArcGIS REST: <code>' + esc(C.agolLakesLayer) + '</code></li>' : '<li>Lake results: static GeoJSON/JSON files in this site\'s <code>data/</code> folder.</li>') +
      '<li>Basemaps: Esri Light Gray Canvas, Topographic and World Imagery (ArcGIS tile services); OpenStreetMap.</li>';
  }
  function closeMobileControls() { $('controls').classList.remove('open'); $('toggle-controls').setAttribute('aria-expanded', 'false'); }
  function scenarioHint() { $('scenario-hint').textContent = SCEN[state.scenario].label + ': ' + SCEN[state.scenario].note.toLowerCase() + '.'; }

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
    if (C.periods.some((p) => p.key === h.get('p'))) state.period = h.get('p');
    if (h.get('mode') === 'depth') state.mode = 'depth';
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
    buildScales(); initMap(); makeMarkers(); initControls();
    if (n === 0 && state.mode === 'change') state.mode = 'depth';
    setSeg($('mode'), state.mode); setSeg($('scenario'), state.scenario); setSeg($('period'), state.period); $('variable').value = state.metric;
    $('climate-controls').style.opacity = state.mode === 'depth' ? 0.45 : 1;
    fitState();
    await applyFilters();
    if (initialLake && byId[initialLake]) selectLake(initialLake, true);
  }
  start().catch((err) => { const b = $('dev-banner'); b.hidden = false; b.textContent = 'Could not load data: ' + err.message; console.error(err); });
})();
