"""Match Center on a StatsBomb-format match (synthetic events, real converter and importer)."""
from fastapi.testclient import TestClient

from app.main import app
from tests.test_ai_statsbomb import LINEUPS, MATCH

c = TestClient(app)


def _ev(i, t, team, player, loc, minute=10, **kw):
    return {"id": i, "index": 1, "type": {"name": t}, "team": {"name": team}, "player": {"name": player}, "period": 1,
            "minute": minute, "second": 0, "location": loc, "possession_team": {"name": team}, "duration": 1.0, **kw}


def test_match_center_both_teams_lineups_shots_and_player_maps():
    match = {**MATCH, "match_id": 777001, "home_team": {"home_team_name": "MC Home", "managers": []},
             "away_team": {"away_team_name": "MC Away", "managers": []}, "home_score": 1, "away_score": 0}
    lineups = [{**LINEUPS[0], "team_name": "MC Home", "lineup": [
        {"player_name": "MC Nine", "jersey_number": 9, "cards": [], "positions": [{"position": "Center Forward", "from": "00:00", "to": None, "start_reason": "Starting XI"}]},
        {"player_name": "MC Ten", "jersey_number": 10, "cards": [], "positions": [{"position": "Center Attacking Midfield", "from": "00:00", "to": None, "start_reason": "Starting XI"}]}]},
        {**LINEUPS[1], "team_name": "MC Away", "lineup": [
        {"player_name": "MC Four", "jersey_number": 4, "cards": [], "positions": [{"position": "Center Back", "from": "00:00", "to": None, "start_reason": "Starting XI"}]}]}]

    def p(i, who, to, ok=True, kp=False, m=5):
        return _ev(i, "Pass", "MC Home", who, [60, 40], minute=m, **{"pass": {
            "end_location": [90, 35], "recipient": {"name": to}, **({} if ok else {"outcome": {"name": "Incomplete"}}),
            **({"shot_assist": True, "assisted_shot_id": "s1"} if kp else {})}})

    events = [p("p1", "MC Ten", "MC Nine"), p("p2", "MC Ten", "MC Nine"), p("p3", "MC Ten", "MC Nine"), p("p4", "MC Ten", "MC Nine", ok=False),
              p("p5", "MC Ten", "MC Nine", kp=True, m=20),
              _ev("s1", "Shot", "MC Home", "MC Nine", [110, 40], minute=21, shot={"statsbomb_xg": 0.45, "outcome": {"name": "Goal"},
                                                                              "type": {"name": "Open Play"}, "body_part": {"name": "Right Foot"}}),
              _ev("s2", "Shot", "MC Away", "MC Four", [95, 30], minute=60, shot={"statsbomb_xg": 0.05, "outcome": {"name": "Off T"},
                                                                             "type": {"name": "Open Play"}, "body_part": {"name": "Head"}}),
              _ev("d1", "Interception", "MC Away", "MC Four", [30, 40], minute=6, interception={"outcome": {"name": "Won"}})]
    r = c.post("/api/connectors/statsbomb/match", json={"match": match, "events": events, "lineups": lineups,
                                                         "competition": "MC Cup", "season": "2022"}).json()
    assert r["status"] == "imported"
    mid = next(x["id"] for x in c.get("/api/match-center/matches").json() if x["home"] == "MC Home")
    mc = c.get(f"/api/matches/{mid}/center").json()
    assert mc["match"]["score"] == {"home": 1, "away": 0} and mc["available"]
    stats = {s["key"]: s for s in mc["team_stats"]}
    assert stats["xg"]["home"] == 0.45 and stats["xg"]["away"] == 0.05 and stats["shots"]["away"] == 1
    assert stats["passes"]["home"] == 5 and stats["pass_pct"]["home"] == 80 and stats["interceptions"]["away"] == 1
    assert {s["team"] for s in mc["shots"]} == {"home", "away"}
    home = {pl["name"]: pl for pl in mc["lineups"]["home"]}
    assert home["MC Ten"]["passes"] == 5 and home["MC Ten"]["passes_ok"] == 4 and home["MC Ten"]["key_passes"] == 1
    assert home["MC Nine"]["goals"] == 1 and home["MC Nine"]["xg"] == 0.45 and home["MC Nine"]["starter"]
    net = mc["networks"]["home"]
    assert any(e["count"] >= 3 for e in net["edges"]) and {n["name"] for n in net["nodes"]} == {"MC Ten", "MC Nine"}
    pl = c.get(f"/api/matches/{mid}/players/{home['MC Ten']['player_id']}").json()
    assert pl["available"] and len(pl["passes"]["passes"]) == 5
    assert sum(1 for x in pl["passes"]["passes"] if x["complete"] is False) == 1
    assert c.get("/api/matches/999999/center").status_code == 404


