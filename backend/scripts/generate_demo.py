"""Generate a SYNTHETIC demo dataset (fictional league, clubs and players).

Nothing here is real football data. Files mimic common export layouts so that the
whole pipeline (import -> analysis -> fusion -> export) can be exercised end to end.
Usage:  python -m scripts.generate_demo [out_dir]
"""
from __future__ import annotations

import sys
from datetime import date, datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

SEED = 2025
CLUBS = ["FC Aurore", "Racing Vallon", "US Pinède", "AS Granit", "Olympique Brume", "Stade Lumière",
         "SC Marée", "AC Corail", "Union Basalte", "FC Zéphyr"]
LEAGUE = "Ligue Démo (synthétique)"
SEASON = "2025-2026"
FIRST = ["Léo", "Hugo", "Nolan", "Yanis", "Malo", "Ilyes", "Sacha", "Timéo", "Ewen", "Rayan", "Noé", "Elias",
         "Kylian", "Lenny", "Marius", "Aaron", "Soan", "Gaël", "Adam", "Naël", "Tiago", "Owen", "Jules", "Ismaël"]
LAST = ["Moreau", "Laurent", "Garnier", "Faure", "Rousseau", "Blanc", "Guérin", "Muller", "Henry", "Roussel",
        "Nicolas", "Perrin", "Morin", "Mathieu", "Clément", "Gauthier", "Dumont", "Lopez", "Fontaine", "Chevalier",
        "Robin", "Masson", "Sanchez", "Gérard", "Nguyen", "Boyer", "Denis", "Lemaire", "Duval", "Joly"]
SQUAD = ["GK", "GK", "CB", "CB", "CB", "LB", "RB", "CB", "DM", "CM", "CM", "AM", "CM", "DM", "LW", "RW", "ST", "ST"]
# per-90 base rates by group: xg, xa, shots, kp, prog_p, prog_c, drib, box, tkl, int, recov, duels, aer, press, passes
RATES = {
    "GK": (0.0, 0.01, 0.0, 0.05, 1.0, 0.1, 0.0, 0.0, 0.05, 0.3, 5.0, 1.0, 0.5, 0.2, 30),
    "DF": (0.04, 0.05, 0.6, 0.4, 4.5, 1.5, 0.4, 0.5, 2.0, 1.6, 5.0, 8.0, 3.5, 9.0, 55),
    "MF": (0.10, 0.14, 1.3, 1.4, 6.0, 3.0, 1.2, 1.8, 2.2, 1.2, 6.0, 9.0, 1.5, 15.0, 52),
    "FW": (0.38, 0.17, 2.9, 1.3, 1.8, 3.5, 2.2, 6.0, 0.8, 0.4, 3.0, 11.0, 2.5, 14.0, 26),
}
GROUP = {"GK": "GK", "CB": "DF", "LB": "DF", "RB": "DF", "DM": "MF", "CM": "MF", "AM": "MF", "LW": "FW", "RW": "FW", "ST": "FW"}
FORMATIONS = ["4-3-3", "4-2-3-1", "3-5-2", "4-4-2", "3-4-3"]


