"""pygeoapi process: run FLake for one catalogue lake under one SSP scenario.

The physics, inputs, warm-up and statistics come unchanged from FLake Explorer
(installed in the image at a pinned commit and hash-checked at build time):
  flake.experiments.ExperimentRunner   warm-up 1950-1994, baseline 1995-2014, SSP 2015-2099
  flake.indicators.annual_indicators   accepted annual metrics (noleap calendar)
  flake.trends.sen_slope               Sen slope per decade
Only the lake settings a visitor may change are exposed. Anything omitted keeps the
catalogue default, so a request with no changes reproduces the published results.
"""
import logging
import math
import time
from dataclasses import replace

import numpy as np

from pygeoapi.process.base import BaseProcessor, ProcessorExecuteError

LOGGER = logging.getLogger(__name__)

SCENARIOS = ['ssp126', 'ssp245', 'ssp370', 'ssp585']
WINDOWS = {'base': (1995, 2014), 'near': (2020, 2040), 'mid': (2050, 2070), 'end': (2080, 2099), 'fut': (2015, 2099)}
METRICS = ['open_water_temperature_c', 'open_water_days', 'ice_on_season_day', 'ice_off_season_day',
           'extra_ice_cover_days', 'extra_max_ice_thickness_m', 'extra_summer_surface_temperature_c']
# Bounds keep requests physically sensible and the run time predictable.
LIMITS = {'mean_depth_m': (0.5, 100.0), 'fetch_m': (10.0, 100000.0), 'snow_retention': (0.0, 1.0),
          'light_extinction_m_inv': (0.05, 20.0)}


def _schema(kind, title, description, minimum=None, maximum=None, enum=None, default=None):
    schema = {'type': kind}
    if minimum is not None:
        schema['minimum'] = minimum
    if maximum is not None:
        schema['maximum'] = maximum
    if enum:
        schema['enum'] = enum
    if default is not None:
        schema['default'] = default
    return {'title': title, 'description': description, 'schema': schema, 'minOccurs': 0, 'maxOccurs': 1}


PROCESS_METADATA = {
    'version': '1.0.0',
    'id': 'flake-lake-simulation',
    'title': {'en': 'FLake lake simulation, 1950-2099'},
    'description': {'en': 'Runs the FLake lake model (Python implementation in FLake Explorer) for one Minnesota '
                          'lake with GFDL-ESM4 daily forcing: warm-up 1950-1994, baseline 1995-2014 and one SSP '
                          'scenario 2015-2099. Returns annual open-water mixed-layer temperature, open-water '
                          'duration, ice-on and ice-off dates (plus three web-app extras) and their period '
                          'statistics. Omitted settings keep the catalogue defaults.'},
    'jobControlOptions': ['sync-execute', 'async-execute'],
    'keywords': ['FLake', 'lake model', 'ice phenology', 'climate change', 'Minnesota', 'CMIP6'],
    'links': [{'type': 'text/html', 'rel': 'about', 'title': 'FLake Explorer',
               'href': 'https://github.com/Sandesh710/flake-explorer', 'hreflang': 'en-US'}],
    'inputs': {
        'lake_id': {'title': 'Lake DOW number', 'description': 'Eight-digit Minnesota DNR lake ID, e.g. 10000200.',
                    'schema': {'type': 'string', 'pattern': '^[0-9]{8}$'}, 'minOccurs': 1, 'maxOccurs': 1},
        'scenario': _schema('string', 'Climate scenario', 'Shared Socioeconomic Pathway for 2015-2099.',
                            enum=SCENARIOS, default='ssp245'),
        'mean_depth_m': _schema('number', 'Mean depth (m)', 'Lake mean depth used by FLake.', *LIMITS['mean_depth_m']),
        'fetch_m': _schema('number', 'Fetch (m)', 'Wind fetch.', *LIMITS['fetch_m']),
        'snow_retention': _schema('number', 'Snow retention (0-1)', 'Share of raw snowfall kept on the ice. '
                                  'Default: area-dependent value from the lake catalogue.', *LIMITS['snow_retention']),
        'snow': _schema('boolean', 'Snow module', 'false gives bare-ice thermodynamics (lake ice still forms).', default=True),
        'sediments': _schema('boolean', 'Sediment module', 'Bottom-sediment heat exchange.', default=True),
        'light_extinction_m_inv': _schema('number', 'Constant light extinction (1/m)', 'Replace the supplied daily '
                                          'light extinction with one constant value. Omit to keep the supplied values.',
                                          *LIMITS['light_extinction_m_inv'])
    },
    'outputs': {
        'simulation': {'title': 'Annual results and statistics',
                       'description': 'Annual values 1995-2099, period means and changes vs 1995-2014, Sen slopes '
                                      '2015-2099, settings used and provenance.',
                       'schema': {'type': 'object', 'contentMediaType': 'application/json'}}
    },
    'example': {'inputs': {'lake_id': '10000200', 'scenario': 'ssp245', 'mean_depth_m': 3.0}}
}

