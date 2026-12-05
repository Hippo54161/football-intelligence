"""Statistical import: column recognition, formats, validation, normalisation."""
import json

import pandas as pd
import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.db import Base
from app.importers.common import detect_category, map_columns, parse_dates, to_number
from app.importers.stats import import_stats, preview
from app.models import ImportedFile, Match, Player, PlayerStat, TeamMatchStat


@pytest.fixture()
def db():
    eng = create_engine("sqlite://")
    Base.metadata.create_all(eng)
    s = sessionmaker(bind=eng)()
    yield s
    s.close()


def rec(db, name="f.csv"):
    r = ImportedFile(filename=name, category="stats", file_format="csv", meta={}, issues=[], history=[])
    db.add(r)
    db.flush()
    return r


FBREF_LIKE = pd.DataFrame([
    {"Player": "Ana Test", "Squad": "Club A", "Pos": "FW", "Date": "2025-08-16", "Opponent": "Club B", "Venue": "Home",
     "Min": 90, "Gls": 1, "Ast": 0, "xG": 0.7, "npxG": 0.7, "xAG": 0.1, "Sh": 4, "SoT": 2},
    {"Player": "Ana Test", "Squad": "Club A", "Pos": "FW", "Date": "2025-08-23", "Opponent": "Club C", "Venue": "Away",
     "Min": 80, "Gls": 0, "Ast": 1, "xG": 0.2, "npxG": 0.2, "xAG": 0.4, "Sh": 2, "SoT": 5},  # SoT > Sh: inconsistent
])


def test_column_recognition_fbref_headers():
    ident, stats, unmapped = map_columns(list(FBREF_LIKE.columns), "player")
    assert ident["Player"] == "player" and ident["Squad"] == "club" and ident["Pos"] == "position"
    assert stats["Min"] == "minutes" and stats["Gls"] == "goals" and stats["xAG"] == "xa" and stats["SoT"] == "shots_on_target"
    assert unmapped == []


def test_french_headers_recognised():
    ident, stats, _ = map_columns(["Joueur", "Équipe", "Poste", "Minutes", "Buts", "Passes décisives", "Tirs cadrés"], "player")
    assert set(ident.values()) == {"player", "club", "position"}
    assert set(stats.values()) == {"minutes", "goals", "assists", "shots_on_target"}


def test_numbers_and_dates():
    assert to_number("1,5") == 1.5 and to_number("55%") == 55 and to_number("-") is None and to_number("1,234.5") == 1234.5
    d = parse_dates(pd.Series(["17/08/2025", "03/09/2025"]))
    assert str(d.iloc[0]) == "2025-08-17" and str(d.iloc[1]) == "2025-09-03"


def test_player_match_import_with_validation(db, tmp_path):
    p = tmp_path / "players.csv"
    FBREF_LIKE.to_csv(p, index=False)
    res = import_stats(db, rec(db), p)
    assert res["kind"] == "player" and res["imported"] == 2
    lines = db.scalars(select(PlayerStat).order_by(PlayerStat.date)).all()
    assert len(lines) == 2 and lines[0].granularity == "match" and lines[0].season == "2025-2026"
    assert lines[0].stats["goals"] == 1 and lines[0].venue == "home"
    assert "shots_on_target" not in lines[1].stats  # inconsistent value dropped, not "fixed"
    assert any(i["field"] == "shots_on_target" and i["level"] == "error" for i in res["issues"])
    assert db.scalars(select(Match)).all().__len__() == 2  # matches created from date + opponent


def test_reimport_replaces_instead_of_duplicating(db, tmp_path):
    p = tmp_path / "players.csv"
    FBREF_LIKE.to_csv(p, index=False)
    import_stats(db, rec(db), p)
    res = import_stats(db, rec(db), p)
    assert len(db.scalars(select(PlayerStat)).all()) == 2
    assert any("remplacée" in i["message"] for i in res["issues"])


def test_semicolon_comma_decimal_csv(db, tmp_path):
    p = tmp_path / "eu.csv"
    p.write_text("Joueur;Club;Poste;Minutes;Buts;xG\nBob Test;Club A;DC;1800;3;2,45\n", encoding="utf-8")
    res = import_stats(db, rec(db), p)
    line = db.scalars(select(PlayerStat)).one()
    assert res["imported"] == 1 and line.granularity == "season" and line.stats["xg"] == pytest.approx(2.45)


def test_excel_and_json(db, tmp_path):
    x = tmp_path / "s.xlsx"
    FBREF_LIKE.to_excel(x, index=False)
    assert import_stats(db, rec(db, "s.xlsx"), x)["imported"] == 2
    j = tmp_path / "s.json"
    j.write_text(json.dumps({"source": "test", "rows": [{"player": "Cara Test", "team": "Club Z", "minutes": 900, "goals": 2}]}))
    assert import_stats(db, rec(db, "s.json"), j)["imported"] == 1
    assert db.scalars(select(Player).where(Player.name == "Cara Test")).one()