def test_team_without_events_is_unknown_not_zero():
    from app.analytics.match_center import _team_rows
    rows = {r["key"]: r for r in _team_rows({"home": [], "away": []}, {"home": {"possession": 40}}, {"home": 1, "away": 2})}
    assert rows["goals"]["home"] == 1 and rows["possession"]["home"] == 40
    assert "shots" not in rows and "passes" not in rows      # both unknown: the line is not shown at all


def test_match_events_and_sequences():
    mid = next(x["id"] for x in c.get("/api/match-center/matches").json() if x["home"] == "MC Home")
    r = c.get(f"/api/matches/{mid}/events").json()
    evs = r["events"]
    assert [e["t"] for e in evs] == sorted(e["t"] for e in evs)
    shot = next(e for e in evs if e["type"] == "shot" and e["team"] == "home")
    chain = next(ch for ch in r["chains"] if ch["id"] == shot["chain"])
    assert chain["team"] == "home" and chain["shot"] and chain["goal"] and chain["xg"] == 0.45
    assert all(e["team"] == "home" for e in evs if e["chain"] == chain["id"])
    away_int = next(e for e in evs if e["type"] == "interception")
    assert away_int["chain"] != evs[0]["chain"] or away_int["team"] == evs[0]["team"]
    center = c.get(f"/api/matches/{mid}/center").json()
    assert len(center["points"]["home"]) >= 6


def test_ratings_momentum_and_extended_stats():
    from app.analytics.match_center import rating
    base = {"goals": 0, "assists": 0, "xg": None, "key_passes": 0, "xt": None, "dribbles_ok": 0, "tackles_won": 0, "interceptions": 0,
            "recoveries": 0, "lost": 0, "passes": 0, "pass_pct": None}
    assert rating(base, 90) == 6.0 and rating(base, 10) is None and rating(base, 90, "GK") is None
    assert rating({**base, "goals": 2, "xg": 1.0}, 90) == 8.3
    assert rating({**base, "goals": 1, "pen_goals": 1, "xg": 0.78, "npxg": 0.0}, 90) == 6.5   # a penalty weighs less
    assert rating({**base, "goals": 9}, 90) == 10.0 and rating({**base, "lost": 200}, 90) == 3.0
    mid = next(x["id"] for x in c.get("/api/match-center/matches").json() if x["home"] == "MC Home")
    mc = c.get(f"/api/matches/{mid}/center").json()
    assert mc["momentum"][21]["home"] > 0 and mc["momentum"][21]["net"] > 0      # the goal at 21'
    assert all(p.get("rating") is not None for p in mc["lineups"]["home"])
    keys = {s["key"] for s in mc["team_stats"]}
    assert {"box_touches", "shots_in_box_pct", "avg_shot_distance", "long_balls"} <= keys
    assert "Note FI" in mc["rating_formula"]


