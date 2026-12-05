"""Manual video coding of a YouTube link: setup, roster, actions, publication (synthetic data)."""
from fastapi.testclient import TestClient

from app.coding_routes import clock, youtube_id
from app.main import app

c = TestClient(app)


def test_youtube_id_and_clock():
    assert youtube_id("https://www.youtube.com/watch?v=X0we8220k74&pp=ygUT") == "X0we8220k74"
    assert youtube_id("https://youtu.be/X0we8220k74") == "X0we8220k74"
    assert youtube_id("https://example.com/v.mp4") is None
    s = {"kickoff1_s": 300.0, "kickoff2_s": 3600.0}
    assert clock(300 + 12 * 60 + 5, s) == (1, 12, 5)
    assert clock(3600 + 60, s) == (2, 46, 0)


def _video() -> int:
    return c.post("/api/videos/link", json={"url": "https://www.youtube.com/watch?v=X0we8220k74"}).json()["id"]


def test_coding_flow_publishes_only_what_was_coded():
    vid = _video()
    assert c.get(f"/api/videos/{vid}/coding").json()["video"]["youtube_id"] == "X0we8220k74"
    assert c.post(f"/api/videos/{vid}/coding/actions", json={"t": 1, "team": "home", "player": "X", "type": "pass", "x": 1, "y": 1}).status_code == 400
    c.put(f"/api/videos/{vid}/coding/setup", json={"home": "Codage Bleus", "away": "Codage Rouges", "date": "2024-08-10",
                                                   "competition": "Test codage", "kickoff1_s": 100, "kickoff2_s": 3000})
    c.put(f"/api/videos/{vid}/coding/roster", json={"home": [{"name": "Coder Neuf", "number": 9, "position": "ST", "out_min": 70},
                                                              {"name": "Coder Sub", "starter": False, "in_min": 70}],
                                                     "away": [{"name": "Coder Quatre", "number": 4, "position": "CB"}]})
    bad = c.post(f"/api/videos/{vid}/coding/actions", json={"t": 200, "team": "home", "player": "Coder Neuf", "type": "pass", "x": 50, "y": 50})
    assert bad.status_code == 400  # a pass needs an end point
    acts = [
        {"t": 400, "team": "home", "player": "Coder Neuf", "type": "pass", "outcome": "complete", "x": 50, "y": 40, "end_x": 70, "end_y": 45},
        {"t": 460, "team": "home", "player": "Coder Neuf", "type": "pass", "outcome": "incomplete", "x": 60, "y": 30, "end_x": 85, "end_y": 50},
        {"t": 900, "team": "home", "player": "Coder Neuf", "type": "shot", "outcome": "goal", "x": 90, "y": 50, "body_part": "head"},
        {"t": 3100, "team": "home", "player": "Coder Neuf", "type": "pressure", "x": 80, "y": 20},
        {"t": 3200, "team": "away", "player": "Coder Quatre", "type": "tackle", "outcome": "won", "x": 20, "y": 60},
    ]
    ids = [c.post(f"/api/videos/{vid}/coding/actions", json=a).json()["id"] for a in acts]
    pub = c.post(f"/api/videos/{vid}/coding/publish").json()
    assert pub["rows"]["events"] == 5 and "team" not in pub["rows"]           # targeted coding: no team totals
    assert "Sh" in pub["stats"] and "Int" not in pub["stats"]
    pid = next(p["id"] for p in c.get("/api/players").json() if p["name"] == "Coder Neuf")
    m = c.get(f"/api/players/{pid}/maps").json()
    assert m["available"] and m["events"] == 4 and m["minutes"] == 70
    shot = m["shots"]["shots"][0]
    from app.analytics.xg_model import xg as open_xg
    assert shot["outcome"] == "goal" and shot["xg"] == open_xg(90, 50, header=True)   # open model xG, not a provider value
    assert m["heatmaps"]["layers"]["pressing"]["n"] == 1
    assert c.get(f"/api/players/{pid}/matches").json()[0]["minutes"] == 70
    # deleting an action and publishing again replaces the previous publication (no duplicates)
    c.delete(f"/api/videos/{vid}/coding/actions/{ids[1]}")
    c.post(f"/api/videos/{vid}/coding/publish")
    assert c.get(f"/api/players/{pid}/maps").json()["events"] == 3
    assert len(c.get(f"/api/players/{pid}/matches").json()) == 1


