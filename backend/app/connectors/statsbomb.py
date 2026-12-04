"""StatsBomb Open Data -> platform formats (team rows, player rows, events).

Source: https://github.com/statsbomb/open-data (free, attribution to StatsBomb required).
Coordinates: StatsBomb uses a 120 x 80 pitch with the acting team always attacking left -> right;
they are rescaled to the platform's 0-100 convention (same orientation).
Every number here is either copied from StatsBomb (xG, outcomes, locations) or counted from its events.
"""
from __future__ import annotations

import json
import math
from collections import defaultdict

import pandas as pd

POSITIONS = {
    "Goalkeeper": "GK", "Right Back": "RB", "Left Back": "LB", "Right Wing Back": "RWB", "Left Wing Back": "LWB",
    "Center Back": "CB", "Right Center Back": "CB", "Left Center Back": "CB",
    "Center Defensive Midfield": "DM", "Right Defensive Midfield": "DM", "Left Defensive Midfield": "DM",
    "Center Midfield": "CM", "Right Center Midfield": "CM", "Left Center Midfield": "CM",
    "Center Attacking Midfield": "AM", "Right Attacking Midfield": "AM", "Left Attacking Midfield": "AM",
    "Right Midfield": "RM", "Left Midfield": "LM", "Right Wing": "RW", "Left Wing": "LW",
    "Center Forward": "ST", "Right Center Forward": "ST", "Left Center Forward": "ST", "Secondary Striker": "SS",
}
ON_TARGET = {"Goal", "Saved", "Saved to Post", "Saved Off Target"}
SET_PIECE = {"Free Kick", "Corner", "Penalty"}
WON = {"Won", "Success", "Success In Play", "Success Out"}
PLAYER_COUNTS = ("Gls", "Ast", "PK", "Sh", "SoT", "KP", "PrgP", "PrgC", "Dribbles Completed", "Dribbles Attempted",
                 "Touches in Box", "Passes Completed", "Passes Attempted", "Tackles", "Tackles Won", "Int", "Recoveries",
                 "Duels", "Duels Won", "Aerials", "Aerials Won", "Pressures", "Blocks", "Errors", "Crosses Completed",
                 "Crosses Attempted")


def sx(x):
    return None if x is None else round(x / 120 * 100, 2)


def sy(y):
    return None if y is None else round(y / 80 * 100, 2)


def season_label(name: str) -> str:
    return name.replace("/", "-")


def _clock(s: str | None) -> float | None:
    if not s:
        return None
    m, sec = s.split(":")
    return int(m) + int(sec) / 60


def _dist_goal(x, y):
    return math.hypot(105 - x * 1.05, 34 - y * 0.68)


def _progressive(x, y, ex, ey):
    gain = _dist_goal(x, y) - _dist_goal(ex, ey)
    if x < 50 and ex < 50:
        return gain >= 30
    if x < 50 <= ex:
        return gain >= 15
    return gain >= 10


GK_KIND = {"Shot Saved": "save", "Shot Saved Off Target": "save", "Shot Saved to Post": "save", "Saved to Post": "save",
           "Penalty Saved": "save", "Penalty Saved to Post": "save", "Goal Conceded": "conceded", "Penalty Conceded": "conceded",
           "Collected": "claim", "Punch": "punch", "Smother": "smother", "Keeper Sweeper": "sweeper"}
PASS_KIND = {"Corner": "corner", "Free Kick": "free_kick", "Throw-in": "throw_in", "Goal Kick": "goal_kick", "Kick Off": "kick_off"}


def _freeze(ff) -> list | None:
    """Shot freeze frame (StatsBomb): [x, y, teammate 0/1, goalkeeper 0/1] per visible player, platform coordinates."""
    out = [[sx(p["location"][0]), sy(p["location"][1]), int(bool(p.get("teammate"))), int((p.get("position") or {}).get("name") == "Goalkeeper")]
           for p in ff or [] if p.get("location")]
    return out or None


def _in_box(x, y):
    return x >= 100 * 88.5 / 105 and 100 * 13.84 / 68 <= y <= 100 * 54.16 / 68


