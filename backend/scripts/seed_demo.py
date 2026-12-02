"""Generate the synthetic dataset and import it through the public API (same path as a user).

All files are flagged source_reliability='synthetic' so every analysis shows the
"données synthétiques" cap in its confidence index.
Usage:  python -m scripts.seed_demo
"""
from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.main import app
from scripts.generate_demo import build

DEMO = Path(__file__).resolve().parent.parent / "demo_data"


def seed(client: TestClient | None = None, out: Path = DEMO) -> dict:
    client = client or TestClient(app)
    info = build(out)
    club = info["focus_club"]
    common = {"source": "démo synthétique", "source_reliability": "synthetic"}

    def up(name: str, **form):
        with (out / name).open("rb") as f:
            r = client.post("/api/import", files=[("files", (name, f))], data={**common, **form})
        r.raise_for_status()
        res = r.json()["results"][0]
        print(f"  {name:45s} -> {res['category']:7s} {res['status']}")
        return res

    print("Import des fichiers synthétiques :")
    up("team_matches.csv")
    up("player_matches.csv")
    up("events_match1.csv", club=club)
    up("gps_statsports_summary.csv", club=club)
    for name in info["gps_players"]:
        res = up(f"gps_openfield_{name.replace(' ', '_')}.csv", club=club, session_type="match")
        for sid in res.get("sessions", []):
            client.put(f"/api/gps/sessions/{sid}", json={"kickoff_offsets": info["kickoff_offsets"]}).raise_for_status()
    up("gps_run.gpx", club=club, player=info["gps_players"][1], session_type="training")
    up("gps_run.tcx", club=club, player=info["gps_players"][1], session_type="training")
    up("gps_polar.csv", club=club, session_type="training")
    return info


if __name__ == "__main__":
    seed()
    print("Terminé. Lancez l'API : uvicorn app.main:app --reload")
