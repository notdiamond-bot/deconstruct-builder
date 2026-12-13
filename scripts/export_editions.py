"""Write scripts/data/editions.json: the slim edition index the Builder's
data scripts read.

Source: the Deconstruct site's database (public/data/db.json in the
topshot-deconstruct project), built there from Top Shot's Atlas API and
IPFS. Only Series 7+ editions with a play uuid are kept: older plays have
no Sindri model, so they can't be a chassis or a parts donor.

Run:  python3 scripts/export_editions.py /path/to/topshot-deconstruct/public/data/db.json
"""
import json
import os
import sys

from topshot import EDITIONS


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(EDITIONS), '..', '..', '..', 'topshot-deconstruct', 'public', 'data', 'db.json')
    db = json.load(open(src))
    c = {f: i for i, f in enumerate(db['fields'])}
    out = []
    for r in db['rows']:
        st = db['sets'][r[c['set']]]
        if not (r[c['playUuid']] and st['slug'] and st['seriesId'].isdigit() and int(st['seriesId']) >= 7):
            continue
        out.append({
            'editionId': r[c['editionId']], 'slug': st['slug'], 'sub': str(r[c['sub']] or ''),
            'play': r[c['playUuid']], 'tier': db['tiers'][r[c['tier']]], 'league': st['league'],
            'team': db['teams'][r[c['team']]].strip(), 'player': db['players'][r[c['player']]],
            'parallel': db['parallels'][r[c['parallel']]], 'set': st['name'], 'series': int(st['seriesId']),
        })
    os.makedirs(os.path.dirname(EDITIONS), exist_ok=True)
    json.dump({'source': os.path.basename(src), 'builtAt': db.get('builtAt'), 'editions': out}, open(EDITIONS, 'w'), separators=(',', ':'))
    print(f'{len(out)} editions → {EDITIONS}')


if __name__ == '__main__':
    main()
