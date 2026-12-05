"""Turn official FFF match sheets (data/fff/*.json) into the player and team CSV files the app imports.

Only what the sheet states is used: line-ups and shirt numbers, starts, substitutions (-> minutes on a
90-minute basis), goals, yellow and red cards. Nothing is estimated: a goal the sheet does not attribute
stays unattributed, a substitution whose outgoing player is unknown changes nobody's minutes.

Usage (from backend/): python -m scripts.fff_stats ../data/fff/fff_feuilles_2026-2027.json ../data/fff
"""
from __future__ import annotations

import csv
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

SQUAD = {'LUDRES AS': 'AS Ludres', 'PULNOY FC': 'FC Pulnoy'}
SEASON = '2026-2027'


def short(name: str) -> str:
    """'THOMAS GIRARD' or 'THOMAS G.' -> 'Thomas G.' (the form the R3 sheets use)."""
    parts = name.strip().split()
    if re.fullmatch(r'[A-ZÀ-Ý]\.', parts[-1]):
        first, init = parts[:-1], parts[-1]
    else:
        first, init = parts[:-1] or parts, parts[-1][0] + '.'
    return ' '.join(p.capitalize() for p in first) + ' ' + init.upper()


def opponent_label(raw: str) -> str:
    keep = {'AS', 'ES', 'FC', 'US', 'GSA', 'COS', 'APM', 'JF'}
    return SQUAD.get(raw) or ' '.join(w if w in keep or w.isdigit() else w.capitalize() for w in raw.split())


def match_rows(m: dict) -> tuple[list[dict], dict, list[str]]:
    team = m['team']
    home = m['home'] == team
    opp = m['away'] if home else m['home']
    gf, ga = (m['score'][0], m['score'][1]) if home else (m['score'][1], m['score'][0])
    warnings: list[str] = []
    players = {short(n): {'num': num, 'start': role == 'S', 'on': 0 if role == 'S' else None, 'off': None,
                          'goals': 0, 'yellow': 0, 'red': 0} for num, n, role in m['lu']}
    for ev in m['ev']:
        minute, kind, who = int(ev[0]), ev[1], short(ev[2])
        if who not in players:
            warnings.append(f"{m['date']} : {who} ({kind}) absent de la composition, ignoré (dirigeant ?)")
            continue
        p = players[who]
        if kind == 'B':
            p['goals'] += 1
        elif kind == 'A':
            p['yellow'] += 1
        elif kind == 'E':
            p['red'] += 1
            p['off'] = minute
        elif kind == 'C':
            p['on'] = minute
            out = short(ev[3]) if len(ev) > 3 and ev[3] else None
            if out and out != who and out in players:
                players[out]['off'] = minute
            else:
                warnings.append(f"{m['date']} : remplacement de {who} à la {minute}e, joueur sorti inconnu")
    attributed = sum(p['goals'] for p in players.values())
    if attributed != gf:
        warnings.append(f"{m['date']} vs {opponent_label(opp)} : {gf} but(s) marqué(s), {attributed} attribué(s) par la feuille")
    rows = []
    for name, p in players.items():
        minutes = 0 if p['on'] is None else max(0, (p['off'] if p['off'] is not None else 90) - p['on'])
        rows.append({'Player': name, 'Squad': SQUAD[team], 'Shirt Number': p['num'], 'Date': m['date'],
                     'Opponent': opponent_label(opp), 'Venue': 'Home' if home else 'Away',
                     'Comp': m['comp'], 'Round': m['stage'], 'Season': SEASON, 'Starts': int(p['start']),
                     'Min': minutes, 'Gls': p['goals'], 'Yellow Cards': p['yellow'], 'Red Cards': p['red']})
    team_row = {'Team': SQUAD[team], 'Opponent': opponent_label(opp), 'Date': m['date'],
                'Venue': 'Home' if home else 'Away', 'Competition': m['comp'], 'Round': m['stage'],
                'Season': SEASON, 'Goals For': gf, 'Goals Against': ga}
    return rows, team_row, warnings


def main(src: str, out_dir: str) -> None:
    data = json.loads(Path(src).read_text(encoding='utf-8'))
    out = Path(out_dir)
    players, teams, warnings = [], [], []
    for m in sorted(data['matches'], key=lambda m: m['date']):
        r, t, w = match_rows(m)
        players += r
        teams.append(t)
        warnings += w
    for fname, rows in (('FFF_saison_2026-2027_joueurs.csv', players), ('FFF_saison_2026-2027_equipes.csv', teams)):
        with open(out / fname, 'w', newline='', encoding='utf-8') as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0]))
            w.writeheader()
            w.writerows(rows)

    # season summary per player
    agg: dict = defaultdict(Counter)
    nums: dict = defaultdict(Counter)
    for r in players:
        k = (r['Squad'], r['Player'])
        agg[k].update({'matchs': int(r['Min'] > 0), 'tit': r['Starts'], 'min': r['Min'], 'buts': r['Gls'],
                       'jaunes': r['Yellow Cards'], 'rouges': r['Red Cards']})
        nums[k][r['Shirt Number']] += 1
    with open(out / 'FFF_saison_2026-2027_bilan.csv', 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['Équipe', 'Joueur', 'Numéro le plus porté', 'Matchs joués', 'Titularisations', 'Minutes',
                    'Buts', 'Buts / 90 min', 'Cartons jaunes', 'Cartons rouges'])
        for (sq, name), c in sorted(agg.items(), key=lambda kv: (kv[0][0], -kv[1]['min'])):
            per90 = round(c['buts'] * 90 / c['min'], 2) if c['min'] else ''
            w.writerow([sq, name, nums[(sq, name)].most_common(1)[0][0], c['matchs'], c['tit'], c['min'],
                        c['buts'], per90, c['jaunes'], c['rouges']])
    print(f'{len(teams)} matchs, {len(players)} lignes joueur, {len(agg)} joueurs')
    for w in warnings:
        print('!', w)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
