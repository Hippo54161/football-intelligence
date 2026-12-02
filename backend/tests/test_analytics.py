"""Statistical validation of the analytics on reference datasets with known answers."""
from datetime import date, timedelta

import numpy as np
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.analytics.confidence import confidence_index
from app.analytics.league import league_table
from app.analytics.player import add_rates, build_profiles, percentile_of, player_analysis
from app.analytics.prediction import predict_match
from app.db import Base
from app.models import Club, ImportedFile, Match, Player, PlayerStat


@pytest.fixture()
def db():
    eng = create_engine("sqlite://")
    Base.metadata.create_all(eng)
    s = sessionmaker(bind=eng)()
    yield s
    s.close()


def test_per90_and_ratios_never_invent_missing():
    r = add_rates({"minutes": 1800.0, "goals": 10.0, "shots": 40.0, "shots_on_target": 20.0, "xg": np.nan})
    assert r["goals_p90"] == pytest.approx(0.5)
    assert r["shot_accuracy"] == pytest.approx(0.5)
    assert np.isnan(r["xg_p90"]) and np.isnan(r["pass_accuracy"])


def test_percentile_direction():
    import pandas as pd
    pool = pd.Series(range(1, 101), dtype=float)
    assert percentile_of(pool, 90.0, True) == pytest.approx(89.5)
    assert percentile_of(pool, 90.0, False) == pytest.approx(10.5)
    assert percentile_of(pd.Series([1.0, 2.0]), 1.0, True) is None  # pool too small: no percentile


def test_confidence_caps_and_source_factor():
    hi = confidence_index(completeness=1, sample=1, consistency=1, comparability=1, method=1, sources=["provider"])
    assert hi["score"] == pytest.approx(95.0)
    small = confidence_index(completeness=1, sample=0.1, consistency=1, comparability=1, method=1, sources=["provider"])
    assert small["score"] <= 45 and small["caps"]
    synth = confidence_index(completeness=1, sample=1, consistency=1, comparability=1, method=1, sources=["provider", "synthetic"])
    assert synth["score"] == pytest.approx(40.0)


def _league(db, results):
    clubs = {n: Club(name=n) for n in {x for r in results for x in r[:2]}}
    db.add_all(clubs.values())
    db.flush()
    d0 = date(2025, 8, 16)
    for i, (h, a, hg, ag) in enumerate(results):
        db.add(Match(date=d0 + timedelta(days=i), season="2025-2026", home_club_id=clubs[h].id,
                     away_club_id=clubs[a].id, home_goals=hg, away_goals=ag))
    db.commit()
    return clubs


def test_league_table_points_and_order(db):
    _league(db, [("A", "B", 2, 0), ("B", "C", 1, 1), ("C", "A", 0, 3), ("B", "A", 1, 0)])
    t = league_table(db, "2025-2026")
    assert [(r["club"], r["pts"], r["gd"]) for r in t] == [("A", 6, 4), ("B", 4, -1), ("C", 1, -3)]


def test_poisson_probabilities_coherent(db):
    rng = np.random.default_rng(3)
    names = [f"T{i}" for i in range(6)]
    results = []
    for _ in range(8):
        for h in names:
            for a in names:
                if h != a:
                    strong = 1.8 if h == "T0" else 1.2
                    results.append((h, a, int(rng.poisson(strong)), int(rng.poisson(1.0 if a != "T0" else 1.6))))
    clubs = _league(db, results)
    p = predict_match(db, clubs["T0"].id, clubs["T5"].id, "2025-2026", n_boot=50)
    probs = p["probabilities"]
    assert probs["home_win"] + probs["draw"] + probs["away_win"] == pytest.approx(100, abs=0.2)
    assert probs["home_win"] > probs["away_win"]  # stronger side at home
    lo, hi = p["interval_90"]["home_win"]
    assert lo <= probs["home_win"] <= hi
    assert p["claims"][0]["kind"] == "prediction"
    rev = predict_match(db, clubs["T5"].id, clubs["T0"].id, "2025-2026", n_boot=10)
    assert rev["probabilities"]["away_win"] > rev["probabilities"]["home_win"]


def test_player_analysis_pool_and_strengths(db):
    f = ImportedFile(filename="x", category="stats", file_format="csv", source_reliability="user", meta={"rows": 30}, issues=[])
    club = Club(name="Club A")
    db.add_all([f, club])
    db.flush()
    # 30 forwards with increasing xG; player 29 is the best finisher.
    for i in range(30):
        p = Player(name=f"FW{i}", club_id=club.id, position="ST")
        db.add(p)
        db.flush()
        db.add(PlayerStat(player_id=p.id, club_id=club.id, season="2025-2026", granularity="season",
                          stats={"minutes": 1800, "goals": i // 3, "xg": i * 0.5, "npxg": i * 0.5, "shots": 30 + i,
                                 "shots_on_target": 10 + i // 2, "xa": 2.0}, source_file_id=f.id))
    db.commit()
    best = db.query(Player).filter_by(name="FW29").one()
    rep = player_analysis(db, best.id)
    radar = {m["key"]: m for m in rep["comparison"]["radar"]}
    assert radar["npxg_p90"]["percentile"] > 95
    assert any(s["key"] == "npxg_p90" for s in rep["strengths"])
    assert rep["comparison"]["pool_size"] == 30
    assert rep["identity"]["data_basis"] == "totaux de saison"
    kinds = {c["kind"] for c in rep["offense"]["claims"]}
    assert "calculated" in kinds
    assert rep["physical"]["available"] is False  # no GPS -> stated, not invented
    assert 0 < rep["confidence"]["score"] <= 80
    profiles = build_profiles(db, "2025-2026")
    assert profiles.loc[best.id, "goals_p90"] == pytest.approx(9 / 1800 * 90)
