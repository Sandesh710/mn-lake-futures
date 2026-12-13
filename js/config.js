// Site configuration. Edit here; app.js reads these values.
window.APP_CONFIG = {
  // Optional ArcGIS Online hosted feature layer built from data/agol_lake_scenarios.csv.
  // Paste its layer URL (ending in /FeatureServer/0) to run filters as ArcGIS REST queries.
  // Leave null to filter the local data in the browser.
  agolLakesLayer: null,

  // Public ArcGIS REST service for county boundaries (Esri Living Atlas).
  countiesService: 'https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services/USA_Counties_Generalized_Boundaries/FeatureServer/0',

  // Phase B: base URL of the pygeoapi FLake service (OGC API - Features + Processes), e.g.
  // 'https://mn-lake-flake.onrender.com'. Leave null to hide the 'Try your own settings' section.
  flakeService: 'https://mn-lake-flake-200276465385.us-central1.run.app',

  siteRepo: 'https://github.com/Sandesh710/mn-lake-futures',
  colabUrl: 'https://colab.research.google.com/github/Sandesh710/flake-explorer/blob/main/Run_FLake.ipynb',
  modelRepo: 'https://github.com/Sandesh710/flake-explorer',

  // Emissions wording follows the IPCC AR6 scenario descriptions.
  scenarios: [
    { key: 'ssp126', label: 'SSP1-2.6', short: '1-2.6', color: '#257de0', note: 'Low emissions' },
    { key: 'ssp245', label: 'SSP2-4.5', short: '2-4.5', color: '#f79420', note: 'Intermediate emissions' },
    { key: 'ssp370', label: 'SSP3-7.0', short: '3-7.0', color: '#e71d25', note: 'High emissions' },
    { key: 'ssp585', label: 'SSP5-8.5', short: '5-8.5', color: '#951b1e', note: 'Very high emissions' }
  ],
  baseline: { key: 'base', label: 'Baseline', long: 'Baseline', years: '1995–2014' },
  periods: [
    { key: 'near', label: 'Near', long: 'Near term', years: '2020–2040' },
    { key: 'mid', label: 'Mid', long: 'Mid-century', years: '2050–2070' },
    { key: 'end', label: 'End', long: 'End of century', years: '2080–2099' },
    { key: 'fut', label: 'Full', long: 'Full future', years: '2015–2099' }
  ],

  // name = term used by FLake Explorer; short/sub = compact card text.
  // warm: +1 if an increase is the warming direction, -1 if a decrease is (map colors only).
  // up/down = words for a positive/negative change.
  metrics: [
    { key: 'open_water_temperature_c', name: 'Open-water mixed-layer temperature', short: 'Mixed-layer temperature', sub: 'Open-water mean, °C',
      unit: '°C', digits: 2, warm: 1, up: 'warmer', down: 'cooler', icon: 'thermo', yearKind: 'Calendar year',
      def: 'Mean mixed-layer temperature over all open-water days (ice thickness below 1 cm) in each calendar year. A longer ice-free season adds cool spring and autumn days, so this mean can stay flat or fall even while summers warm.' },
    { key: 'open_water_days', name: 'Open-water duration', short: 'Open-water duration', sub: 'Ice-free days per year',
      unit: 'days', digits: 1, warm: 1, up: 'longer', down: 'shorter', icon: 'wave', yearKind: 'Calendar year',
      def: 'All days in the calendar year with modelled ice thickness below 1 cm, including separate ice-free spells.' },
    { key: 'ice_on_season_day', name: 'Ice-on date', short: 'Ice-on date', sub: 'Start of persistent ice',
      unit: 'days', digits: 1, warm: 1, up: 'later', down: 'earlier', date: true, icon: 'freeze', yearKind: 'Winter-ending year',
      def: 'First day of the first persistent ice cover (at least 3 consecutive days with ice of 1 cm or more) in the July–June winter. Winters without persistent ice have no date and are left out of the averages.' },
    { key: 'ice_off_season_day', name: 'Ice-off date', short: 'Ice-off date', sub: 'Final break-up',
      unit: 'days', digits: 1, warm: -1, up: 'later', down: 'earlier', date: true, icon: 'thaw', yearKind: 'Winter-ending year',
      def: 'Final break-up: first day of the first ice-free spell of 3 or more days after the last persistent ice of the July–June winter. Winters without persistent ice have no date and are left out of the averages.' },
    { key: 'extra_ice_cover_days', name: 'Ice-cover duration', short: 'Ice-cover duration', sub: 'Days with ice per winter',
      unit: 'days', digits: 1, warm: -1, up: 'more', down: 'fewer', extra: true, icon: 'ice', yearKind: 'Winter-ending year',
      def: 'Web-app extra: days with ice thickness of 1 cm or more in the July–June winter.' },
    { key: 'extra_max_ice_thickness_m', name: 'Maximum ice thickness', short: 'Max ice thickness', sub: 'Thickest ice per winter',
      unit: 'cm', scale: 100, digits: 1, warm: -1, up: 'thicker', down: 'thinner', extra: true, icon: 'ice', yearKind: 'Winter-ending year',
      def: 'Web-app extra: largest modelled ice thickness in the July–June winter.' },
    { key: 'extra_summer_surface_temperature_c', name: 'Summer lake-surface temperature', short: 'Summer surface temp.', sub: 'June–August mean, °C',
      unit: '°C', digits: 2, warm: 1, up: 'warmer', down: 'cooler', extra: true, icon: 'thermo', yearKind: 'Calendar year',
      def: 'Web-app extra: mean modelled lake-surface temperature from 1 June to 31 August.' }
  ],
  // Change scale: blue = opposite of the warming direction, gray = about zero, then five warming steps.
  diverging: ['#4393c3', '#efefef', '#fddbc7', '#f4a582', '#d6604d', '#b2182b', '#67001f'],
  // Period-mean scales, light to dark.
  seqWarm: ['#ffeda0', '#fed976', '#feb24c', '#fd8d3c', '#f03b20', '#bd0026', '#800026'],
  seqIce: ['#deebf7', '#c6dbef', '#9ecae1', '#6baed6', '#4292c6', '#2171b5', '#08306b'],
  depthBreaks: [0, 1, 2, 3, 5, 8, 12, 20, 60],
  depthColors: ['#440154', '#46327e', '#365c8d', '#277f8e', '#1fa187', '#4ac16d', '#a0da39', '#fde725'],
  areaBreaks: [0.5, 2, 10],
  areaLabels: ['≤ 0.5', '0.5–2', '2–10', '> 10'],
  areaRadii: [3, 4.2, 5.6, 7.4],
  polygonZoom: 10,     // draw real lake outlines from this zoom level
  selectZoom: 11       // never zoom closer than this when a lake is selected
};
