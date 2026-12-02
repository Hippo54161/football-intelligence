"""End-to-end integration: synthetic dataset imported through the API, then every engine."""
import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture(scope="module")
def ctx(tmp_path_factory):
    from scripts.seed_demo import seed
    client = TestClient(app)
    info = seed(client, tmp_path_factory.mktemp("demo"))
    clubs = {c["name"]: c["id"] for c in client.get("/api/clubs").json()}
    players = {p["name"]: p["id"] for p in client.get("/api/players").json()}
    return client, info, clubs, players


def test_files_history_and_tree(ctx):
    c, *_ = ctx
    files = c.get("/api/files").json()
    demo = [f for f in files["files"] if f["source"] == "démo synthétique"]
    assert demo and all(f["status"] in ("processed", "partial") for f in demo)
    cats = {f["filename"]: f["category"] for f in files["files"]}
    assert cats["gps_statsports_summary.csv"] == "gps" and cats["gps_polar.csv"] == "gps"
    assert cats["events_match1.csv"] == "events"
    assert "FC Aurore" in files["tree"]


def test_club_analysis_sections(ctx):
    c, _, clubs, _ = ctx
    r = c.get(f"/api/clubs/{clubs['FC Aurore']}/analysis").json()
    for key in ("identity", "summary", "offense", "defense", "tactical", "squad", "physical", "comparison",
                "strengths", "weaknesses", "trends", "recommendations", "confidence"):
        assert key in r
    assert r["identity"]["record"]["played"] == 18
    assert r["physical"]["available"] is True
    assert r["tactical"]["pass_network"]["available"] is True
    assert "Données synthétiques de démonstration : aucune valeur réelle" in r["confidence"]["caps"]
    assert r["confidence"]["score"] < 50


def test_player_analysis_with_gps(ctx):
    c, info, _, players = ctx
    pid = players[info["gps_players"][0]]
    r = c.get(f"/api/players/{pid}/analysis").json()
    assert r["identity"]["minutes"] > 0
    assert r["physical"]["available"] and r["physical"]["load"]["available"]
    assert r["tactical"]["available"]  # localized events exist for this player
    assert r["evolution"]["available"] and len(r["evolution"]["matches"]) > 5


def test_fusion_synchronised(ctx):
    c, info, _, players = ctx
    pid = players[info["gps_players"][0]]
    m = next(x for x in c.get("/api/matches").json() if x["date"] == info["focus_match"]["Date"] and "FC Aurore" in (x["home"], x["away"]))
    r = c.get(f"/api/fusion/player?player_id={pid}&match_id={m['id']}").json()
    assert r["sources"]["gps"] and r["sources"]["statistics"] and r["sources"]["events"] > 0
    assert r["synchronization"]["status"] == "synchronized"
    assert r["synchronization"]["mapped"] == r["synchronization"]["total_events"]
    assert r["combined"]["distance_per_90"] is not None


def test_prediction_and_scouting(ctx):
    c, _, clubs, _ = ctx
    p = c.get(f"/api/predict?home={clubs['FC Aurore']}&away={clubs['FC Zéphyr']}").json()
    assert abs(sum(p["probabilities"].values()) - 100) < 0.5
    s = c.post("/api/scouting", json={"position_group": "FW", "min_minutes": 600, "weights": {"npxg_p90": 2, "xa_p90": 1},
                                      "budget_eur": 5_000_000}).json()
    assert s["results"] and s["results"][0]["score"] >= s["results"][-1]["score"]
    assert "non appliqué" in s["notes"][0]


@pytest.mark.parametrize("fmt,magic", [("pdf", b"%PDF"), ("xlsx", b"PK"), ("csv", b""), ("json", b"{")])
def test_exports(ctx, fmt, magic):
    c, info, clubs, players = ctx
    for kind, tid in (("club", clubs["FC Aurore"]), ("player", players[info["gps_players"][0]])):
        r = c.get(f"/api/reports/{kind}/{tid}?format={fmt}")
        assert r.status_code == 200 and len(r.content) > 200
        assert r.content.lstrip(b"\xef\xbb\xbf").startswith(magic)


def test_video_link_never_marked_analysed(ctx):
    c, *_ = ctx
    v = c.post("/api/videos/link", json={"url": "https://www.youtube.com/watch?v=xyz"}).json()
    assert v["status"] == "link_not_analyzed"
    a = c.post(f"/api/videos/{v['id']}/analyze").json()
    assert a["status"] == "refused"
    assert c.post("/api/videos/link", json={"url": "notaurl"}).status_code == 422


def test_threshold_recompute_and_delete(ctx):
    c, *_ = ctx
    sessions = [s for s in c.get("/api/gps/sessions").json() if s["data_kind"] == "timeseries"]
    sid = sessions[0]["id"]
    before = c.get(f"/api/gps/sessions/{sid}").json()["metrics"]["sprints"]
    after = c.put(f"/api/gps/sessions/{sid}", json={"thresholds": {"sprint_kmh": 20}}).json()["metrics"]["sprints"]
    assert after > before
    files = c.get("/api/files").json()["files"]
    fid = next(f["id"] for f in files if f["filename"] == "gps_run.gpx")
    r = c.delete(f"/api/files/{fid}").json()
    assert r["rows_removed"]["gps_sessions"] == 1
    assert all(f["id"] != fid for f in c.get("/api/files").json()["files"])


def test_analyst_endpoints(ctx):
    c, info, clubs, players = ctx
    pid = players[info["gps_players"][0]]
    m = c.get(f"/api/players/{pid}/maps?last_n=3").json()
    assert m["available"] and m["matches"] <= 3 and m["last_n"]["requested"] == 3
    assert {"pressing", "recoveries"} <= set(m["heatmaps"]["layers"])
    full = c.get(f"/api/players/{pid}/maps").json()
    assert full["matches"] >= m["matches"] and full["events"] >= m["events"]
    s = c.get(f"/api/clubs/{clubs['FC Aurore']}/shape").json()
    assert s["available"] and 0 < len(s["nodes"]) <= 11 and s["provenance"] == "aggregated"
    assert all(0 <= n["x"] <= 100 and 0 <= n["y"] <= 100 and n["n"] >= 5 for n in s["nodes"])
    src = {x["id"]: x for x in c.get("/api/sources").json()}
    assert src["statsbomb_open"]["integrated"] and not src["api_football"]["integrated"]
    assert "Freemium" in src["api_football"]["access"] and src["user_files"]["usage"]["files"] > 0