def test_player_highlights():
    mid = next(x["id"] for x in c.get("/api/match-center/matches").json() if x["home"] == "MC Home")
    mc = c.get(f"/api/matches/{mid}/center").json()
    nine = next(p for p in mc["lineups"]["home"] if p["name"] == "MC Nine")
    ten = next(p for p in mc["lineups"]["home"] if p["name"] == "MC Ten")
    h9 = c.get(f"/api/matches/{mid}/players/{nine['player_id']}").json()["highlights"]
    assert [h["kind"] for h in h9] == ["goal"] and h9[0]["chain"] is not None and h9[0]["minute"] == 21
    h10 = [h["kind"] for h in c.get(f"/api/matches/{mid}/players/{ten['player_id']}").json()["highlights"]]
    assert "key_pass" in h10


def test_enriched_statsbomb_details_and_reimport_without_duplicates():
    match = {**MATCH, "match_id": 777009, "home_team": {"home_team_name": "EN Home", "managers": []},
             "away_team": {"away_team_name": "EN Away", "managers": []}, "home_score": 1, "away_score": 0}
    pos = lambda p: [{"position": p, "from": "00:00", "to": None, "start_reason": "Starting XI"}]  # noqa: E731
    lineups = [{**LINEUPS[0], "team_name": "EN Home", "lineup": [{"player_name": "EN Nine", "jersey_number": 9, "cards": [], "positions": pos("Center Forward")},
                                                                   {"player_name": "EN Ten", "jersey_number": 10, "cards": [], "positions": pos("Center Attacking Midfield")}]},
               {**LINEUPS[1], "team_name": "EN Away", "lineup": [{"player_name": "EN Keeper", "jersey_number": 1, "cards": [], "positions": pos("Goalkeeper")}]}]
    events = [
        _ev("p1", "Pass", "EN Home", "EN Ten", [60, 40], minute=20, under_pressure=True, **{"pass": {
            "end_location": [100, 30], "recipient": {"name": "EN Nine"}, "height": {"name": "Ground Pass"}, "through_ball": True,
            "shot_assist": True, "assisted_shot_id": "s1"}}),
        _ev("s1", "Shot", "EN Home", "EN Nine", [108, 38], minute=20, shot={
            "statsbomb_xg": 0.4, "outcome": {"name": "Goal"}, "type": {"name": "Open Play"}, "body_part": {"name": "Right Foot"},
            "end_location": [120, 41.5, 1.2], "first_time": True,
            "freeze_frame": [{"location": [118, 40], "teammate": False, "position": {"name": "Goalkeeper"}},
                             {"location": [112, 37], "teammate": False, "position": {"name": "Center Back"}}]}),
        _ev("g1", "Goal Keeper", "EN Away", "EN Keeper", [2, 40], minute=20, goalkeeper={"type": {"name": "Goal Conceded"}}),
        _ev("g2", "Goal Keeper", "EN Away", "EN Keeper", [3, 42], minute=50, goalkeeper={"type": {"name": "Shot Saved"}}),
        _ev("f1", "Foul Committed", "EN Away", "EN Keeper", [70, 40], minute=30, foul_committed={"card": {"name": "Yellow Card"}}),
    ]
    body = {"match": match, "events": events, "lineups": lineups, "competition": "EN Cup", "season": "2022"}
    assert c.post("/api/connectors/statsbomb/match", json=body).json()["status"] == "imported"
    assert c.post("/api/connectors/statsbomb/match", json={**body, "force": True}).json()["status"] == "imported"
    mid = next(x["id"] for x in c.get("/api/match-center/matches").json() if x["home"] == "EN Home")
    mc = c.get(f"/api/matches/{mid}/center").json()
    assert mc["enriched"] is True and mc["events"] == 5        # re-import replaced the rows, no duplicates
    shot = mc["shots"][0]
    assert shot["freeze"] and len(shot["freeze"]) == 2 and shot["freeze"][0][3] == 1
    assert shot["goal_y"] == 41.5 and shot["goal_z"] == 1.2 and shot["first_time"] and shot["assist_by"] == "EN Ten"
    keeper = next(p for p in mc["lineups"]["away"] if p["name"] == "EN Keeper")
    d = c.get(f"/api/matches/{mid}/players/{keeper['player_id']}").json()["detail"]
    assert d["gk_saves"] == 1 and d["gk_conceded"] == 1 and d["gk_save_pct"] == 50 and d["fouls"] == 1 and d["cards"] == ["Yellow Card"]
    ten = next(p for p in mc["lineups"]["home"] if p["name"] == "EN Ten")
    d = c.get(f"/api/matches/{mid}/players/{ten['player_id']}").json()["detail"]
    assert d["xa"] == 0.4 and d["through_balls"] == 1 and d["passes_under_pressure"] == 1 and d["pressure_pass_pct"] == 100
    assert mc["segments"][1]["home_xg"] == 0.4


