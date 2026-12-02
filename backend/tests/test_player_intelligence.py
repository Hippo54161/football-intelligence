"""Player Intelligence: unit tests of the calculations + integration tests of the main flows."""
from datetime import date, timedelta
from types import SimpleNamespace as NS

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.analytics import events_engine as ee
from app.analytics.ratings import ROLE_COMPETENCES, compare_periods, rate_player, regularity, role_of
from app.db import Base
from app.main import app, role_allows
from app.models import Club, Event, Match, Player, PlayerStat, VideoAsset, VideoTag
from app.video import build_clips_from_events


@pytest.fixture()
def db():
    eng = create_engine("sqlite://")
    Base.metadata.create_all(eng)
    s = sessionmaker(bind=eng)()
    yield s
    s.close()


# ------------------------------------------------------------------ geometry rules
def test_progressive_rule_thresholds():
    assert ee.is_progressive(10, 50, 40, 50)          # own half: 31.5 m closer
    assert not ee.is_progressive(10, 50, 35, 50)      # 26 m
    assert ee.is_progressive(40, 50, 56, 50)          # crossing halfway: 16.8 m
    assert not ee.is_progressive(45, 50, 55, 50)      # 10.5 m
    assert ee.is_progressive(60, 50, 70, 50)          # opponent half: 10.5 m
    assert not ee.is_progressive(60, 50, 68, 50)


def test_direction_and_box():
    assert ee.direction(50, 50, 70, 52) == "forward"
    assert ee.direction(50, 50, 30, 50) == "backward"
    assert ee.direction(50, 20, 52, 80) == "lateral"
    assert ee.in_box(90, 50) and not ee.in_box(80, 50) and not ee.in_box(95, 10)


def _ev(i, t, x, y, ex=None, ey=None, outcome=None, **kw):
    return NS(id=i, match_id=1, minute=kw.get("minute", 10), second=0, period=1, event_type=t, x=x, y=y, end_x=ex, end_y=ey,
              outcome=outcome, extra=kw.get("extra"), recipient_id=None, xg=kw.get("xg"), body_part=None, situation=None,
              player_id=1, club_id=1)


def test_pass_map_classification_and_accuracy():
    evs = [_ev(1, "pass", 30, 50, 60, 50, "complete"), _ev(2, "pass", 30, 50, 25, 50, "incomplete"),
           _ev(3, "pass", 60, 50, 90, 50, "complete", extra={"key_pass": True}), _ev(4, "shot", 90, 50, outcome="goal")]
    s = ee.pass_map(evs, {})["summary"]
    assert s["all"] == {"attempted": 3, "completed": 2, "accuracy": 66.7}
    assert s["backward"]["attempted"] == 1 and s["progressive"]["attempted"] == 2
    assert s["into_box"]["attempted"] == 1 and s["key_passes"] == 1


def test_shot_map_never_invents_xg():
    sm = ee.shot_map([_ev(1, "shot", 90, 50, outcome="goal"), _ev(2, "shot", 85, 40, outcome="saved")])
    assert sm["summary"]["xg"] is None and sm["data_class"] == "measured"
    sm2 = ee.shot_map([_ev(1, "shot", 90, 50, outcome="goal", xg=0.4), _ev(2, "shot", 85, 40, outcome="off_target", xg=0.1)])
    assert sm2["summary"]["goals_minus_xg"] == pytest.approx(0.5)


# ------------------------------------------------------------------ xT
def _seed_events(db, n_moves=2000, n_shots=120, seed=0):
    rng = np.random.default_rng(seed)
    c = Club(name="X")
    db.add(c)
    db.flush()
    rows = []
    for _ in range(n_moves):
        x = rng.uniform(0, 95)
        rows.append(Event(club_id=c.id, minute=1, event_type="pass", x=x, y=rng.uniform(0, 100),
                          end_x=min(99, x + rng.uniform(-5, 20)), end_y=rng.uniform(0, 100),
                          outcome="complete" if rng.random() < .8 else "incomplete"))
    for _ in range(n_shots):
        x = rng.uniform(80, 99)
        rows.append(Event(club_id=c.id, minute=1, event_type="shot", x=x, y=rng.uniform(35, 65),
                          outcome="goal" if rng.random() < (x - 78) / 40 else "saved"))
    db.add_all(rows)
    db.commit()


