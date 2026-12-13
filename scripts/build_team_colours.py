"""Collect every colour Top Shot gives each team, for the Builder's palettes.

Each play's Sindri document carries team_colour / secondary_colour, and they
vary by moment (Utah is yellow on some sets, purple #4E0083 on others). This
reads up to 16 Sindri documents per team (small JSON, no models), keeps the
colours that can light an LED (drops near-black and greys), merges near
duplicates, ranks by how often they appear, and writes them into
public/data/builder.json as teams[].colours.

Run after build_builder.py:  python3 scripts/build_team_colours.py
"""
import json
import os
import random
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor

from topshot import editions, folder, get

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'public', 'data', 'builder.json')


def rgb(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def led_worthy(h):
    r, g, b = rgb(h)
    mx, mn = max(r, g, b), min(r, g, b)
    if mx < 70:
        return False                     # near-black
    if mx - mn < 28 and mx < 235:
        return False                     # grey (white is kept)
    return True


def close(a, b):
    return sum((x - y) ** 2 for x, y in zip(rgb(a), rgb(b))) ** 0.5 < 48


# Teams Top Shot only ever shows in one colour: their official secondaries,
# so the Builder still has a mix to light.
EXTRA = {
    'Brooklyn Nets': ['#FFFFFF', '#707372'], 'Dallas Mavericks': ['#0064B1', '#B8C4CA', '#00538C'],
    'Minnesota Timberwolves': ['#266092', '#78BE20', '#9EA2A2'], 'Las Vegas Aces': ['#FFFFFF', '#A7A8AA', '#BA0C2F'],
    'Golden State Valkyries': ['#B896D4', '#FFFFFF'], 'Washington Mystics': ['#E03A3E', '#0C2340', '#FFFFFF'],
    'Toronto Tempo': ['#B3C7E7', '#6F263D'], 'Orlando Magic': ['#0050B5', '#C4CED4'],
}


def main():
    out = json.load(open(OUT))
    by_team = defaultdict(list)
    for e in editions():
        by_team[e['team']].append((e['slug'], e['sub'], e['play']))
    random.seed(5)
    jobs = []
    for t in out['teams']:
        eds = list(dict.fromkeys(by_team.get(t['name'], [])))
        random.shuffle(eds)
        jobs += [(t['name'], e) for e in eds[:16]]

    def fetch(job):
        name, (slug, sub, play) = job
        raw = get(f'{folder(slug, sub, play)}/{play}_sindri.json')
        if not raw:
            return name, [], None
        doc = json.loads(raw)
        col = doc.get('collectible', {})
        logo = next((a['path'] for a in doc.get('assets', []) if a.get('sourceId') == 'image.team_logo'), None)
        return name, [h.upper() for h in (col.get('team_colour'), col.get('secondary_colour')) if h], logo

    counts = defaultdict(Counter)
    logos = defaultdict(Counter)
    with ThreadPoolExecutor(16) as ex:
        for name, hs, logo in ex.map(fetch, jobs):
            counts[name].update(hs)
            if logo:
                logos[name][logo] += 1

    for t in out['teams']:
        seen = counts[t['name']] + Counter({h.upper(): 1 for h in (t.get('primary'), t.get('secondary')) if h})
        palette = []
        for h, _ in seen.most_common():
            if led_worthy(h) and not any(close(h, p) for p in palette):
                palette.append(h)
        for h in EXTRA.get(t['name'], []):
            if not any(close(h, p) for p in palette):
                palette.append(h)
        t['colours'] = palette[:5] or [t.get('primary') or '#FFFFFF']
        # The logo image shown beside the colours: keep one if the donor had
        # it, else the team's most common across its moments.
        if not t.get('logoImage') and logos[t['name']]:
            t['logoImage'] = logos[t['name']].most_common(1)[0][0]
    json.dump(out, open(OUT, 'w'), indent=1)
    for t in out['teams']:
        print(f"{t['name']:<26} {' '.join(t['colours'])}")


if __name__ == '__main__':
    main()
