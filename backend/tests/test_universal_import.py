"""Universal file analysis: archives, workbook sheets, StatsBomb raw files, column mapping (synthetic data)."""
import io
import json
import zipfile

import pandas as pd
from fastapi.testclient import TestClient

from app.main import app
from tests.test_ai_statsbomb import EVENTS, LINEUPS

c = TestClient(app)

PLAYERS_CSV = "Joueur,Equipe,Date,Minutes jouées,Buts,Tirs,Note perso\nZed Alpha,Univ FC,2025-09-01,90,1,3,7\nYan Beta,Univ FC,2025-09-01,80,0,1,6\n"


def _events():
    return [{**e, "index": i + 1, "period": e.get("period", 1)} for i, e in enumerate(EVENTS)]


def _workbook() -> bytes:
    buf = io.BytesIO()
    with pd.ExcelWriter(buf) as w:
        pd.DataFrame({"Player": ["Zed Alpha"], "Team": ["Univ FC"], "Date": ["2025-09-08"], "Min": [90], "Gls": [2]}).to_excel(w, sheet_name="Joueurs", index=False)
        pd.DataFrame({"Team": ["Univ FC"], "Opponent": ["Autre FC"], "Date": ["2025-09-08"], "Goals For": [2], "Goals Against": [1]}).to_excel(w, sheet_name="Equipe", index=False)
        pd.DataFrame().to_excel(w, sheet_name="Vide", index=False)
    return buf.getvalue()


def _zip() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("open-data/events/987654.json", json.dumps(_events()))
        z.writestr("open-data/lineups/987654.json", json.dumps(LINEUPS))
        z.writestr("stats/joueurs.csv", PLAYERS_CSV)
        z.writestr("__MACOSX/._joueurs.csv", "junk")
        z.writestr("photos/logo.png", b"\x89PNG")
    return buf.getvalue()


def test_analyse_expands_archives_sheets_and_recognises_statsbomb():
    r = c.post("/api/import/analyse", files=[("files", ("lot.zip", _zip(), "application/zip")),
                                             ("files", ("classeur.xlsx", _workbook(), "application/octet-stream"))]).json()
    units = {u["name"]: u for u in r["units"]}
    assert not any("__MACOSX" in n for n in units)
    ev = units["lot.zip/open-data/events/987654.json"]
    assert ev["category"] == "statsbomb_events" and ev["importable"] and ev["statsbomb"]["match_id"] == 987654
    assert ev["pairing"] == {"lineups": True, "match_info": False}
    assert units["lot.zip/open-data/lineups/987654.json"]["category"] == "statsbomb_lineups"
    assert units["lot.zip/photos/logo.png"]["category"] == "image" and not units["lot.zip/photos/logo.png"]["importable"]
    csv = units["lot.zip/stats/joueurs.csv"]
    assert csv["category"] == "stats" and csv["kind"] == "player" and csv["importable"]
    assert "Note perso" in {col["name"] for col in csv["columns"] if col["status"] == "unmapped"}
    assert {"classeur.xlsx#Joueurs", "classeur.xlsx#Equipe"} <= set(units) and "classeur.xlsx#Vide" not in units
    assert units["classeur.xlsx#Equipe"]["kind"] == "team"


def test_import_applies_decisions_and_imports_statsbomb_files():
    decisions = {"lot.zip/stats/joueurs.csv": {"mapping": {"Note perso": None}}, "lot.zip/photos/logo.png": {"skip": True}}
    r = c.post("/api/import", data={"decisions": json.dumps(decisions), "session_date": "2025-10-01", "competition": "Test Univ"},
               files=[("files", ("lot.zip", _zip(), "application/zip"))]).json()
    res = {x["filename"]: x for x in r["results"]}
    assert res["lot.zip/open-data/events/987654.json"]["status"] == "processed"
    assert res["lot.zip/open-data/lineups/987654.json"]["status"] == "used"
    assert res["lot.zip/stats/joueurs.csv"]["status"] in ("processed", "partial")
    assert res["lot.zip/photos/logo.png"]["status"] == "skipped"
    names = {p["name"] for p in c.get("/api/players").json()}
    assert {"Zed Alpha", "Yan Beta"} <= names
    again = c.post("/api/import", data={"session_date": "2025-10-01"}, files=[("files", ("lot.zip", _zip(), "application/zip"))]).json()
    assert {x["filename"]: x for x in again["results"]}["lot.zip/open-data/events/987654.json"]["status"] == "already_imported"


def test_statsbomb_events_without_date_are_refused_not_guessed():
    r = c.post("/api/import", files=[("files", ("111222.json", json.dumps(_events()).encode(), "application/json"))]).json()
    assert r["results"][0]["status"] == "failed" and "Date du match inconnue" in r["results"][0]["error"]


def test_suggestions_make_french_headings_importable():
    csv = "Nom complet,Club actuel,Jour,Temps de jeu,Réalisations,Colonne mystère\nQuentin Gamma,Map FC,2025-09-01,90,2,x\n"
    a = c.post("/api/import/analyse", files=[("files", ("bizarre.csv", csv.encode(), "text/csv"))]).json()["units"][0]
    sugg = {col["name"]: col.get("suggestion") for col in a["columns"] if col["status"] == "unmapped"}
    status = {col["name"]: col["status"] for col in a["columns"]}
    assert a["kind"] == "player" and a["importable"] and status["Temps de jeu"] == "stat"
    assert sugg == {"Nom complet": "id:player", "Club actuel": "id:club", "Jour": "id:date",
                    "Réalisations": "goals", "Colonne mystère": None}
    decisions = {"bizarre.csv": {"mapping": sugg}}
    r = c.post("/api/import", data={"decisions": json.dumps(decisions)},
               files=[("files", ("bizarre.csv", csv.encode(), "text/csv"))]).json()
    assert r["results"][0]["status"] in ("processed", "partial")
    pid = next(p["id"] for p in c.get("/api/players").json() if p["name"] == "Quentin Gamma")
    stats = c.get(f"/api/players/{pid}/matches").json()
    assert stats and stats[0]["minutes"] == 90


def test_without_mapping_unrecognised_columns_are_not_guessed():
    csv = "Colonne A,Colonne B\n1,2\n"
    a = c.post("/api/import/analyse", files=[("files", ("vide.csv", csv.encode(), "text/csv"))]).json()["units"][0]
    assert not a["importable"] and all(col["suggestion"] is None for col in a["columns"])


def test_unticked_lineups_are_not_used():
    events = json.dumps(_events()).encode()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("events/555666.json", events)
        z.writestr("lineups/555666.json", json.dumps(LINEUPS))
    r = c.post("/api/import", data={"session_date": "2025-11-01", "decisions": json.dumps({"l.zip/lineups/555666.json": {"skip": True}})},
               files=[("files", ("l.zip", buf.getvalue(), "application/zip"))]).json()
    res = {x["filename"]: x for x in r["results"]}
    assert res["l.zip/lineups/555666.json"]["status"] == "skipped"
    assert res["l.zip/events/555666.json"]["status"] == "processed"