_RUNNER = None


def _runner():
    """One input store and runner per worker process (weather bundles are cached on disk)."""
    global _RUNNER
    if _RUNNER is None:
        from flake.data_access import InputStore
        from flake.experiments import ExperimentRunner
        _RUNNER = ExperimentRunner(InputStore())
    return _RUNNER


def _extras(daily):
    """Web-app extras, identical to the batch run used for the published results."""
    from flake.indicators import noleap_dates
    d = daily.set_index('date')
    rows = []
    for year in range(1995, 2100):
        w = d['ice_thickness_m'].reindex(noleap_dates('{}-07-01'.format(year - 1), '{}-06-30'.format(year)))
        s = d['surface_temperature_c'].reindex(noleap_dates('{}-06-01'.format(year), '{}-08-31'.format(year)))
        complete = bool(w.notna().all())
        rows.append({'extra_ice_cover_days': float((w >= .01).sum()) if complete else np.nan,
                     'extra_max_ice_thickness_m': float(w.max()) if complete else np.nan,
                     'extra_summer_surface_temperature_c': float(s.mean()) if bool(s.notna().all()) else np.nan})
    return rows


def _number(data, key):
    if data.get(key) is None:
        return None
    try:
        value = float(data[key])
    except (TypeError, ValueError):
        raise ProcessorExecuteError('{} must be a number.'.format(key))
    lo, hi = LIMITS[key]
    if not math.isfinite(value) or not lo <= value <= hi:
        raise ProcessorExecuteError('{} must be between {} and {}.'.format(key, lo, hi))
    return value


def _flag(data, key):
    value = data.get(key, True)
    if isinstance(value, str):
        value = value.strip().lower() not in ('false', '0', 'no', 'off')
    return bool(value)


def _clean(v, nd):
    return None if v is None or not np.isfinite(v) else round(float(v), nd)


