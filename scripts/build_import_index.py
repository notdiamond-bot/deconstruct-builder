"""Index for "Import a Top Shot moment": edition → its Sindri recipe folder.

Joins scripts/data/editions.json (Series 7+ editions with a 3D play) with the
archive's db.json for the on-chain set and play ids, which a moment (serial)
link resolves through: its mint event names setID, playID and subedition.

Output: public/data/import.json
  e: {editionId: [slug, sub, play, tier, parallel, team, player, setId, playId]}
Run:    python3 scripts/build_import_index.py
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
EDITIONS = os.path.join(HERE, 'data', 'editions.json')
DB = os.path.join(HERE, '..', '..', 'topshot-deconstruct', 'public', 'data', 'db.json')
OUT = os.path.join(HERE, '..', 'public', 'data', 'import.json')

db = json.load(open(DB))
f = {k: i for i, k in enumerate(db['fields'])}
chain = {}
for r in db['rows']:
    s = db['sets'][r[f['set']]]
    chain[r[f['editionId']]] = (int(s['id']), r[f['playId']])

out = {}
for e in json.load(open(EDITIONS))['editions']:
    set_id, play_id = chain.get(e['editionId'], (0, 0))
    out[e['editionId']] = [e['slug'], e['sub'], e['play'], e['tier'], e['parallel'], e['team'], e['player'], set_id, play_id]
json.dump({'e': out}, open(OUT, 'w'), separators=(',', ':'))
print(len(out), 'editions,', sum(1 for v in out.values() if v[7]), 'with chain ids ->', os.path.relpath(OUT))
