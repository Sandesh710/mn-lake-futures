"""Build the web app's data files from flake-explorer outputs.

Inputs (read only):
  --repo     flake-explorer checkout (data/lakes.csv, assets/lake_outlines.zip, flake/trends.py)
  --annual   all_lakes_annual.csv.gz from run_all_lakes_annual.py (optional; omit to build
             lake traits and outlines only, with climate fields empty)
Outputs (--out, default ../data):
  lakes.geojson         one point per lake (display marker), physical traits
  summary.json          per lake x SSP x metric: baseline, near/mid/end means and changes,
                        Sen slope 2015-2099, ice-free-winter share per window
  trends/<CC>.json      yearly values, chunked by the first two ID digits (county code)
  outlines/<CC>.json    simplified display outlines (copy; originals untouched)
  agol_lake_scenarios.csv  flat table (one row per lake x SSP) for ArcGIS Online
Definitions follow flake-explorer: equal-weight annual means, undefined ice events omitted
(not filled), Sen slope from flake.trends.sen_slope, windows as in the annual figures.
"""
import argparse, datetime, json, sys, zipfile
from pathlib import Path
import numpy as np
import pandas as pd

SCENARIOS = ['ssp126', 'ssp245', 'ssp370', 'ssp585']
METRICS = ['open_water_temperature_c', 'open_water_days', 'ice_on_season_day', 'ice_off_season_day',
           'extra_ice_cover_days', 'extra_max_ice_thickness_m', 'extra_summer_surface_temperature_c']
SHORT = {'open_water_temperature_c': 'owt', 'open_water_days': 'owd', 'ice_on_season_day': 'ion',
         'ice_off_season_day': 'ioff', 'extra_ice_cover_days': 'x_icd', 'extra_max_ice_thickness_m': 'x_hmax',
         'extra_summer_surface_temperature_c': 'x_sst'}
WINDOWS = {'base': (1995, 2014), 'near': (2020, 2040), 'mid': (2050, 2070), 'end': (2080, 2099)}
FUTURE = (2015, 2099)   # same future period as the Colab explorer's statistics table
TREND = (2015, 2099)
STATUS = ['complete_ice_season', 'no_persistent_ice', 'persistent_ice_no_breakup', 'incomplete_winter']
# MN DNR county code = first two ID digits = alphabetical county order; FIPS = 27 + (2*code - 1).
# Checked against the Esri USA Counties service (all 87 match). The catalogue's CTY_NAME text has
# typos, so display names come from the code; lakes.csv is not modified.
COUNTIES = ("Aitkin|Anoka|Becker|Beltrami|Benton|Big Stone|Blue Earth|Brown|Carlton|Carver|Cass|Chippewa|"
    "Chisago|Clay|Clearwater|Cook|Cottonwood|Crow Wing|Dakota|Dodge|Douglas|Faribault|Fillmore|Freeborn|"
    "Goodhue|Grant|Hennepin|Houston|Hubbard|Isanti|Itasca|Jackson|Kanabec|Kandiyohi|Kittson|Koochiching|"
    "Lac qui Parle|Lake|Lake of the Woods|Le Sueur|Lincoln|Lyon|McLeod|Mahnomen|Marshall|Martin|Meeker|"
    "Mille Lacs|Morrison|Mower|Murray|Nicollet|Nobles|Norman|Olmsted|Otter Tail|Pennington|Pine|Pipestone|"
    "Polk|Pope|Ramsey|Red Lake|Redwood|Renville|Rice|Rock|Roseau|St. Louis|Scott|Sherburne|Sibley|Stearns|"
    "Steele|Stevens|Swift|Todd|Traverse|Wabasha|Wadena|Waseca|Washington|Watonwan|Wilkin|Winona|Wright|"
    "Yellow Medicine").split('|')


def county_of(lake_id):
    code = int(lake_id[:2])
    return COUNTIES[code - 1], '27%03d' % (2 * code - 1)