def test_xt_value_increases_towards_goal(db):
    _seed_events(db)
    m = ee.train_xt(db)
    assert m["available"]
    assert ee.xt_value(m, 95, 50) > ee.xt_value(m, 50, 50) > ee.xt_value(m, 5, 50)
    assert 0 <= ee.xt_value(m, 95, 50) <= 1


def test_xt_refuses_small_samples(db):
    _seed_events(db, n_moves=100, n_shots=10, seed=1)
    m = ee.train_xt(db)
    assert m["available"] is False and "insuffisantes" in m["reason"]


# ------------------------------------------------------------------ ratings
def test_role_mapping():
    assert role_of("RB") == "FB" and role_of("CDM") == "DM" and role_of("LW") == "W" and role_of("Attaquant") == "ST"


def test_rating_marks_unmeasurable_competences_as_none():
    prof = pd.DataFrame({
        "name": [f"P{i}" for i in range(12)], "minutes": [900.0] * 12, "group": ["GK"] * 12, "role": ["GK"] * 12,
        "pass_accuracy": np.linspace(.5, .9, 12), "progressive_passes_p90": np.linspace(.1, 2, 12),
        "passes_completed_p90": np.linspace(10, 30, 12),
    }, index=range(1, 13))
    r = rate_player(prof, 12, 450)
    by = {c["competence"]: c for c in r["competences"]}
    assert by["Réflexes"]["score"] is None and by["Positionnement"]["score"] is None
    assert by["Relance"]["score"] > 90
    assert r["coverage"] == round(2 / len(ROLE_COMPETENCES["GK"]) * 100)
    assert r["overall"] == pytest.approx(np.mean([by["Relance"]["score"], by["Jeu au pied"]["score"]]), abs=0.05)
    assert r["warning"]


def _player_with_matches(db, values, key="xg"):
    c = Club(name="C")
    db.add(c)
    db.flush()
    p = Player(name="Joueur Test", club_id=c.id, position="ST")
    db.add(p)
    db.flush()
    for i, v in enumerate(values):
        db.add(PlayerStat(player_id=p.id, club_id=c.id, season="2025-2026", granularity="match",
                          date=date(2025, 8, 16) + timedelta(days=7 * i),
                          stats={"minutes": 90, key: v, "shots": v * 5, "touches_in_box": v * 10}))
    db.commit()
    return p


def test_regularity_perfectly_constant_player(db):
    p = _player_with_matches(db, [0.5] * 8)
    assert regularity(db, p.id, "2025-2026", "ST")["index"] == 100


def test_period_comparison_significance(db):
    p = _player_with_matches(db, [0.1, 0.12, 0.09, 0.11, 0.1, 0.9, 0.95, 0.88, 0.92, 0.9])
    res = compare_periods(db, p.id, ("2025-08-01", "2025-09-20"), ("2025-09-21", "2025-12-31"))
    xg = next(m for m in res["metrics"] if m["key"] == "xg")
    assert xg["verdict"] == "variation significative" and xg["b_p90"] > xg["a_p90"]
    small = compare_periods(db, p.id, ("2025-08-01", "2025-08-20"), ("2025-09-21", "2025-12-31"))
    assert next(m for m in small["metrics"] if m["key"] == "xg")["verdict"].startswith("non testable")


# ------------------------------------------------------------------ video clips
def test_clips_from_events_respect_offsets_and_need_review(db):
    c, o = Club(name="A"), Club(name="B")
    db.add_all([c, o])
    db.flush()
    m = Match(date=date(2025, 8, 16), home_club_id=c.id, away_club_id=o.id)
    p = Player(name="Z", club_id=c.id)
    db.add_all([m, p])
    db.flush()
    db.add_all([Event(match_id=m.id, club_id=c.id, player_id=p.id, period=2, minute=50, second=30, event_type="shot", outcome="goal", x=90, y=50),
                Event(match_id=m.id, club_id=c.id, player_id=p.id, period=1, minute=10, second=0, event_type="pass", outcome="complete", x=50, y=50)])
    v = VideoAsset(title="match.mp4", meta={})
    db.add(v)
    db.commit()
    assert build_clips_from_events(db, v)["status"] == "missing_match"
    v.match_id = m.id
    assert build_clips_from_events(db, v)["status"] == "missing_offsets"
    v.meta = {"kickoff_offsets": {"1": 60, "2": 3600}}
    res = build_clips_from_events(db, v, before_s=5, after_s=5)
    db.commit()
    tags = db.query(VideoTag).all()
    assert res["created"] == 1                       # ordinary pass skipped, goal kept
    assert tags[0].timestamp_s == pytest.approx(3600 + 5 * 60 + 30 - 5)
    assert tags[0].stat_key == "goals" and tags[0].validated is None
    assert build_clips_from_events(db, v)["created"] == 0   # idempotent


