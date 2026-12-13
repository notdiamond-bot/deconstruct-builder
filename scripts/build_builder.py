"""Index the parts the Builder assembles a custom 3D moment from.

Every Sindri .glb is one play's whole scene. The Builder loads one as the
"donor" chassis (tier + parallel decide its frame, cage and finish), then
swaps in parts pulled from other plays' .glbs at runtime:

  teams   the 3D team logo mesh (<ABBR>_Logo_Center) and team colours
  digits  3D jersey digits (<d>_Base / <d>_Wire), 0–9

Only each .glb's JSON header is read here (range requests), so this is a
few hundred small fetches. Nothing is copied: the site streams the parts
from Top Shot's CDN when a build needs them.

Output: public/data/builder.json
Run:    python3 scripts/build_builder.py
"""
import json
import os
import random
import re
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

from topshot import editions, folder, get, glb_header

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'public', 'data', 'builder.json')


def probe(ed):
    """Sindri doc + header facts for one edition, or None."""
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
    meshes = [m.get('name', '') for m in j.get('meshes', [])]
    nodes = [n.get('name', '') for n in j.get('nodes', [])]
    col = doc.get('collectible', {})
    return {
        **ed,
        'sindri': f"{base}/{ed['play']}_sindri.json",
        'glb': glb,
        # The logo is whatever mesh hangs on Team_Logo_Center_MODEL (names
        # carry versions, e.g. LAC_Logo_Center_24).
        'logo': next((meshes[n['mesh']] for n in j.get('nodes', []) if n.get('name') == 'Team_Logo_Center_MODEL' and 'mesh' in n), None),
        'digits': sorted({m.split('_')[0] for m in meshes if re.match(r'^\d_(Base|Wire)$', m)}),
        'twoDigit': 'Number_Left_Base_MODEL' in nodes,
        'teamColour': col.get('team_colour'),
        'secondaryColour': col.get('secondary_colour'),
        'glow': col.get('glow_colour'),
        'teamLogo': next((a['path'] for a in doc.get('assets', []) if a.get('sourceId') == 'image.team_logo'), None),
        'frames': sorted({m.group(1) for i in j.get('images', []) if (m := re.match(r'(frame_[a-z]+\d*)_', i.get('name', ''), re.I))}),
    }


def main():
    eds = editions()
    random.seed(11)
    random.shuffle(eds)

    # Teams: a few Standard editions per team, first one with a logo mesh wins.
    by_team = defaultdict(list)
    for e in eds:
        if e['team']:
            by_team[e['team']].append(e)
    team_jobs = []
    for team, es in by_team.items():
        std = [e for e in es if not e['sub']] or es
        team_jobs += [(team, e) for e in (std[:4] + [e for e in es if e['sub']][:2])]

    # Donors: per tier × parallel, prefer two-digit jerseys (both number slots).
    by_combo = defaultdict(list)
    for e in eds:
        by_combo[(e['tier'], e['sub'], e['parallel'])].append(e)
    donor_jobs = [(k, e) for k, es in by_combo.items() for e in es[:4]]

    print(f'probing {len(team_jobs)} team candidates, {len(donor_jobs)} donor candidates…', flush=True)
    with ThreadPoolExecutor(12) as ex:
        team_res = list(ex.map(lambda j: (j[0], probe(j[1])), team_jobs))
        donor_res = list(ex.map(lambda j: (j[0], probe(j[1])), donor_jobs))

    teams = {}
    digits = {}
    owner = {}   # logo mesh → team; historic teams (Sonics, Monarchs) reuse a current team's logo
    league = {t: max(('NBA', 'WNBA'), key=lambda L: sum(e['league'] == L for e in es)) for t, es in by_team.items()}
    pool = team_res + [(r['team'], r) for _, r in donor_res if r]
    # Teams with the most editions claim their logo first.
    pool.sort(key=lambda tr: -len(by_team.get(tr[0], [])))
    for team, r in pool:
        if not r:
            continue
        for d in r['digits']:
            digits.setdefault(d, r['glb'])
        if team in teams or not r['logo'] or r['logo'].upper().startswith('ALLSTAR') or r['logo'] in owner:
            continue
        owner[r['logo']] = team
        teams[team] = {
            'name': team, 'abbr': r['logo'].split('_')[0], 'league': league.get(team, r['league']),
            'logoMesh': r['logo'], 'glb': r['glb'],
            'primary': r['teamColour'], 'secondary': r['secondaryColour'], 'logoImage': r['teamLogo'],
            # HDR neon colour Top Shot gives this team's cages and corners.
            'glow': r['glow'],
        }

    donors = []
    for (tier, sub, par), _ in by_combo.items():
        cands = [r for k, r in donor_res if k == (tier, sub, par) and r]
        if not cands:
            continue
        best = sorted(cands, key=lambda r: (not r['twoDigit'], r['league'] != 'NBA'))[0]
        donors.append({
            'tier': tier, 'subedition': int(sub or 0), 'parallel': par, 'frames': best['frames'],
            'sindri': best['sindri'], 'glb': best['glb'], 'twoDigit': best['twoDigit'],
            'example': {'editionId': best['editionId'], 'player': best['player'], 'set': best['set'], 'team': best['team']},
        })
    tiers = ['Common', 'Fandom', 'Rare', 'Legendary', 'Ultimate']
    donors.sort(key=lambda d: (tiers.index(d['tier']) if d['tier'] in tiers else 9, d['subedition']))

    out = {'donors': donors, 'teams': sorted(teams.values(), key=lambda t: (t['league'], t['name'])),
           'digits': dict(sorted(digits.items()))}
    json.dump(out, open(OUT, 'w'), indent=1)
    print(f"{len(donors)} donors · {len(teams)} teams · digits {''.join(sorted(digits))}")
    for d in donors:
        print(f"  {d['tier']:<9} {d['subedition']:>2} {d['parallel']:<16} frames={d['frames']} 2digit={d['twoDigit']}")
    missing = sorted(set(by_team) - set(teams))
    if missing:
        print('teams without a logo mesh found:', missing)
    print('→', OUT)


if __name__ == '__main__':
    main()