def _schedule() -> list[tuple[int, str, str]]:
    teams = CLUBS[:]
    n = len(teams)
    pairs = []
    for r in range(n - 1):
        for i in range(n // 2):
            a, b = teams[i], teams[n - 1 - i]
            pairs.append((r, a, b) if r % 2 == 0 else (r, b, a))
        teams = [teams[0], teams[-1], *teams[1:-1]]
    return pairs + [(r + n - 1, b, a) for r, a, b in pairs]


def build(out: Path) -> dict:
    rng = np.random.default_rng(SEED)
    out.mkdir(parents=True, exist_ok=True)
    strength = {c: rng.normal(0, 0.25) for c in CLUBS}
    talent: dict[str, float] = {}
    roster: dict[str, list[dict]] = {}
    used: set[str] = set()
    for c in CLUBS:
        roster[c] = []
        for pos in SQUAD:
            while (name := f"{rng.choice(FIRST)} {rng.choice(LAST)}") in used:
                pass
            used.add(name)
            h = float(rng.normal(181 if pos in ("GK", "CB", "ST") else 176, 5))
            roster[c].append({"name": name, "pos": pos, "age": int(rng.integers(18, 35)), "nat": "Démo",
                              "shirt": len(roster[c]) + 1, "height": round(h), "weight": round(h - 105 + rng.normal(0, 4))})
            talent[name] = float(np.exp(rng.normal(0, 0.25)))

    start = date(2025, 8, 16)
    formation = {c: str(rng.choice(FORMATIONS)) for c in CLUBS}
    team_rows, player_rows = [], []
    for rnd, home, away in _schedule():
        d = start + timedelta(weeks=rnd)
        xg_h = float(np.clip(rng.gamma(4, 0.38) * np.exp(strength[home] - strength[away] + 0.12), 0.2, 4.5))
        xg_a = float(np.clip(rng.gamma(4, 0.33) * np.exp(strength[away] - strength[home]), 0.1, 4.0))
        g_h, g_a = int(rng.poisson(xg_h)), int(rng.poisson(xg_a))
        poss_h = float(np.clip(50 + 18 * (strength[home] - strength[away]) + rng.normal(0, 5), 28, 72))
        for club, opp, venue, xg, xga, gf, ga, poss in ((home, away, "Home", xg_h, xg_a, g_h, g_a, poss_h),
                                                       (away, home, "Away", xg_a, xg_h, g_a, g_h, 100 - poss_h)):
            shots = int(max(gf, rng.poisson(xg * 8 + 3)))
            passes = int(rng.normal(300 + poss * 6, 40))
            duels, aer = int(rng.normal(105, 10)), int(rng.normal(32, 6))
            team_rows.append({
                "Team": club, "Opponent": opp, "Date": d.isoformat(), "Venue": venue, "Competition": LEAGUE,
                "Season": SEASON, "Goals For": gf, "Goals Against": ga, "xG": round(xg, 2), "xGA": round(xga, 2),
                "Possession": round(poss, 1), "Shots": shots, "SoT": int(min(shots, max(gf, rng.binomial(shots, 0.36)))),
                "Shots Against": int(rng.poisson(xga * 8 + 3)), "Big Chances": int(rng.poisson(xg * 1.4)),
                "Passes Completed": int(passes * rng.uniform(0.76, 0.9)), "Passes Attempted": passes,
                "Progressive Passes": int(rng.normal(30 + poss * 0.4, 6)),
                "Progressive Carries": int(rng.normal(15 + poss * 0.2, 4)), "Key Passes": int(rng.poisson(xg * 5 + 3)),
                "Final Third Entries": int(rng.normal(30 + poss * 0.6, 6)), "Box Entries": int(rng.normal(12 + xg * 6, 3)),
                "Crosses": int(rng.poisson(16)), "Set Piece Goals": int(rng.binomial(gf, 0.25)),
                "Set Piece Goals Against": int(rng.binomial(ga, 0.25)), "Tackles": int(rng.poisson(16)),
                "Interceptions": int(rng.poisson(10)), "Recoveries": int(rng.poisson(48)), "Duels": duels,
                "Duels Won": int(duels * rng.uniform(0.42, 0.58)), "Aerials": aer,
                "Aerials Won": int(aer * rng.uniform(0.38, 0.62)),
                "Opp Passes": int(rng.normal(150 + (100 - poss) * 2.2, 20)),
                "Def Actions": int(max(5, rng.normal(14 + strength[club] * 6, 3))), "Errors": int(rng.poisson(0.3)),
                "Counter Attacks": int(rng.poisson(3)),
                "Formation": formation[club] if rng.random() > 0.15 else str(rng.choice(FORMATIONS)),
                "Coach": f"Entraîneur {club.split()[-1]}",
            })
            player_rows += _player_lines(rng, roster[club], talent, club, opp, venue, d, gf)
    pd.DataFrame(team_rows).to_csv(out / "team_matches.csv", index=False)
    pd.DataFrame(player_rows).to_csv(out / "player_matches.csv", index=False)

    focus = "FC Aurore"
    focus_matches = [r for r in team_rows if r["Team"] == focus]
    _gps_summary(out, rng, roster[focus], focus_matches)
    first = focus_matches[0]
    fw = next(p for p in roster[focus] if p["pos"] == "ST")
    mf = next(p for p in roster[focus] if p["pos"] == "CM")
    kick1 = 600.0                              # 10' warm-up before kick-off
    kick2 = kick1 + (45 + 2 + 15) * 60         # 2' stoppage + 15' half-time
    for p in (fw, mf):
        _openfield_csv(out, rng, p, first["Date"], kick1, kick2)
    _rich_events(out, rng, focus, [r for r in player_rows if r["Squad"] == focus], focus_matches)
    _gpx_tcx_polar(out, rng)
    return {"focus_club": focus, "focus_match": first, "gps_players": [fw["name"], mf["name"]],
            "kickoff_offsets": {"1": kick1, "2": kick2}}


def _player_lines(rng, squad, talent, club, opp, venue, d, gf) -> list[dict]:
    gks = [p for p in squad if p["pos"] == "GK"]
    outfield = [p for p in squad if p["pos"] != "GK"]
    order = rng.permutation(len(outfield))
    starters = [gks[0]] + [outfield[i] for i in sorted(order[:10])]
    subs = [outfield[i] for i in order[10:13]]
    players = starters + subs
    w = np.array([RATES[GROUP[p["pos"]]][0] * talent[p["name"]] + 1e-3 for p in starters])
    scorers = list(rng.choice(len(starters), size=gf, p=w / w.sum())) if gf else []
    assisters = [int(rng.integers(0, len(players))) for _ in range(gf) if rng.random() < 0.75]
    rows = []
    for k, p in enumerate(players):
        starter = k < len(starters)
        mins = int(rng.choice([90, 90, 90, 85, 78, 70])) if starter else int(rng.integers(8, 30))
        r = RATES[GROUP[p["pos"]]]
        f = mins / 90 * talent[p["name"]]
        g = scorers.count(k)
        a = sum(1 for x in assisters if x == k and x not in scorers)
        sh = int(max(g, rng.poisson(r[2] * f)))
        xg_p = float(rng.gamma(2, r[0] * f / 2)) if r[0] and sh else 0.0  # no xG without a shot
        dr = int(rng.poisson(r[6] * f * 1.8))
        du, ae, tk = int(rng.poisson(r[11] * mins / 90)), int(rng.poisson(r[12] * mins / 90)), int(rng.poisson(r[8] * f))
        pa = int(max(1, rng.normal(r[14] * mins / 90, 5)))
        rows.append({
            "Player": p["name"], "Squad": club, "Pos": _match_pos(rng, p["pos"]), "Age": p["age"], "Nation": p["nat"],
            "Shirt Number": p["shirt"], "Height": p["height"], "Weight": p["weight"],
            "Date": d.isoformat(), "Opponent": opp, "Venue": venue, "Comp": LEAGUE, "Season": SEASON,
            "Starts": int(starter), "Min": mins, "Gls": g, "Ast": a, "PK": 0,
            "xG": round(xg_p, 2), "npxG": round(xg_p, 2), "xAG": round(float(rng.gamma(2, r[1] * f / 2)), 2),
            "Sh": sh, "SoT": int(min(sh, max(g, rng.binomial(sh, 0.38)))), "KP": int(rng.poisson(r[3] * f)),
            "PrgP": int(rng.poisson(r[4] * f)), "PrgC": int(rng.poisson(r[5] * f)),
            "Dribbles Completed": int(rng.binomial(dr, 0.5)), "Dribbles Attempted": dr,
            "Touches in Box": int(rng.poisson(r[7] * f)), "Passes Completed": int(pa * rng.uniform(0.7, 0.92)),
            "Passes Attempted": pa, "Tackles": tk, "Tackles Won": int(rng.binomial(tk, 0.6)),
            "Int": int(rng.poisson(r[9] * f)), "Recoveries": int(rng.poisson(r[10] * f)), "Duels": du,
            "Duels Won": int(rng.binomial(du, 0.5)), "Aerials": ae, "Aerials Won": int(rng.binomial(ae, 0.5)),
            "Pressures": int(rng.poisson(r[13] * f)), "Blocks": int(rng.poisson(0.6 * mins / 90)),
            "Errors": int(rng.poisson(0.05)), "Yellow Cards": int(rng.random() < 0.12), "Red Cards": 0,
        })
    return rows


def _match_pos(rng, pos: str) -> str:
    """Occasional positional changes so the development timeline has something real to show."""
    alt = {"CM": "DM", "DM": "CM", "LW": "RW", "RW": "LW", "AM": "CM", "LB": "CB"}
    return alt[pos] if pos in alt and rng.random() < 0.15 else pos


BASE_POS = {"GK": (6, 50), "CB": (24, 50), "LB": (34, 14), "RB": (34, 86), "DM": (40, 50), "CM": (52, 50),
            "AM": (66, 50), "LW": (72, 14), "RW": (72, 86), "ST": (82, 50)}


def _shot_xg_weight(x: float, y: float) -> float:
    """Distance/angle based weight (only used to SPREAD the provider-style per-match xG over shots)."""
    gx, gy = 100.0, 50.0
    dx, dy = (gx - x) * 1.05, (gy - y) * 0.68
    dist = max(1.0, (dx * dx + dy * dy) ** 0.5)
    return float(np.exp(-0.11 * dist))


def _rich_events(out: Path, rng, club: str, rows: list[dict], matches: list[dict]) -> None:
    """Event data for every match of the focus club, generated FROM each player's stat line so that
    counts (passes, shots, goals, tackles...) match the statistics file exactly."""
    by_date = {m["Date"]: m for m in matches}
    events = []

    def clip(v):
        return float(np.clip(v, 0.5, 99.5))

    for r in rows:
        m = by_date[r["Date"]]
        base = {"Date": r["Date"], "Team": club, "Opponent": m["Opponent"], "Venue": m["Venue"], "Player": r["Player"]}
        bx, by = BASE_POS[r["Pos"]]
        side_y = {"CB": rng.choice([35, 65]), "CM": rng.choice([35, 65])}.get(r["Pos"], by)
        mins = r["Min"]
        start_min = 0 if r["Starts"] else 90 - mins
        teammates = [x["Player"] for x in rows if x["Date"] == r["Date"] and x["Player"] != r["Player"]]

        def t():
            mi = int(rng.integers(start_min, max(start_min + 1, start_min + mins)))
            return {"Period": 1 if mi < 45 else 2, "Minute": mi, "Second": int(rng.integers(0, 60))}

        def loc(spread_x=12, spread_y=12, shift=0.0):
            return clip(rng.normal(bx + shift, spread_x)), clip(rng.normal(side_y, spread_y))

        def add(etype, x, y, **kw):
            events.append({**base, **t(), "Type": etype, "X": round(x, 1), "Y": round(y, 1), **kw})

        n_pass, n_cmp = r["Passes Attempted"], r["Passes Completed"]
        prog, kp, ast = r["PrgP"], r["KP"], r["Ast"]
        for i in range(n_pass):
            x, y = loc()
            if i < ast + kp:                       # key passes (assists first) end in/near the box
                ex, ey = clip(rng.uniform(84, 97)), clip(rng.normal(50, 14))
            elif i < ast + kp + prog:              # progressive: >= 25 % closer to goal
                ex, ey = clip(x + rng.uniform(22, 40)), clip(y + rng.normal(0, 15))
            else:
                ex, ey = clip(x + rng.normal(3, 12)), clip(y + rng.normal(0, 18))
            complete = i < ast + kp or rng.random() < (n_cmp - min(n_cmp, ast + kp)) / max(1, n_pass - ast - kp)
            add("pass", x, y, **{"End X": round(ex, 1), "End Y": round(ey, 1),
                                 "Outcome": "complete" if complete else "incomplete",
                                 "Recipient": rng.choice(teammates) if complete and teammates else None,
                                 "Assist": int(i < ast), "Key Pass": int(i < ast + kp)})
        for _ in range(int(n_cmp * 0.8)):        # ball receptions
            x, y = loc(shift=4)
            add("ball_receipt", x, y)
        for i in range(r["PrgC"] + int(rng.poisson(n_pass * 0.15))):
            x, y = loc()
            gain = rng.uniform(15, 30) if i < r["PrgC"] else rng.uniform(2, 10)
            add("carry", x, y, **{"End X": round(clip(x + gain), 1), "End Y": round(clip(y + rng.normal(0, 8)), 1)})
        for i in range(r["Dribbles Attempted"]):
            x, y = loc(shift=6)
            add("dribble", x, y, Outcome="complete" if i < r["Dribbles Completed"] else "incomplete")
        # shots: positions, then xG spread so that the per-match sum equals the stat line
        shots = [(clip(rng.normal(88, 6)), clip(rng.normal(50, 13))) for _ in range(r["Sh"])]
        w = np.array([_shot_xg_weight(x, y) for x, y in shots]) if shots else np.array([])
        xgs = (w / w.sum() * r["xG"]) if shots and w.sum() > 0 else w
        order = np.argsort(-xgs) if shots else []
        for rank, i in enumerate(order):
            x, y = shots[i]
            outcome = ("goal" if rank < r["Gls"] else "saved" if rank < r["SoT"]
                       else "blocked" if rng.random() < 0.3 else "off_target")
            body = "head" if (x > 90 and abs(y - 50) < 12 and rng.random() < 0.35) else rng.choice(["right_foot", "right_foot", "left_foot"])
            add("shot", x, y, Outcome=outcome, xG=round(float(xgs[i]), 3), **{"Body Part": body,
                "Situation": rng.choice(["open_play", "open_play", "open_play", "set_piece", "counter"])})
        for etype, n_tot, n_ok, shift in (("tackle", r["Tackles"], r["Tackles Won"], -10), ("duel", r["Duels"], r["Duels Won"], -4),
                                          ("aerial", r["Aerials"], r["Aerials Won"], -6)):
            for i in range(n_tot):
                x, y = loc(shift=shift)
                add(etype, x, y, Outcome="won" if i < n_ok else "lost")
        for etype, n, shift in (("interception", r["Int"], -12), ("recovery", r["Recoveries"], -8), ("pressure", r["Pressures"], 4),
                                ("block", r["Blocks"], -14), ("error", r["Errors"], -15),
                                ("clearance", int(rng.poisson(3 * mins / 90)) if r["Pos"] in ("CB", "LB", "RB", "GK") else 0, -16),
                                ("dispossessed", int(rng.poisson(1.2 * mins / 90)), 6)):
            for _ in range(n):
                x, y = loc(shift=shift)
                add(etype, x, y)
    pd.DataFrame(events).sort_values(["Date", "Period", "Minute", "Second"]).to_csv(out / "events_match1.csv", index=False)


def _speed_profile(rng, seconds: int, hz: int, work_rate: float) -> np.ndarray:
    n = seconds * hz
    v = np.zeros(n)
    cur = target = 1.5
    for i in range(n):
        if i % (hz * 4) == 0:
            u = rng.random()
            target = (rng.uniform(7.2, 8.8) if u < 0.025 * work_rate else rng.uniform(5.6, 6.8) if u < 0.08 * work_rate
                      else rng.uniform(3.0, 4.8) if u < 0.45 else rng.uniform(0.6, 2.5))
        cur += (target - cur) * (0.9 / hz) + rng.normal(0, 0.05)
        v[i] = max(0.0, cur)
    return v


def _openfield_csv(out: Path, rng, player: dict, day: str, k1: float, k2: float) -> None:
    hz = 10
    v = _speed_profile(rng, int(k2 + 47 * 60 + 300), hz, 1.3 if player["pos"] == "ST" else 1.0)
    v[: int(k1 * hz)] *= 0.55                               # warm-up
    v[int((k1 + 47 * 60) * hz): int(k2 * hz)] *= 0.12       # half-time
    t = np.arange(len(v)) / hz
    heading = np.cumsum(rng.normal(0, 0.05, len(v)))
    lat0, lon0 = 45.1885, 5.7245                            # arbitrary point, fictional pitch
    dx, dy = np.cumsum(v * np.cos(heading) / hz), np.cumsum(v * np.sin(heading) / hz)
    lat = lat0 + (dy % 68 - 34) / 110540
    lon = lon0 + (dx % 105 - 52) / (111320 * np.cos(np.radians(lat0)))
    acc = np.gradient(pd.Series(v).rolling(5, center=True, min_periods=1).mean().to_numpy(), t)
    ref = datetime.fromisoformat(day + "T14:50:00")
    header = (f"# OpenField Export : Reference time : {ref.isoformat()} : Centisecond time : 0\n"
              f'# Athlete: "{player["name"]}"\n# Activity: "Match"\n# Device: "Vector (synthétique)"\n')
    df = pd.DataFrame({"Timestamp": np.round(ref.timestamp() + t, 1), "Velocity": np.round(v, 3),
                       "Acceleration": np.round(acc, 3), "Latitude": np.round(lat, 7), "Longitude": np.round(lon, 7),
                       "Heart Rate": np.round(np.clip(120 + v * 10 + rng.normal(0, 3, len(v)), 60, 205)),
                       "Player Load": np.round(np.cumsum(np.abs(acc) * 0.009 + 0.002), 2)})
    (out / f"gps_openfield_{player['name'].replace(' ', '_')}.csv").write_text(header + df.to_csv(index=False))


def _gps_summary(out: Path, rng, roster: list, matches: list) -> None:
    rows = []
    days = sorted({date.fromisoformat(m["Date"]) for m in matches})
    for p in roster:
        grp = GROUP[p["pos"]]
        base = {"GK": 5200, "DF": 9800, "MF": 11100, "FW": 10200}[grp]
        hsr = {"GK": 80, "DF": 600, "MF": 820, "FW": 900}[grp]
        vmax = {"GK": 26, "DF": 31.5, "MF": 31, "FW": 33}[grp] + rng.normal(0, 0.8)
        for d in days:
            for offset, kind, factor in ((0, "Match", 1.0), (-1, "MD-1 Training", 0.45), (-3, "MD-3 Training", 0.7),
                                         (-4, "MD-4 Training", 0.8), (2, "MD+2 Recovery", 0.35)):
                f = factor * rng.normal(1, 0.06)
                if d == days[-6] and kind == "Match" and p["pos"] == "ST":
                    f *= 1.45  # deliberate load spike so the anomaly detector has something to find
                dur = (95 if kind == "Match" else 75) * rng.normal(1, 0.05)
                td = base * f
                rows.append({"Player Name": p["name"], "Session Date": (d + timedelta(days=offset)).strftime("%d/%m/%Y"),
                             "Session Title": kind, "Duration (min)": round(dur, 1), "Total Distance (m)": round(td),
                             "Distance Per Min": round(td / dur, 1),
                             "Max Speed (km/h)": round(vmax * (0.85 + 0.15 * min(f, 1)), 1),
                             "HSR Distance (m)": round(hsr * f * rng.normal(1, 0.12)),
                             "Sprint Distance (m)": round(hsr * 0.28 * f * rng.normal(1, 0.2)),
                             "Sprints": int(rng.poisson(14 * f)), "Accelerations": int(rng.poisson(48 * f)),
                             "Decelerations": int(rng.poisson(52 * f)),
                             "HML Distance (m)": round(td * 0.18 * rng.normal(1, 0.1))})
    pd.DataFrame(rows).to_csv(out / "gps_statsports_summary.csv", index=False)


def _gpx_tcx_polar(out: Path, rng) -> None:
    n = 900
    v = _speed_profile(rng, n, 1, 1.0)
    t0 = datetime(2025, 9, 3, 10, 0, 0)
    lat0, lon0 = 45.19, 5.72
    heading = np.cumsum(rng.normal(0, 0.15, n))
    lat = lat0 + np.cumsum(v * np.sin(heading)) / 110540
    lon = lon0 + np.cumsum(v * np.cos(heading)) / (111320 * np.cos(np.radians(lat0)))
    hr = np.clip(110 + v * 12 + rng.normal(0, 2, n), 60, 200).round()
    pts = "".join(f'<trkpt lat="{lat[i]:.7f}" lon="{lon[i]:.7f}"><time>{(t0 + timedelta(seconds=i)).isoformat()}Z</time>'
                  f"<extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>{int(hr[i])}</gpxtpx:hr></gpxtpx:TrackPointExtension>"
                  "</extensions></trkpt>" for i in range(n))
    (out / "gps_run.gpx").write_text(
        '<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="Garmin Demo (synthetique)" '
        'xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">'
        f"<trk><name>Entrainement</name><trkseg>{pts}</trkseg></trk></gpx>")
    dist = np.cumsum(v)
    tps = "".join(f"<Trackpoint><Time>{(t0 + timedelta(seconds=i)).isoformat()}Z</Time><Position><LatitudeDegrees>{lat[i]:.7f}"
                  f"</LatitudeDegrees><LongitudeDegrees>{lon[i]:.7f}</LongitudeDegrees></Position><DistanceMeters>{dist[i]:.2f}"
                  f"</DistanceMeters><HeartRateBpm><Value>{int(hr[i])}</Value></HeartRateBpm></Trackpoint>" for i in range(n))
    (out / "gps_run.tcx").write_text(
        '<?xml version="1.0" encoding="UTF-8"?><TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">'
        f'<Activities><Activity Sport="Other"><Id>{t0.isoformat()}Z</Id><Lap StartTime="{t0.isoformat()}Z"><Track>{tps}</Track>'
        "</Lap><Creator><Name>Demo TCX</Name></Creator></Activity></Activities></TrainingCenterDatabase>")
    head = ("Name,Sport,Date,Start time,Duration,Total distance (km),Average heart rate (bpm)\n"
            f"Joueur Polar Demo,SOCCER,{t0:%d-%m-%Y},{t0:%H:%M:%S},00:15:00,{dist[-1] / 1000:.2f},{int(hr.mean())}\n")
    body = pd.DataFrame({"Sample rate": [1] * n, "Time": [f"{i // 3600:02d}:{i % 3600 // 60:02d}:{i % 60:02d}" for i in range(n)],
                         "HR (bpm)": hr.astype(int), "Speed (km/h)": np.round(v * 3.6, 2), "Distances (m)": np.round(dist, 1)})
    (out / "gps_polar.csv").write_text(head + body.to_csv(index=False))


if __name__ == "__main__":
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent / "demo_data"
    info = build(target)
    print(f"Données SYNTHÉTIQUES générées dans {target}")
    print(info)