def test_usual_name_from_statsbomb_nickname_is_used_for_display():
    match = {**MATCH, "match_id": 777011, "home_team": {"home_team_name": "NK Home", "managers": []},
             "away_team": {"away_team_name": "NK Away", "managers": []}, "home_score": 1, "away_score": 0}
    pos = [{"position": "Center Forward", "from": "00:00", "to": None, "start_reason": "Starting XI"}]
    lineups = [{**LINEUPS[0], "team_name": "NK Home", "lineup": [{"player_name": "Lionel Andrés Nk Cuccittini", "player_nickname": "Lionel Nk",
                                                                   "jersey_number": 10, "cards": [], "positions": pos}]},
               {**LINEUPS[1], "team_name": "NK Away", "lineup": []}]
    events = [_ev("s1", "Shot", "NK Home", "Lionel Andrés Nk Cuccittini", [110, 40], minute=21, shot={
        "statsbomb_xg": 0.4, "outcome": {"name": "Goal"}, "type": {"name": "Open Play"}, "body_part": {"name": "Left Foot"}})]
    c.post("/api/connectors/statsbomb/match", json={"match": match, "events": events, "lineups": lineups, "competition": "NK Cup", "season": "2022"})
    mid = next(x["id"] for x in c.get("/api/match-center/matches").json() if x["home"] == "NK Home")
    mc = c.get(f"/api/matches/{mid}/center").json()
    assert mc["shots"][0]["player"] == "Lionel Nk" and mc["lineups"]["home"][0]["name"] == "Lionel Nk"


def test_player_photo_only_from_commons_with_credit():
    pid = c.get("/api/players").json()[0]["id"]
    assert c.put(f"/api/players/{pid}/photo", json={"photo_url": "https://example.com/x.jpg", "photo_credit": "a"}).status_code == 422
    assert c.put(f"/api/players/{pid}/photo", json={"photo_url": "https://upload.wikimedia.org/x.jpg"}).status_code == 422
    r = c.put(f"/api/players/{pid}/photo", json={"photo_url": "https://upload.wikimedia.org/x.jpg", "photo_credit": "Auteur · CC BY-SA 4.0",
                                                 "photo_page": "https://commons.wikimedia.org/wiki/File:X.jpg"}).json()
    assert r["photo_checked"] and r["photo_credit"].startswith("Auteur")
    assert c.put(f"/api/players/{pid}/photo", json={}).json()["photo_url"] is None


def test_season_rating_is_on_the_match_center_scale():
    mid = next(x["id"] for x in c.get("/api/match-center/matches").json() if x["home"] == "MC Home")
    mc = c.get(f"/api/matches/{mid}/center").json()
    nine = next(p for p in mc["lineups"]["home"] if p["name"] == "MC Nine")
    rt = c.get(f"/api/players/{nine['player_id']}/ratings?min_minutes=0").json()
    mr = rt["match_rating"]
    assert mr["rated_matches"] == 1 and mr["rating"] == nine["rating"] and 3 <= mr["rating"] <= 10