class FLakeProcessor(BaseProcessor):
    """Runs FLake Explorer's ExperimentRunner for one lake and scenario."""

    def __init__(self, processor_def):
        super().__init__(processor_def, PROCESS_METADATA)
        self.supports_outputs = True

    def execute(self, data, outputs=None):
        from flake.experiments import lake_from_row, default_options, default_initial
        from flake.indicators import annual_indicators
        from flake.trends import sen_slope

        started = time.time()
        lake_id = str(data.get('lake_id', '')).strip()
        scenario = str(data.get('scenario', 'ssp245')).strip().lower()
        if scenario not in SCENARIOS:
            raise ProcessorExecuteError('scenario must be one of ' + ', '.join(SCENARIOS) + '.')
        runner = _runner()
        catalogue = runner.store.catalogue
        rows = catalogue.loc[catalogue.DOWLKNUM.eq(lake_id)]
        if len(rows) != 1:
            raise ProcessorExecuteError('Unknown lake_id. Use an eight-digit DOW number from the catalogue.')
        row = rows.iloc[0].to_dict()

        lake, options, initial = lake_from_row(row), default_options(row), default_initial(row)
        depth, fetch, retention = _number(data, 'mean_depth_m'), _number(data, 'fetch_m'), _number(data, 'snow_retention')
        kd = _number(data, 'light_extinction_m_inv')
        lake_changes = {k: v for k, v in [('mean_depth_m', depth), ('fetch_m', fetch), ('snow_retention', retention)] if v is not None}
        if lake_changes:
            lake = replace(lake, **lake_changes)
        option_changes = {}
        if not _flag(data, 'snow'):
            option_changes['snow'] = False
        if not _flag(data, 'sediments'):
            option_changes['sediments'] = False
        if kd is not None:
            option_changes['light_extinction_m_inv'] = kd
        if option_changes:
            options = replace(options, **option_changes)
        # A shallower lake cannot keep a default initial mixed layer deeper than itself.
        if initial.mixed_layer_depth_m is not None and initial.mixed_layer_depth_m > lake.mean_depth_m:
            initial = replace(initial, mixed_layer_depth_m=lake.mean_depth_m)

        try:
            result = runner.run(lake, options, initial, scenario)
        except (ValueError, KeyError) as exc:
            raise ProcessorExecuteError(str(exc))
        daily = result.simulation.daily
        annual = annual_indicators(daily)
        for col in METRICS[4:]:
            annual[col] = [x[col] for x in _extras(daily)]
        years = annual.year.to_numpy(int)

        stats = {}
        for key in METRICS:
            values = annual[key].to_numpy(float)
            means = {}
            for w, (a, b) in WINDOWS.items():
                v = values[(years >= a) & (years <= b)]
                v = v[np.isfinite(v)]
                means[w] = (float(v.mean()) if len(v) else None, int(len(v)))
            base = means['base'][0]
            entry = {'base': _clean(base, 4)}
            for w in ['near', 'mid', 'end', 'fut']:
                m = means[w][0]
                entry[w] = _clean(m, 4)
                entry['d_' + w] = _clean(m - base, 4) if m is not None and base is not None else None
            entry['sen_per_decade'] = _clean(sen_slope(years, values, 2015, 2099), 4)
            entry.update(n_base=means['base'][1], n_fut=means['fut'][1], n_end=means['end'][1])
            stats[key] = entry

        digits = {'extra_max_ice_thickness_m': 3}
        value = {
            'lake': {'id': lake_id, 'name': str(row['LAKE_NAME'])},
            'scenario': scenario,
            'settings': {'mean_depth_m': lake.mean_depth_m, 'fetch_m': lake.fetch_m, 'snow_retention': lake.snow_retention,
                         'snow': options.snow, 'sediments': options.sediments,
                         'light_extinction_m_inv': options.light_extinction_m_inv,
                         'changed': sorted(list(lake_changes) + list(option_changes)),
                         'initialization_mode': result.settings['initialization_mode']},
            'years': years.tolist(),
            'annual': {k: [_clean(v, digits.get(k, 2)) for v in annual[k].to_numpy(float)] for k in METRICS},
            'winter_status': annual.winter_status.tolist(),
            'statistics': stats,
            'definitions': 'Equal-weight annual means; winters without persistent ice have no ice dates and are '
                           'omitted. Windows: base 1995-2014, near 2020-2040, mid 2050-2070, end 2080-2099, '
                           'fut 2015-2099. Ice metrics use the winter-ending year. Season day = days since 1 July '
                           '(365-day calendar). extra_* are web-app extras.',
            'provenance': {'model': 'FLake (Mironov 2008, DWD) via FLake Explorer', 'forcing': 'GFDL-ESM4, NEX-GDDP-CMIP6',
                           'data_manifest_sha256': runner.store.identity, 'experiment_id': result.identity,
                           'runtime_seconds': round(time.time() - started, 1)}
        }
        LOGGER.info('FLake run %s %s in %.1f s', lake_id, scenario, time.time() - started)
        return 'application/json', {'id': 'simulation', 'value': value}

    def __repr__(self):
        return '<FLakeProcessor> {}'.format(self.name)