def test_minutes_do_not_depend_on_the_last_coded_action():
    vid = _video()
    c.put(f"/api/videos/{vid}/coding/setup", json={"home": "Min A", "away": "Min B", "date": "2024-08-11", "kickoff1_s": 0})
    c.put(f"/api/videos/{vid}/coding/roster", json={"home": [{"name": "Min Titulaire", "position": "CM"}], "away": []})
    c.post(f"/api/videos/{vid}/coding/actions", json={"t": 30, "team": "home", "player": "Min Titulaire", "type": "recovery", "x": 40, "y": 40})
    c.post(f"/api/videos/{vid}/coding/publish")
    pid = next(p["id"] for p in c.get("/api/players").json() if p["name"] == "Min Titulaire")
    assert c.get(f"/api/players/{pid}/matches").json()[0]["minutes"] == 90


def test_publish_requires_kickoff():
    vid = _video()
    c.put(f"/api/videos/{vid}/coding/setup", json={"home": "K A", "away": "K B", "date": "2024-08-10"})
    c.put(f"/api/videos/{vid}/coding/roster", json={"home": [{"name": "K Un"}], "away": []})
    c.post(f"/api/videos/{vid}/coding/actions", json={"t": 10, "team": "home", "player": "K Un", "type": "recovery", "x": 40, "y": 40})
    r = c.post(f"/api/videos/{vid}/coding/publish")
    assert r.status_code == 400 and "coup d'envoi" in r.json()["detail"]


def test_pass_receiver_is_inferred_only_from_the_next_teammate_action():
    from app.coding_routes import inferred_recipient
    acts = [
        {"t": 10, "team": "home", "player": "A", "type": "pass", "outcome": "complete"},
        {"t": 12, "team": "home", "player": "B", "type": "carry"},
        {"t": 20, "team": "home", "player": "B", "type": "pass", "outcome": "complete"},
        {"t": 21, "team": "away", "player": "Z", "type": "interception"},
        {"t": 30, "team": "home", "player": "C", "type": "pass", "outcome": "incomplete"},
        {"t": 31, "team": "home", "player": "D", "type": "recovery"},
        {"t": 40, "team": "home", "player": "D", "type": "pass", "outcome": "complete"},
        {"t": 70, "team": "home", "player": "E", "type": "shot"},
    ]
    assert [inferred_recipient(acts, a) for a in acts if a["type"] == "pass"] == ["B", None, None, None]


def test_vision_summary_only_for_stored_files():
    vid = _video()   # a YouTube link: no file, no frames to analyse
    body = {"model": "yolox_tiny", "backend": "wasm", "from_s": 0, "to_s": 10, "fps": 2, "frames": 21, "ms_per_frame": 120,
            "calibrated": False, "tracks": [{"id": 1, "team": 0, "seconds": 9.5, "distance_m": None}]}
    assert c.put(f"/api/videos/{vid}/vision", json=body).status_code == 400
    assert c.get(f"/api/videos/{vid}/vision").json() == {"available": False}


def test_deleting_a_video_file_removes_its_video_record():
    r = c.post("/api/import", files=[("files", ("clip_suppr.mp4", b"\x00\x00\x00\x18ftypmp42", "video/mp4"))]).json()["results"][0]
    vid = r["video_id"]
    assert any(v["id"] == vid for v in c.get("/api/videos").json())
    out = c.delete(f"/api/files/{r['file_id']}").json()
    assert out["rows_removed"].get("video_assets") == 1
    assert not any(v["id"] == vid for v in c.get("/api/videos").json())


def test_local_video_reference_accepts_vision_results():
    a = c.post("/api/videos/local", json={"title": "match_local.mp4", "size_bytes": 123, "duration_s": 60}).json()
    assert c.post("/api/videos/local", json={"title": "match_local.mp4", "size_bytes": 123}).json() == {"id": a["id"], "existing": True}
    body = {"model": "yolox_tiny", "backend": "webgpu", "from_s": 0, "to_s": 60, "fps": 2, "frames": 121, "ms_per_frame": 40,
            "calibrated": False, "tracks": [{"id": 1, "team": 0, "seconds": 30}]}
    assert c.put(f"/api/videos/{a['id']}/vision", json=body).json()["saved"]
    assert c.get(f"/api/videos/{a['id']}/vision").json()["frames"] == 121