def convert_match(match: dict, events: list[dict], lineups: list[dict], competition: str, season: str,
                  event_teams: set[str] | None = None) -> dict[str, pd.DataFrame]:
    # Period 5 = penalty shoot-out: not part of the match statistics (goals, shots, minutes).
    events = [e for e in events if e.get("period", 1) != 5]
    home, away = match["home_team"]["home_team_name"], match["away_team"]["away_team_name"]
    date = match["match_date"]
    managers = {home: ((match["home_team"].get("managers") or [{}])[0]).get("name"),
                away: ((match["away_team"].get("managers") or [{}])[0]).get("name")}
    end_minute = max((e.get("minute", 0) + e.get("second", 0) / 60 for e in events), default=90)
    xg_by_shot = {e["id"]: (e.get("shot") or {}).get("statsbomb_xg") for e in events if e["type"]["name"] == "Shot"}

    players: dict[str, dict] = {}
    for team_l in lineups:
        tn = team_l["team_name"]
        for p in team_l["lineup"]:
            if not p.get("positions"):
                continue  # unused substitute
            mins = 0.0
            for pos in p["positions"]:
                a, b = _clock(pos.get("from")) or 0, _clock(pos.get("to"))
                mins += (b if b is not None else end_minute) - a
            first = p["positions"][0]
            cards = [c.get("card_type", "") for c in p.get("cards", [])]
            players[p["player_name"]] = {
                "Player": p["player_name"], "Squad": tn, "Pos": POSITIONS.get(first["position"], first["position"]),
                "Nation": (p.get("country") or {}).get("name"), "Shirt Number": p.get("jersey_number"),
                "Date": date, "Opponent": away if tn == home else home, "Venue": "Home" if tn == home else "Away",
                "Comp": competition, "Season": season, "Starts": int(first.get("start_reason") == "Starting XI"),
                "Min": round(min(max(mins, 0), 130)),
                "Yellow Cards": sum("Yellow" in c for c in cards), "Red Cards": sum("Red" in c for c in cards),
            }
    stat: dict = defaultdict(lambda: defaultdict(float))
    team: dict = defaultdict(lambda: defaultdict(float))
    duration: dict = defaultdict(float)
    formation: dict = {}
    rows_ev = []

    def add(pname, key, v=1.0):
        if pname in players:
            stat[pname][key] += float(v)

    for e in events:
        t = e["type"]["name"]
        tname = (e.get("team") or {}).get("name")
        pname = (e.get("player") or {}).get("name")
        loc = e.get("location") or [None, None]
        x, y = sx(loc[0]), sy(loc[1])
        if e.get("possession_team"):
            duration[e["possession_team"]["name"]] += e.get("duration") or 0
        if t == "Starting XI":
            f = str((e.get("tactics") or {}).get("formation", ""))
            formation[tname] = "-".join(f) if f.isdigit() else f
            continue
        ev = None
        if t == "Pass":
            p = e["pass"]
            ok = p.get("outcome") is None
            ex, ey = sx(p["end_location"][0]), sy(p["end_location"][1])
            kp = bool(p.get("shot_assist") or p.get("goal_assist"))
            prog = ok and x is not None and _progressive(x, y, ex, ey)
            add(pname, "Passes Attempted"); add(pname, "Passes Completed", ok)
            add(pname, "KP", kp); add(pname, "Ast", bool(p.get("goal_assist"))); add(pname, "PrgP", prog)
            if p.get("assisted_shot_id") and xg_by_shot.get(p["assisted_shot_id"]):
                add(pname, "xAG", xg_by_shot[p["assisted_shot_id"]])
            if p.get("cross"):
                add(pname, "Crosses Attempted"); add(pname, "Crosses Completed", ok)
            if p.get("aerial_won"):
                add(pname, "Aerials"); add(pname, "Aerials Won")
            tm = team[tname]
            tm["Passes Attempted"] += 1; tm["Passes Completed"] += ok; tm["Key Passes"] += kp
            tm["Crosses"] += bool(p.get("cross")); tm["Progressive Passes"] += prog
            if ok and x is not None and x < 66.7 <= ex:
                tm["Final Third Entries"] += 1
            if ok and x is not None and _in_box(ex, ey) and not _in_box(x, y):
                tm["Box Entries"] += 1
            if x is not None and x < 60:
                tm["_own60_passes"] += 1
            tech = (p.get("technique") or {}).get("name")
            xa = xg_by_shot.get(p.get("assisted_shot_id")) if p.get("assisted_shot_id") else None
            ext = {"h": {"Ground Pass": "ground", "Low Pass": "low", "High Pass": "high"}.get((p.get("height") or {}).get("name")),
                   "pt": PASS_KIND.get((p.get("type") or {}).get("name"), "open"), "cr": int(bool(p.get("cross"))),
                   "tb": int(bool(p.get("through_ball")) or tech == "Through Ball"), "sw": int(bool(p.get("switch"))),
                   "cb": int(bool(p.get("cut_back"))), "aw": int(bool(p.get("aerial_won")))}
            if xa:
                ext["xa"] = round(xa, 4)
            ev = {"Type": "pass", "End X": ex, "End Y": ey, "Outcome": "complete" if ok else "incomplete",
                  "Recipient": (p.get("recipient") or {}).get("name"), "Key Pass": int(kp),
                  "Assist": int(bool(p.get("goal_assist"))), "_x": ext}
        elif t == "Shot":
            s = e["shot"]
            o = s["outcome"]["name"]
            xg_raw = s.get("statsbomb_xg")
            xg = xg_raw or 0.0  # sums only; a shot without provider xG keeps xG = None on the event
            pen = s["type"]["name"] == "Penalty"
            add(pname, "Sh"); add(pname, "xG", xg); add(pname, "npxG", 0 if pen else xg); add(pname, "SoT", o in ON_TARGET)
            if o == "Goal":
                add(pname, "Gls"); add(pname, "PK", pen)
                if s["type"]["name"] in SET_PIECE or (e.get("play_pattern") or {}).get("name") in ("From Corner", "From Free Kick"):
                    team[tname]["Set Piece Goals"] += 1
            if x is not None and _in_box(x, y):
                add(pname, "Touches in Box")
            team[tname]["Shots"] += 1; team[tname]["SoT"] += o in ON_TARGET; team[tname]["xG"] += xg
            body = (s.get("body_part") or {}).get("name", "")
            ev = {"Type": "shot", "xG": round(xg_raw, 4) if xg_raw is not None else None,
                  "Outcome": "goal" if o == "Goal" else "saved" if o in ON_TARGET else "blocked" if o == "Blocked" else "off_target",
                  "Body Part": {"Head": "head", "Left Foot": "left_foot", "Right Foot": "right_foot"}.get(body, "other"),
                  "Situation": {"Penalty": "penalty", "Free Kick": "set_piece", "Corner": "set_piece"}.get(
                      s["type"]["name"], "counter" if (e.get("play_pattern") or {}).get("name") == "From Counter" else "open_play")}
            end = s.get("end_location") or []
            ext = {"tech": (s.get("technique") or {}).get("name"), "ft": int(bool(s.get("first_time"))), "oo": int(bool(s.get("one_on_one"))),
                   "aw": int(bool(s.get("aerial_won")))}
            if len(end) >= 2 and o != "Blocked":
                ext["gy"] = end[1]
                if len(end) >= 3:
                    ext["gz"] = end[2]
            if ff := _freeze(s.get("freeze_frame")):
                ext["ff"] = ff
            ev["_x"] = ext
        elif t == "Carry":
            c = e["carry"]
            ex, ey = sx(c["end_location"][0]), sy(c["end_location"][1])
            if x is not None and _progressive(x, y, ex, ey):
                add(pname, "PrgC"); team[tname]["Progressive Carries"] += 1
            if x is not None and _in_box(ex, ey) and not _in_box(x, y):
                team[tname]["Box Entries"] += 1
            ev = {"Type": "carry", "End X": ex, "End Y": ey}
        elif t == "Ball Receipt*":
            if (e.get("ball_receipt") or {}).get("outcome") is None:
                if x is not None and _in_box(x, y):
                    add(pname, "Touches in Box")
                ev = {"Type": "ball_receipt"}
        elif t == "Dribble":
            ok = e["dribble"]["outcome"]["name"] == "Complete"
            add(pname, "Dribbles Attempted"); add(pname, "Dribbles Completed", ok); add(pname, "Duels"); add(pname, "Duels Won", ok)
            ev = {"Type": "dribble", "Outcome": "complete" if ok else "incomplete"}
        elif t == "Duel":
            d = e["duel"]
            if d["type"]["name"] == "Aerial Lost":
                add(pname, "Aerials"); team[tname]["Aerials"] += 1
                ev = {"Type": "aerial", "Outcome": "lost"}
            else:
                won = (d.get("outcome") or {}).get("name") in WON
                add(pname, "Tackles"); add(pname, "Tackles Won", won); add(pname, "Duels"); add(pname, "Duels Won", won)
                team[tname]["Tackles"] += 1; team[tname]["Duels"] += 1; team[tname]["Duels Won"] += won
                if x is not None and x >= 40:
                    team[tname]["_def_actions_high"] += 1
                ev = {"Type": "tackle", "Outcome": "won" if won else "lost"}
        elif t == "Interception":
            won = (e["interception"].get("outcome") or {}).get("name") in WON
            add(pname, "Int"); team[tname]["Interceptions"] += 1
            if x is not None and x >= 40:
                team[tname]["_def_actions_high"] += 1
            ev = {"Type": "interception", "Outcome": "won" if won else "lost"}
        elif t == "Ball Recovery":
            if not (e.get("ball_recovery") or {}).get("recovery_failure"):
                add(pname, "Recoveries"); team[tname]["Recoveries"] += 1
                ev = {"Type": "recovery"}
        elif t == "Clearance":
            if (e.get("clearance") or {}).get("aerial_won"):
                add(pname, "Aerials"); add(pname, "Aerials Won")
                team[tname]["Aerials"] += 1; team[tname]["Aerials Won"] += 1
            ev = {"Type": "clearance", "_x": {"aw": int(bool((e.get("clearance") or {}).get("aerial_won")))}}
        elif t == "Pressure":
            add(pname, "Pressures")
            ev = {"Type": "pressure"}
        elif t == "Block":
            add(pname, "Blocks")
            ev = {"Type": "block"}
        elif t == "Foul Committed":
            if x is not None and x >= 40:
                team[tname]["_def_actions_high"] += 1
            card = ((e.get("foul_committed") or {}).get("card") or {}).get("name")
            ev = {"Type": "foul", "_x": {"card": card} if card else {}}
        elif t == "Foul Won":
            ev = {"Type": "foul_won"}
        elif t == "Goal Keeper":
            kind = GK_KIND.get(((e.get("goalkeeper") or {}).get("type") or {}).get("name"))
            if kind:
                ev = {"Type": "keeper", "_x": {"gk": kind}}
        elif t == "Dispossessed":
            ev = {"Type": "dispossessed"}
        elif t == "Miscontrol":
            if (e.get("miscontrol") or {}).get("aerial_won"):
                add(pname, "Aerials"); add(pname, "Aerials Won")
            ev = {"Type": "miscontrol"}
        elif t == "Error":
            add(pname, "Errors")
            ev = {"Type": "error"}
        if ev and x is not None and (event_teams is None or tname in event_teams):
            ext = {"up": int(bool(e.get("under_pressure"))), **{k: v for k, v in (ev.pop("_x", None) or {}).items() if v not in (None, 0)}}
            ev["Extra"] = json.dumps(ext, separators=(",", ":"))
            rows_ev.append({"Date": date, "Team": tname, "Opponent": away if tname == home else home,
                            "Venue": "Home" if tname == home else "Away", "Period": e.get("period"),
                            "Minute": e.get("minute"), "Second": e.get("second"), "Player": pname, "X": x, "Y": y, **ev})

    player_rows = []
    for name, base in players.items():
        s = stat[name]
        player_rows.append({**base, **{k: int(s.get(k, 0)) for k in PLAYER_COUNTS},
                            **{k: round(s.get(k, 0.0), 3) for k in ("xG", "npxG", "xAG")}})
    total = sum(duration.values()) or 1
    score = {home: match.get("home_score"), away: match.get("away_score")}
    team_rows = []
    for tn, opp in ((home, away), (away, home)):
        tm, om = team[tn], team[opp]
        team_rows.append({
            "Team": tn, "Opponent": opp, "Date": date, "Venue": "Home" if tn == home else "Away", "Competition": competition,
            "Season": season, "Goals For": score[tn], "Goals Against": score[opp], "xG": round(tm["xG"], 3),
            "xGA": round(om["xG"], 3), "Possession": round(duration[tn] / total * 100, 1), "Shots": int(tm["Shots"]),
            "SoT": int(tm["SoT"]), "Shots Against": int(om["Shots"]), "Passes Completed": int(tm["Passes Completed"]),
            "Passes Attempted": int(tm["Passes Attempted"]), "Progressive Passes": int(tm["Progressive Passes"]),
            "Progressive Carries": int(tm["Progressive Carries"]), "Key Passes": int(tm["Key Passes"]),
            "Final Third Entries": int(tm["Final Third Entries"]), "Box Entries": int(tm["Box Entries"]),
            "Crosses": int(tm["Crosses"]), "Set Piece Goals": int(tm["Set Piece Goals"]), "Tackles": int(tm["Tackles"]),
            "Interceptions": int(tm["Interceptions"]), "Recoveries": int(tm["Recoveries"]), "Duels": int(tm["Duels"]),
            "Duels Won": int(tm["Duels Won"]), "Aerials": int(tm["Aerials"]), "Aerials Won": int(tm["Aerials Won"]),
            "Opp Passes": int(om["_own60_passes"]), "Def Actions": int(tm["_def_actions_high"]),
            "Formation": formation.get(tn), "Coach": managers.get(tn),
        })
    return {"team": pd.DataFrame(team_rows), "players": pd.DataFrame(player_rows), "events": pd.DataFrame(rows_ev)}
