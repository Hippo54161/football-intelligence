"""StatsBomb Open Data conversion and AI result storage."""
from fastapi.testclient import TestClient

from app.connectors.statsbomb import convert_match
from app.main import app

MATCH = {"match_id": 1, "match_date": "2022-12-01", "home_score": 1, "away_score": 0,
         "home_team": {"home_team_name": "Alpha", "managers": [{"name": "Coach A"}]},
         "away_team": {"away_team_name": "Beta", "managers": [{"name": "Coach B"}]}}


def _ev(i, t, team, player, loc, minute=10, period=1, **kw):
    return {"id": i, "type": {"name": t}, "team": {"name": team}, "player": {"name": player}, "period": period,
            "minute": minute, "second": 0, "location": loc, "possession_team": {"name": team}, "duration": 1.0, **kw}


EVENTS = [
    {"id": "s1", "type": {"name": "Starting XI"}, "team": {"name": "Alpha"}, "tactics": {"formation": 433}, "minute": 0, "second": 0},
    _ev("p1", "Pass", "Alpha", "A9", [60, 40], **{"pass": {"end_location": [100, 40], "shot_assist": True,
                                                           "assisted_shot_id": "e2", "recipient": {"name": "A9"}}}),
    _ev("e2", "Shot", "Alpha", "A9", [108, 40], shot={"statsbomb_xg": 0.4, "outcome": {"name": "Goal"},
                                                     "type": {"name": "Open Play"}, "body_part": {"name": "Head"}}),
    _ev("d1", "Duel", "Beta", "B4", [20, 40], duel={"type": {"name": "Tackle"}, "outcome": {"name": "Won"}}),
    _ev("p2", "Pass", "Beta", "B4", [30, 40], minute=90, **{"pass": {"end_location": [40, 40], "outcome": {"name": "Incomplete"}}}),
]
LINEUPS = [
    {"team_name": "Alpha", "lineup": [{"player_name": "A9", "jersey_number": 9, "country": {"name": "X"}, "cards": [],
                                       "positions": [{"position": "Center Forward", "from": "00:00", "to": None, "start_reason": "Starting XI"}]}]},
    {"team_name": "Beta", "lineup": [
        {"player_name": "B4", "jersey_number": 4, "country": {"name": "Y"}, "cards": [],
         "positions": [{"position": "Right Center Back", "from": "00:00", "to": "45:00", "start_reason": "Starting XI"}]},
        {"player_name": "B12", "jersey_number": 12, "positions": []}]},
]


def test_convert_match_counts_and_coordinates():
    shootout = _ev("so1", "Shot", "Alpha", "A9", [108, 40], minute=121, period=5,
                   shot={"statsbomb_xg": 0.78, "outcome": {"name": "Goal"}, "type": {"name": "Penalty"}})
    out = convert_match(MATCH, EVENTS + [shootout], LINEUPS, "Test Cup", "2022")
    t = out["team"].set_index("Team")
    assert t.loc["Alpha", "Goals For"] == 1 and t.loc["Alpha", "xG"] == 0.4 and t.loc["Alpha", "Formation"] == "4-3-3"
    assert t.loc["Beta", "Shots Against"] == 1 and t.loc["Alpha", "Coach"] == "Coach A"
    p = out["players"].set_index("Player")
    assert "B12" not in p.index                      # unused substitute skipped
    assert p.loc["A9", "Pos"] == "ST" and p.loc["A9", "Gls"] == 1 and p.loc["A9", "KP"] == 1
    assert p.loc["A9", "xAG"] == 0.4 and p.loc["A9", "Min"] == 90
    assert p.loc["B4", "Pos"] == "CB" and p.loc["B4", "Min"] == 45 and p.loc["B4", "Tackles Won"] == 1
    shot = out["events"][out["events"]["Type"] == "shot"].iloc[0]
    assert shot["X"] == 90 and shot["Y"] == 50 and shot["Outcome"] == "goal" and shot["Body Part"] == "head"


def test_statsbomb_route_and_ai_results():
    c = TestClient(app)
    body = {"match": MATCH, "events": EVENTS, "lineups": LINEUPS, "competition": "Test Cup", "season": "2022"}
    r = c.post("/api/connectors/statsbomb/match", json=body).json()
    assert r["status"] == "imported" and r["rows"]["players"] == 2
    assert c.post("/api/connectors/statsbomb/match", json=body).json()["status"] == "already_imported"
    pid = next(p["id"] for p in c.get("/api/players").json() if p["name"] == "A9")
    vid = c.post("/api/videos/link", json={"url": "https://example.com/m.mp4"}).json()["id"]
    res = c.post("/api/ai/video-analysis", json={
        "video_id": vid, "player_id": pid, "model": "claude-opus-5-5",
        "actions": [{"t": 12, "action": "appel", "description": "appel en profondeur", "confidence": 0.7, "is_target": True}],
        "competences": [{"competence": "Appels", "score": 72, "observations": 3, "evidence": [{"t": 12, "note": "appel"}]}],
    }).json()
    assert res == {"actions": 1, "competences": 1}
    clips = c.get(f"/api/players/{pid}/clips?validated=pending").json()
    assert any(x["origin"] == "ai_vision" for x in clips)
    rt = c.get(f"/api/players/{pid}/ratings?min_minutes=0").json()
    appels = next(x for x in rt["competences"] if x["competence"] == "Appels")
    assert appels["score"] is None and appels["ai_estimate"]["score"] == 72   # kept apart from the statistical score
    assert c.get("/api/ratings/roles").json()["ST"]["video_competences"] == ["Appels", "Jeu dos au but"]