def r(v, nd=3):
    return None if v is None or not np.isfinite(v) else round(float(v), nd)


def window_mean(d, col, w):
    v = d.loc[d.year.between(*WINDOWS[w]), col].to_numpy(float)
    v = v[np.isfinite(v)]
    return (float(v.mean()) if len(v) else None), int(len(v))


def icefree_share(d, w):
    s = d.loc[d.year.between(*WINDOWS[w]), 'winter_status']
    s = s[s != 'incomplete_winter']
    return (float((s == 'no_persistent_ice').mean()) if len(s) else None)


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--repo', required=True)
    p.add_argument('--annual')
    p.add_argument('--out', default=str(Path(__file__).resolve().parents[1] / 'data'))
    p.add_argument('--tolerance', type=float, default=0.00003, help='outline simplification, degrees (~3 m)')
    a = p.parse_args()
    repo, out = Path(a.repo), Path(a.out)
    sys.path.insert(0, str(repo))
    from flake.trends import sen_slope
    for sub in ['trends', 'outlines']:
        (out / sub).mkdir(parents=True, exist_ok=True)

    cat = pd.read_csv(repo / 'data/lakes.csv', dtype={'DOWLKNUM': str}, float_precision='round_trip')
    assert cat.DOWLKNUM.str.len().eq(8).all()
    with zipfile.ZipFile(repo / 'assets/lake_outlines.zip') as z:
        index = json.loads(z.read('index.json'))['lakes']

    # 1. Points and traits
    feats = []
    for _, c in cat.iterrows():
        k = c.DOWLKNUM
        rec = index.get(k)
        lat, lon = (rec['marker'] if rec else (c.lat, c.lon))
        county, fips = county_of(k)
        feats.append({'type': 'Feature', 'geometry': {'type': 'Point', 'coordinates': [round(lon, 6), round(lat, 6)]},
                      'properties': {'id': k, 'name': c.LAKE_NAME, 'county': county, 'fips': fips,
                                     'depth_m': r(c.depth_w, 2), 'max_depth_m': r(c.max_depth_m, 2),
                                     'area_km2': r(c.area_km2, 4), 'fetch_m': r(c.fetch_m, 0),
                                     'secchi_m': r(c.sd_longterm_median, 2), 'kd_m': r(c.kd_longterm_median, 3),
                                     'lat': r(c.lat, 5), 'lon': r(c.lon, 5), 'outline': bool(rec)}})
    (out / 'lakes.geojson').write_text(json.dumps({'type': 'FeatureCollection', 'features': feats}, separators=(',', ':')))

    # 2. Simplified display outlines, chunked by county code
    from shapely.geometry import shape, mapping
    chunks = {}
    with zipfile.ZipFile(repo / 'assets/lake_outlines.zip') as z:
        for k, rec in index.items():
            f = json.loads(z.read(rec['member']))
            g = shape(f['geometry']).simplify(a.tolerance, preserve_topology=True)
            gj = json.loads(json.dumps(mapping(g)), parse_float=lambda s: round(float(s), 5))
            chunks.setdefault(k[:2], []).append({'type': 'Feature', 'geometry': gj, 'properties': {'id': k}})
    for cc, fs in chunks.items():
        (out / 'outlines' / (cc + '.json')).write_text(json.dumps({'type': 'FeatureCollection', 'features': fs}, separators=(',', ':')))

    meta = {'generated_utc': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), 'forcing_model': 'GFDL-ESM4',
            'scenarios': SCENARIOS, 'metrics': METRICS, 'windows': WINDOWS, 'trend_period': TREND,
            'lakes_total': int(len(cat)), 'lakes_with_results': 0,
            'layout': {'per_scenario': 'one array per metric in metrics order: [base, d_near, d_mid, d_end, sen, d_future(2015-2099), n_base, n_future, n_end], '
                                        'then [icefree_base, icefree_near, icefree_mid, icefree_end]'},
            'winter_status_codes': STATUS,
            'notes': 'Equal-weight annual means; undefined ice events omitted. extra_* are web-app extras, '
                     'not accepted explorer statistics. Changes = window mean - 1995-2014 mean.'}
    summary = {}
    if a.annual:
        ann = pd.read_csv(a.annual, dtype={'DOWLKNUM': str})
        rows = []
        for (k, s), d in ann.groupby(['DOWLKNUM', 'scenario'], sort=True):
            d = d.sort_values('year')
            entry = {}
            row = {'DOWLKNUM': k, 'scenario': s}
            for m in METRICS:
                base, nb = window_mean(d, m, 'base')
                e = {'base': r(base), 'n_base': nb}
                for w in ['near', 'mid', 'end']:
                    v, n = window_mean(d, m, w)
                    e[w] = r(v); e['n_' + w] = n
                    e['d_' + w] = r(v - base) if v is not None and base is not None else None
                    row['{}_d_{}'.format(SHORT[m], w)] = e['d_' + w]
                fv = d.loc[d.year.between(*FUTURE), m].to_numpy(float); fv = fv[np.isfinite(fv)]
                e['fut'] = r(fv.mean()) if len(fv) else None; e['n_fut'] = int(len(fv))
                e['d_fut'] = r(fv.mean() - base) if len(fv) and base is not None else None
                e['sen'] = r(sen_slope(d.year, d[m], *TREND))
                row[SHORT[m] + '_base'] = e['base']; row[SHORT[m] + '_sen'] = e['sen']
                entry[m] = e
            entry['icefree_share'] = {w: r(icefree_share(d, w)) for w in WINDOWS}
            for w in WINDOWS:
                row['icefree_' + w] = entry['icefree_share'][w]
            summary.setdefault(k, {})[s] = [[entry[m][f] for f in ('base', 'd_near', 'd_mid', 'd_end', 'sen', 'd_fut', 'n_base', 'n_fut', 'n_end')] for m in METRICS] + \
                [[entry['icefree_share'][w] for w in WINDOWS]]
            rows.append(row)
        meta['lakes_with_results'] = len(summary)
        # yearly trends, chunked
        tchunks = {}
        for k, d in ann.groupby('DOWLKNUM', sort=True):
            years = sorted(d.year.unique().tolist())
            t = {'years': years}
            for s, ds in d.groupby('scenario'):
                ds = ds.set_index('year').reindex(years)
                t[s] = {m: [r(v, 3 if m == 'extra_max_ice_thickness_m' else 2) for v in ds[m].to_numpy(float)] for m in METRICS}
                t[s]['winter_status'] = [STATUS.index(v) if v in STATUS else None for v in ds.winter_status]
            tchunks.setdefault(k[:2], {})[k] = t
        for cc, obj in tchunks.items():
            (out / 'trends' / (cc + '.json')).write_text(json.dumps(obj, separators=(',', ':')))
        # flat ArcGIS Online table
        agol = pd.DataFrame(rows).merge(
            cat[['DOWLKNUM', 'LAKE_NAME', 'lat', 'lon', 'depth_w', 'area_km2', 'kd_longterm_median']],
            on='DOWLKNUM', how='left')
        agol['county'] = [county_of(k)[0] for k in agol.DOWLKNUM]
        agol['fips'] = [county_of(k)[1] for k in agol.DOWLKNUM]
        agol['lake_id'] = 'L' + agol.DOWLKNUM   # text-safe ID for spreadsheet/AGOL import; DOWLKNUM kept too
        agol.to_csv(out / 'agol_lake_scenarios.csv', index=False)
    (out / 'summary.json').write_text(json.dumps({'meta': meta, 'lakes': summary}, separators=(',', ':')))
    print('lakes:', len(feats), '| outlines:', sum(len(v) for v in chunks.values()),
          '| lakes with climate results:', meta['lakes_with_results'])


if __name__ == '__main__':
    main()
