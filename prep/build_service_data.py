"""Build the OGC API - Features collection served by the pygeoapi container.

Reads (read only): ../data/lakes.geojson, ../data/summary.json (from build_web_data.py) and
the flake-explorer catalogue (data/lakes.csv) for the model's default lake settings.
Writes: ../service/data/lakes.geojson, one point per lake with
  traits, model defaults (fetch, snow retention, light extinction median),
  and the 2080-2099 change vs 1995-2014 for the four FLake Explorer metrics under each SSP
  (field names like ssp245_open_water_days_d_end).
Usage: python prep/build_service_data.py --repo /path/to/flake-explorer
"""
import argparse, json
from pathlib import Path
import pandas as pd

HERE = Path(__file__).resolve().parents[1]
MAIN = ['open_water_temperature_c', 'open_water_days', 'ice_on_season_day', 'ice_off_season_day']


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--repo', required=True)
    a = ap.parse_args()
    geo = json.loads((HERE / 'data/lakes.geojson').read_text())
    summary = json.loads((HERE / 'data/summary.json').read_text())
    cat = pd.read_csv(Path(a.repo) / 'data/lakes.csv', dtype={'DOWLKNUM': str}).set_index('DOWLKNUM')
    order = summary['meta']['metrics']
    out = []
    for f in geo['features']:
        p = f['properties']; i = p['id']; c = cat.loc[i]
        q = {'id': i, 'name': p['name'], 'county': p['county'], 'county_fips': p['fips'],
             'mean_depth_m': p['depth_m'], 'max_depth_m': p['max_depth_m'], 'area_km2': p['area_km2'],
             'fetch_m': round(float(c['fetch_m']), 1), 'snow_retention': round(float(c['retention_supplied_to_flake']), 4),
             'secchi_m': p['secchi_m'], 'kd_median_m_inv': round(float(c['kd_longterm_median']), 3)}
        res = summary['lakes'].get(i, {})
        for s in ['ssp126', 'ssp245', 'ssp370', 'ssp585']:
            for k in MAIN:
                v = res[s][order.index(k)] if s in res else None
                if s == 'ssp126':
                    q['base_' + k] = None if v is None else v[0]
                q[s + '_' + k + '_d_end'] = None if v is None else v[3]
        out.append({'type': 'Feature', 'id': i, 'geometry': f['geometry'], 'properties': q})
    dst = HERE / 'service/data/lakes.geojson'
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_text(json.dumps({'type': 'FeatureCollection', 'features': out}, separators=(',', ':')))
    print('wrote', dst, len(out), 'lakes', round(dst.stat().st_size / 1e6, 2), 'MB')


if __name__ == '__main__':
    main()