def test_open_xg_model_is_sane_and_applied_to_coded_shots():
    from app.analytics.xg_model import xg
    assert xg(95, 50) > 0.3                              # about 5 m, central
    assert xg(72, 50) < 0.06                             # about 30 m
    assert xg(95, 50, header=True) < xg(95, 50)          # headers convert less
    assert xg(99, 5) < xg(95, 50)                        # tight angle
    assert 0.6 < xg(89.5, 50, situation="penalty") < 0.9
    info = c.get("/api/xg/model").json()
    assert info["n_shots"] > 1000 and info["metrics"]["auc"] > 0.7
    vid = _video()
    c.put(f"/api/videos/{vid}/coding/setup", json={"home": "XG A", "away": "XG B", "date": "2024-08-12", "kickoff1_s": 0})
    c.put(f"/api/videos/{vid}/coding/roster", json={"home": [{"name": "XG Buteur", "position": "ST"}], "away": []})
    c.post(f"/api/videos/{vid}/coding/actions", json={"t": 60, "team": "home", "player": "XG Buteur", "type": "shot", "outcome": "goal", "x": 95, "y": 50})
    pub = c.post(f"/api/videos/{vid}/coding/publish").json()
    assert "xG" in pub["stats"]
    pid = next(p["id"] for p in c.get("/api/players").json() if p["name"] == "XG Buteur")
    shot = c.get(f"/api/players/{pid}/maps").json()["shots"]["shots"][0]
    assert abs(shot["xg"] - xg(95, 50)) < 1e-3


def test_detection_results_become_match_data_for_both_clubs():
    vid = c.post("/api/videos/local", json={"title": "detect_pub.mp4", "size_bytes": 999}).json()["id"]
    st = {"tracks": 40, "player_seconds": 1200, "mean_track_s": 6.2, "median_track_s": 4.0, "longest_track_s": 71, "visible_per_frame": 4.5}
    body = {"model": "yolox_tiny", "backend": "webgpu", "from_s": 0, "to_s": 600, "fps": 2, "frames": 1201, "ms_per_frame": 27,
            "calibrated": False, "tracks": [], "tracks_total": 80, "ball_detections": 200,
            "teams": {"A": {"color": "rgb(120,30,40)", "stats": st}, "B": {"color": "rgb(230,230,230)", "stats": {**st, "tracks": 30}},
                      "possession": {"A": 60, "B": 40, "pctA": 60, "pctB": 40, "contested": 5, "free": 10, "frames_with_ball": 115}},
            "timeline": [{"label": "0–10 min", "a": 4.5, "b": 3.0, "ball": 17, "possA": 60, "possB": 40}]}
    c.put(f"/api/videos/{vid}/vision", json=body)
    r = c.post(f"/api/videos/{vid}/vision/publish", json={"home": "Vision Maroon HS", "away": "Vision White HS", "a_is": "home",
                                                           "date": "2022-10-15", "competition": "Test vision"}).json()
    assert r["published"] and r["match_id"]
    home, away = r["club_ids"]["home"], r["club_ids"]["away"]
    a = c.get(f"/api/clubs/{away}/video-analyses").json()[0]
    assert a["opponent"] == "Vision Maroon HS" and a["possession_us"] == 40 and a["us"]["tracks"] == 30
    assert a["timeline"][0]["possession_us"] == 40 and a["timeline"][0]["visible_us"] == 3.0
    h = c.get(f"/api/clubs/{home}/video-analyses").json()[0]
    assert h["possession_us"] == 60 and h["us"]["color"] == "rgb(120,30,40)"
    # without a score the seasonal club analysis has no result to work with; with the score it builds
    assert c.get(f"/api/clubs/{home}/analysis").status_code == 422
    c.post(f"/api/videos/{vid}/vision/publish", json={"home": "Vision Maroon HS", "away": "Vision White HS", "a_is": "home",
                                                       "date": "2022-10-15", "home_score": 2, "away_score": 1})
    ca = c.get(f"/api/clubs/{home}/analysis").json()
    assert ca["identity"]["record"]["played"] == 1
    # publishing again replaces the previous import
    c.post(f"/api/videos/{vid}/vision/publish", json={"home": "Vision Maroon HS", "away": "Vision White HS", "a_is": "home", "date": "2022-10-15"})
    files = [f for f in c.get("/api/files").json()["files"] if f["filename"].startswith("Détection vidéo — detect_pub.mp4")]
    assert len(files) == 1


def test_moments_are_a_coding_todo_list_not_events():
    from fastapi.testclient import TestClient
    from app.main import app
    cl = TestClient(app)
    vid = cl.post("/api/videos/link", json={"url": "https://app.veo.co/matches/test-match"}).json()["id"]
    r = cl.put(f"/api/videos/{vid}/coding/moments", json={"source": "Veo (repérage automatique)", "moments": [
        {"t": 473, "team": "home", "kind": "shot", "label": "Tir au but"}, {"t": 4710, "team": "away", "kind": "goal", "label": "But"}]})
    assert r.status_code == 200 and r.json()["moments"][0]["source"].startswith("Veo")
    c = cl.get(f"/api/videos/{vid}/coding").json()
    assert len(c["moments"]) == 2 and c["actions"] == [] and c["video"]["has_file"] is False
    assert cl.put(f"/api/videos/{vid}/coding/moments", json={"source": "x", "moments": [{"t": 1, "team": "left", "label": "a"}]}).status_code == 422