def test_role_permissions():
    assert role_allows("viewer", "GET") and not role_allows("viewer", "POST")
    assert role_allows("analyst", "POST") and not role_allows("analyst", "DELETE")
    assert role_allows("admin", "DELETE") and not role_allows(None, "GET")


# ------------------------------------------------------------------ integration on the synthetic dataset
@pytest.fixture(scope="module")
def demo(tmp_path_factory):
    from scripts.seed_demo import seed
    client = TestClient(app)
    out = tmp_path_factory.mktemp("demo_pi")
    seed(client, out)
    clubs = {c["name"]: c["id"] for c in client.get("/api/clubs").json()}
    players = [p for p in client.get(f"/api/players?club_id={clubs['FC Aurore']}").json() if p["position"]]
    return client, out, clubs, players


def test_events_consistent_with_stat_lines(demo):
    _, out, _, _ = demo
    ev = pd.read_csv(out / "events_match1.csv")
    st = pd.read_csv(out / "player_matches.csv")
    st = st[st["Squad"] == "FC Aurore"]
    for t, col in (("pass", "Passes Attempted"), ("shot", "Sh"), ("tackle", "Tackles")):
        assert (ev["Type"] == t).sum() == st[col].sum()
    assert ((ev["Type"] == "shot") & (ev["Outcome"] == "goal")).sum() == st["Gls"].sum()
    assert ev[ev["Type"] == "shot"]["xG"].sum() == pytest.approx(st["xG"].sum(), abs=0.05)


def test_maps_filters_and_validation(demo):
    c, _, _, players = demo
    pid = next(p["id"] for p in players if p["position"] == "ST")
    full = c.get(f"/api/players/{pid}/maps").json()
    h2 = c.get(f"/api/players/{pid}/maps?period=2").json()
    dfn = c.get(f"/api/players/{pid}/maps?phase=defensive").json()
    assert full["available"] and 0 < h2["events"] < full["events"]
    assert dfn["passes"]["n"] == 0 and dfn["defensive"]["actions"]
    assert c.get(f"/api/players/{pid}/maps?phase=foo").status_code == 400
    assert c.get(f"/api/players/{pid}/maps?minute_from=60&minute_to=10").status_code == 400
    keys = {a["key"]: a for a in full["advanced"]}
    assert keys["line_breaking"]["data_class"] == "missing" and keys["xt_added"]["data_class"] == "calculated"


def test_ratings_development_compare_report(demo):
    c, _, clubs, players = demo
    ids = [p["id"] for p in players[:3]]
    r = c.get(f"/api/players/{ids[0]}/ratings").json()
    assert r["available"] and r["overall"] is not None and 0 <= r["overall"] <= 100
    assert all(comp["score"] is None or 0 <= comp["score"] <= 100 for comp in r["competences"])
    tl = c.get(f"/api/players/{ids[0]}/timeline").json()
    assert tl["available"] and tl["matches"]
    cmp = c.get(f"/api/players-compare?ids={','.join(map(str, ids))}").json()
    assert len(cmp["players"]) == 3
    assert c.get(f"/api/players-compare?ids={ids[0]}").status_code == 400
    rep = c.get(f"/api/players/{ids[0]}/report").json()
    assert len(rep["sections"]) == 12 and rep["writer"] == "rules"
    ai = c.post(f"/api/players/{ids[0]}/report/ai").json()
    assert ai["available"] is False and ai["reason"]
    fit = c.post("/api/scouting/fit", json={"club_id": clubs["FC Aurore"], "role": "CM"}).json()
    assert all(x["fit"] >= y["fit"] for x, y in zip(fit["results"], fit["results"][1:]))


@pytest.mark.parametrize("url,magic", [
    ("/api/exports/player-report/{pid}", b"%PDF"), ("/api/exports/compare?ids={pid},{pid2}&format=pdf", b"%PDF"),
    ("/api/exports/compare?ids={pid},{pid2}&format=xlsx", b"PK"), ("/api/exports/history/{pid}?format=csv", b"\xef\xbb\xbf"),
])
def test_new_exports(demo, url, magic):
    c, _, _, players = demo
    r = c.get(url.format(pid=players[0]["id"], pid2=players[1]["id"]))
    assert r.status_code == 200 and r.content.startswith(magic)