def test_goalkeeper_rating_and_competition_stage():
    match = {**MATCH, "match_id": 777013, "home_team": {"home_team_name": "GK Home", "managers": []},
             "away_team": {"away_team_name": "GK Away", "managers": []}, "home_score": 0, "away_score": 1,
             "competition_stage": {"id": 26, "name": "Final"}}
    pos = lambda p: [{"position": p, "from": "00:00", "to": None, "start_reason": "Starting XI"}]  # noqa: E731
    lineups = [{**LINEUPS[0], "team_name": "GK Home", "lineup": [{"player_name": "GK Keeper", "jersey_number": 1, "cards": [], "positions": pos("Goalkeeper")}]},
               {**LINEUPS[1], "team_name": "GK Away", "lineup": [{"player_name": "GK Nine", "jersey_number": 9, "cards": [], "positions": pos("Center Forward")}]}]
    shot = lambda i, m, o, xg: _ev(i, "Shot", "GK Away", "GK Nine", [108, 40], minute=m, shot={  # noqa: E731
        "statsbomb_xg": xg, "outcome": {"name": o}, "type": {"name": "Open Play"}, "body_part": {"name": "Right Foot"}})
    keeper = lambda i, m, t: _ev(i, "Goal Keeper", "GK Home", "GK Keeper", [3, 40], minute=m, goalkeeper={"type": {"name": t}})  # noqa: E731
    events = [shot("s1", 10, "Saved", 0.6), keeper("k1", 10, "Shot Saved"), shot("s2", 30, "Saved", 0.5), keeper("k2", 30, "Shot Saved"),
              shot("s3", 60, "Goal", 0.1), keeper("k3", 60, "Goal Conceded"), _ev("e90", "Pass", "GK Away", "GK Nine", [50, 40], minute=90,
              **{"pass": {"end_location": [60, 40]}})]
    c.post("/api/connectors/statsbomb/match", json={"match": match, "events": events, "lineups": lineups, "competition": "GK Cup", "season": "2022"})
    item = next(x for x in c.get("/api/match-center/matches").json() if x["home"] == "GK Home")
    assert item["stage"] == "Finale"
    mc = c.get(f"/api/matches/{item['id']}/center").json()
    gk = mc["lineups"]["home"][0]
    # 6 + 0.3*2 + 0.8*((0.6+0.5+0.1) - 1) = 6.76 -> 6.8
    assert gk["rating"] == 6.8 and "gardien" in mc["gk_formula"].lower()
    mr = c.get(f"/api/players/{gk['player_id']}/ratings?min_minutes=0").json()["match_rating"]
    assert mr["rating"] == 6.8 and mr["matches"][0]["stage"] == "Finale"


def test_club_match_list_and_scouting_justification():
    clubs = c.get("/api/clubs").json()
    cid = next(x["id"] for x in clubs if x["name"] == "GK Home")
    rows = c.get(f"/api/clubs/{cid}/analysis").json()["trends"]["matches"]
    assert rows and rows[0]["stage"] == "Finale" and rows[0]["has_events"] is True and "match_id" in rows[0]
    res = c.post("/api/scouting", json={"position_group": None, "min_minutes": 0, "weights": {"xg_p90": 2, "shots_p90": 1}}).json()
    top = res["results"][0]
    assert top["reliability"] in ("bonne", "moyenne", "faible") and top["reliability_note"]
    assert abs(sum(b["contribution"] for b in top["breakdown"]) - top["score"]) < 0.3


def test_wikidata_identity_fills_only_empty_fields():
    pid = c.get("/api/players").json()[0]["id"]
    r = c.put(f"/api/players/{pid}/photo", json={"wikidata_id": "Q615", "birth_date": "1987-06-24", "height_cm": 169, "foot": "gauche"}).json()
    assert r["birth_date"] == "1987-06-24" and r["height_cm"] == 169 and r["foot"] == "gauche" and r["photo_checked"].startswith("3:")
    # a second source never overwrites, and absurd values are refused
    r = c.put(f"/api/players/{pid}/photo", json={"wikidata_id": "Q1", "birth_date": "2001-01-01", "height_cm": 250}).json()
    assert r["birth_date"] == "1987-06-24" and r["height_cm"] == 169
    p = next(x for x in c.get("/api/players?limit=5000").json() if x["id"] == pid)
    assert p["age"] is not None and p["age"] >= 38
