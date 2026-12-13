"""Add the Ultimate design choices to public/data/builder.json.

Ultimate Standard moments come in a few distinct builds. Each becomes its
own chassis, told apart by a `design` field:

  Signature   front on NBA_Player_Holo_Video (Signature Series)
  Holo Foil   front on NBA_Holo_Foil, the most common Ultimate build
  Skyline     several pearlescent side logos and a prism foil

Ball-center Ultimates (Supernova, Heroes of the Game) are skipped. Run it
after build_builder.py, which rewrites the donors; it replaces the Ultimate
donors it finds there.

Run: python3 scripts/build_designs.py
"""
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor

from topshot import editions, folder, get, glb_header

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'public', 'data', 'builder.json')
DESIGNS = ['Signature', 'Holo Foil', 'Skyline']


def probe(ed):
    base = folder(ed['slug'], ed['sub'], ed['play'])
    raw = get(f"{base}/{ed['play']}_sindri.json")
    if not raw:
        return None
    doc = json.loads(raw)
    model = next((a['path'] for a in doc.get('assets', []) if a.get('sourceId') == 'model'), None)
    if not model:
        return None
    glb = model if model.startswith('http') else f'{base}/{model}'
    j = glb_header(glb)
    if not j:
        return None
    nodes = {n.get('name', '') for n in j.get('nodes', [])}
    shaders = {((m.get('extensions') or {}).get('EXT_dapper_data') or {}).get('shader') for m in j.get('materials', [])}
    if 'Ball' in nodes or 'Team_Logo_Center_MODEL' not in nodes:
        design = None
    elif any(re.match(r'Team_Logo_Side\d+_MODEL$', n) for n in nodes):
        design = 'Skyline'
    elif 'NBA_Player_Holo_Video' in shaders:
        design = 'Signature'
    elif 'NBA_Holo_Foil' in shaders:
        design = 'Holo Foil'
    else:
        design = None
    return {**ed, 'design': design, 'glb': glb, 'sindri': f"{base}/{ed['play']}_sindri.json",
            'twoDigit': 'Number_Left_Base_MODEL' in nodes}


def main():
    eds = [e for e in editions() if e['tier'] == 'Ultimate' and not e['sub']]
    with ThreadPoolExecutor(12) as ex:
        res = [r for r in ex.map(probe, eds) if r and r['design']]
    out = json.load(open(OUT))
    donors = [d for d in out['donors'] if d['tier'] != 'Ultimate']
    for design in DESIGNS:
        cands = [r for r in res if r['design'] == design]
        if not cands:
            print('no chassis for', design)
            continue
        # Two number slots and NBA first; newest series breaks ties.
        best = sorted(cands, key=lambda r: (not r['twoDigit'], r['league'] != 'NBA', -r['series'], r['editionId']))[0]
        donors.append({
            'tier': 'Ultimate', 'subedition': 0, 'parallel': 'Standard', 'design': design, 'frames': [],
            'sindri': best['sindri'], 'glb': best['glb'], 'twoDigit': best['twoDigit'],
            'example': {'editionId': best['editionId'], 'player': best['player'], 'set': best['set'], 'team': best['team']},
        })
        print(f"  {design:<10} {len(cands):>3} candidates → {best['set']} · {best['player']} · 2digit={best['twoDigit']}")
    out['donors'] = donors
    json.dump(out, open(OUT, 'w'), indent=1)


if __name__ == '__main__':
    main()
