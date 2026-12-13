// Site configuration. Edit here; app.js reads these values.
window.APP_CONFIG = {
  // Optional ArcGIS Online hosted feature layer built from data/agol_lake_scenarios.csv.
  // Paste its layer URL (ending in /FeatureServer/0) to run filters as ArcGIS REST queries.
  // Leave null to filter the local data in the browser.
  agolLakesLayer: null,

  // Public ArcGIS REST service for county boundaries (Esri Living Atlas).
  countiesService: 'https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services/USA_Counties_Generalized_Boundaries/FeatureServer/0',

  siteRepo: 'https://github.com/Sandesh710/mn-lake-futures',
  colabUrl: 'https://colab.research.google.com/github/Sandesh710/flake-explorer/blob/main/Run_FLake.ipynb',
  modelRepo: 'https://github.com/Sandesh710/flake-explorer',

  scenarios: [
    { key: 'ssp126', label: 'SSP1-2.6', short: '1-2.6', color: '#257de0', note: 'Strong emission cuts' },
    { key: 'ssp245', label: 'SSP2-4.5', short: '2-4.5', color: '#f79420', note: 'Middle of the road' },
    { key: 'ssp370', label: 'SSP3-7.0', short: '3-7.0', color: '#e71d25', note: 'High emissions' },
    { key: 'ssp585', label: 'SSP5-8.5', short: '5-8.5', color: '#951b1e', note: 'Very high emissions' }
  ],
  periods: [
    { key: 'near', label: 'Near', years: '2020–2040' },
    { key: 'mid', label: 'Mid', years: '2050–2070' },
    { key: 'end', label: 'End', years: '2080–2099' },
    { key: 'fut', label: 'All', years: '2015–2099' }
  ],
  // Map class breaks for 'Projected value' mode, light to dark.
  seqWarm: ['#ffeda0', '#fed976', '#feb24c', '#fd8d3c', '#f03b20', '#bd0026', '#800026'],
  seqIce: ['#deebf7', '#c6dbef', '#9ecae1', '#6baed6', '#4292c6', '#2171b5', '#08306b'],
  polygonZoom: 11,
  // warm: +1 if an increase is the warming direction, -1 if a decrease is (used for map colors only).
  metrics: [
    { key: 'open_water_temperature_c', warmWord: 'warmer', label: 'Open-water temperature', unit: '°C', digits: 2, warm: 1, sym: 'ΔT',
      hint: 'Mean mixed-layer temperature over all ice-free days of the year.' },
    { key: 'open_water_days', warmWord: 'longer', label: 'Open-water duration', unit: 'days', digits: 1, warm: 1,
      hint: 'All ice-free days in the calendar year.' },
    { key: 'ice_on_season_day', warmWord: 'later freeze-up', label: 'Ice-on date', unit: 'days', digits: 1, warm: 1, date: true,
      hint: 'First lasting ice (3+ days ≥ 1 cm). Positive change = later freeze-up.' },
    { key: 'ice_off_season_day', warmWord: 'earlier ice-off', label: 'Ice-off date', unit: 'days', digits: 1, warm: -1, date: true,
      hint: 'Final break-up after the last lasting ice. Negative change = earlier ice-off.' },
    { key: 'extra_ice_cover_days', warmWord: 'fewer ice days', label: 'Ice-cover days', unit: 'days', digits: 1, warm: -1, extra: true,
      hint: 'Web-app extra: days with ice ≥ 1 cm per July–June winter.' },
    { key: 'extra_max_ice_thickness_m', warmWord: 'thinner ice', label: 'Maximum ice thickness', unit: 'cm', scale: 100, digits: 1, warm: -1, extra: true,
      hint: 'Web-app extra: thickest modeled ice each winter.' },
    { key: 'extra_summer_surface_temperature_c', warmWord: 'warmer', label: 'Summer surface temperature', unit: '°C', digits: 2, warm: 1, extra: true,
      hint: 'Web-app extra: mean surface temperature, June–August.' }
  ],
  // Change scale: blue = opposite of the warming direction, gray = about zero, then five warming steps (light to dark red).
  diverging: ['#4393c3', '#efefef', '#fddbc7', '#f4a582', '#d6604d', '#b2182b', '#67001f'],
  depthBreaks: [0, 1, 2, 3, 5, 8, 12, 20, 60],
  depthColors: ['#440154', '#46327e', '#365c8d', '#277f8e', '#1fa187', '#4ac16d', '#a0da39', '#fde725'],
  areaBreaks: [0.5, 2, 10],
  areaLabels: ['≤ 0.5', '0.5–2', '2–10', '> 10'],
  areaRadii: [3, 4.2, 5.6, 7.4]
};
