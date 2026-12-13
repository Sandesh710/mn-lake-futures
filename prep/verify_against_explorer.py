"""Check the web summary against flake-explorer's own statistics code.

For a sample of lakes and all four SSPs, compares baseline means, 2015-2099 mean changes,
valid-year counts and Sen slopes in data/summary.json with flake.response_summary.response_statistics
and flake.trends.trend_statistics computed from the same annual results.

Usage: python prep/verify_against_explorer.py --repo path/to/flake-explorer --annual all_lakes_annual.csv.gz
"""
import argparse, json, sys
from pathlib import Path
import numpy as np
import pandas as pd


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--repo', required=True)
    p.add_argument('--annual', required=True)
    p.add_argument('--summary', default=str(Path(__file__).resolve().parents[1] / 'data/summary.json'))
    p.add_argument('--sample', type=int, default=25)
    a = p.parse_args()
    sys.path.insert(0, a.repo)
    from flake.response_summary import response_statistics
    from flake.trends import trend_statistics
    from flake.indicators import METRICS

    ann = pd.read_csv(a.annual, dtype={'DOWLKNUM': str})
    s = json.load(open(a.summary)); order = s['meta']['metrics']
    ids = ['10000200', '01000100'] + list(np.random.default_rng(0).choice(sorted(ann.DOWLKNUM.unique()), a.sample, replace=False))
    worst, checked = 0.0, 0
    for k in ids:
        for sc in s['meta']['scenarios']:
            d = ann[(ann.DOWLKNUM == k) & (ann.scenario == sc)]
            rs, ts = response_statistics(d), trend_statistics(d)
            for m in METRICS:
                row = s['lakes'][k][sc][order.index(m)]
                for web, ref in [(row[0], rs[m]['baseline_mean']), (row[5], rs[m]['mean_change']),
                                 (row[4], ts[m]['sen_slope_per_decade'])]:
                    if ref is None:
                        assert web is None, (k, sc, m); continue
                    worst = max(worst, abs(web - ref)); checked += 1
                assert row[6] == rs[m]['baseline_valid_years'] and row[7] == rs[m]['future_valid_years'], (k, sc, m)
    print('Checked {} values for {} lakes x {} SSPs. Largest difference: {:.4g} (values are stored to 3 decimals).'.format(
        checked, len(ids), len(s['meta']['scenarios']), worst))
    assert worst < 1e-3


if __name__ == '__main__':
    main()