def test_team_rows_build_matches_and_scores(db, tmp_path):
    p = tmp_path / "teams.csv"
    pd.DataFrame([
        {"Team": "Club A", "Opponent": "Club B", "Date": "2025-08-16", "Venue": "Home", "Goals For": 2, "Goals Against": 1, "xG": 1.6, "Possession": 58},
        {"Team": "Club B", "Opponent": "Club A", "Date": "2025-08-16", "Venue": "Away", "Goals For": 1, "Goals Against": 2, "xG": 0.9, "Possession": 42},
    ]).to_csv(p, index=False)
    res = import_stats(db, rec(db), p)
    assert res["kind"] == "team" and res["imported"] == 2
    m = db.scalars(select(Match)).one()
    assert (m.home_goals, m.away_goals) == (2, 1)
    assert len(db.scalars(select(TeamMatchStat)).all()) == 2


def test_conflicting_scores_flagged(db, tmp_path):
    p = tmp_path / "teams.csv"
    pd.DataFrame([
        {"Team": "Club A", "Opponent": "Club B", "Date": "2025-08-16", "Venue": "Home", "Goals For": 2, "Goals Against": 1},
        {"Team": "Club B", "Opponent": "Club A", "Date": "2025-08-16", "Venue": "Away", "Goals For": 0, "Goals Against": 2},
    ]).to_csv(p, index=False)
    res = import_stats(db, rec(db), p)
    assert any("incohérent" in i["message"] for i in res["issues"])


def test_file_without_identity_fails_with_clarification(db, tmp_path):
    p = tmp_path / "x.csv"
    p.write_text("a,b\n1,2\n")
    res = import_stats(db, rec(db), p)
    assert res["imported"] == 0 and "Précisez" in res["issues"][0]["message"]


def test_category_detection():
    assert detect_category("m.mp4") == "video"
    assert detect_category("r.gpx") == "gps"
    assert detect_category("s.csv", ["Player Name", "Total Distance (m)", "Max Speed (km/h)"]) == "gps"
    assert detect_category("s.csv", ["Player", "Min", "Gls"]) == "stats"
    assert detect_category("e.csv", ["Minute", "Type", "Player", "X", "Y"]) == "events"


def test_preview_does_not_write(tmp_path):
    p = tmp_path / "players.csv"
    FBREF_LIKE.to_csv(p, index=False)
    pv = preview(p)
    assert pv["kind"] == "player" and pv["rows"] == 2 and pv["stat_columns"]["xG"]["key"] == "xg"


def test_xg_without_shot_is_rejected(db, tmp_path):
    p = tmp_path / "x.csv"
    p.write_text("Player,Squad,Min,Sh,xG\nAna Test,Club A,900,0,0.4\n")
    res = import_stats(db, rec(db), p)
    line = db.scalars(select(PlayerStat)).one()
    assert "xg" not in line.stats and any(i["field"] == "xg" for i in res["issues"])


def test_fff_round_goes_to_stage_and_club_table_is_league_only(db, tmp_path):
    """FFF sheets: 'Round' fills Match.stage; the club's table ignores cup games and says when it is partial;
    shot conversion only uses matches whose shots are known."""
    from app.analytics.club import club_analysis
    from app.models import Club
    p = tmp_path / "teams.csv"
    pd.DataFrame([
        {"Team": "FC A", "Opponent": "AS B", "Date": "2026-09-06", "Venue": "Home", "Competition": "R3", "Round": "Journée 2",
         "Season": "2026-2027", "Goals For": 4, "Goals Against": 2, "Shots": 10},
        {"Team": "FC A", "Opponent": "ES C", "Date": "2026-09-13", "Venue": "Home", "Competition": "Coupe de France",
         "Round": "3e tour", "Season": "2026-2027", "Goals For": 3, "Goals Against": 1},
        {"Team": "FC A", "Opponent": "AS D", "Date": "2026-09-20", "Venue": "Away", "Competition": "R3", "Round": "Journée 3",
         "Season": "2026-2027", "Goals For": 3, "Goals Against": 0},
    ]).to_csv(p, index=False)
    assert import_stats(db, rec(db), p)["imported"] == 3
    assert {m.stage for m in db.scalars(select(Match))} == {"Journée 2", "3e tour", "Journée 3"}
    assert {m.competition for m in db.scalars(select(Match))} == {"R3", "Coupe de France"}
    a = club_analysis(db, db.scalars(select(Club).where(Club.name == "FC A")).one().id, "2026-2027")
    ident = a["identity"]
    assert ident["table_competition"] == "R3" and ident["points"] == 6 and ident["table_played"] == 2
    assert ident["table_partial"] is True          # FC A played 2 league games, AS B and AS D one each
    conv = next(m for m in a["offense"]["metrics"] if m["key"] == "shot_conversion")
    assert conv["value"] == 0.4                    # 4 goals / 10 shots in the only match with shots, not 10 / 10


def test_reimport_cleans_round_out_of_competition_name(db, tmp_path):
    p = tmp_path / "t.csv"
    row = {"Team": "FC A", "Opponent": "AS B", "Date": "2026-09-06", "Venue": "Home", "Goals For": 1, "Goals Against": 0}
    pd.DataFrame([{**row, "Competition": "R3 — Journée 2"}]).to_csv(p, index=False)
    import_stats(db, rec(db), p)
    pd.DataFrame([{**row, "Competition": "R3", "Round": "Journée 2"}]).to_csv(p, index=False)
    import_stats(db, rec(db), p)
    m = db.scalars(select(Match)).one()
    assert (m.competition, m.stage) == ("R3", "Journée 2")
