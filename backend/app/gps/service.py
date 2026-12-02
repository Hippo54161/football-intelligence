"""GPS import service: parse -> identify player/date/session -> compute -> store."""
from __future__ import annotations

from datetime import date, datetime
from pathlib import Path

import pandas as pd
from sqlalchemy.orm import Session

from ..db import FILES_DIR
from ..importers.common import parse_dates
from ..importers.entities import find_match, get_or_create_club, get_or_create_player
from ..models import GpsSession, ImportedFile
from ..stats_registry import norm
from .metrics import compute_metrics, merged_thresholds
from .parsers import parse_gps_file

SERIES_DIR = FILES_DIR / "series"
SERIES_DIR.mkdir(parents=True, exist_ok=True)


def guess_session_type(text: str | None) -> str:
    t = norm(text or "")
    if any(k in t for k in ("match", "game", "md0", "matchday", "rencontre", "vs")):
        return "match"
    if any(k in t for k in ("training", "entrainement", "session", "drill", "md1", "md2", "md3", "md4", "recovery")):
        return "training"
    return "unknown"


def _player_from_meta(meta: dict) -> str | None:
    for k in ("Athlete", "Player", "Name", "Player Name", "Athlete Name", "athlete", "player"):
        if meta.get(k):
            return str(meta[k]).strip()
    return None


def import_gps(db: Session, rec: ImportedFile, path: Path, filename: str, *, player_name: str | None = None,
               club_name: str | None = None, session_type: str | None = None, session_date: date | None = None,
               thresholds: dict | None = None) -> dict:
    parsed = parse_gps_file(path, filename)
    club = get_or_create_club(db, club_name) if club_name else None
    issues: list[dict] = [{"row": None, "level": "warning", "field": None, "message": a} for a in parsed.assumptions]
    th = merged_thresholds(thresholds)
    created: list[GpsSession] = []

    if parsed.data_kind == "timeseries":
        name = player_name or _player_from_meta(parsed.meta)
        start = datetime.fromisoformat(parsed.meta["start_time"]) if parsed.meta.get("start_time") else None
        d = session_date or (start.date() if start else None)
        player = get_or_create_player(db, name, club.id if club else None) if name else None
        if player is None:
            issues.append({"row": None, "level": "warning", "field": "player",
                           "message": "Joueur non identifiable dans le fichier : associez-le manuellement"})
        if d is None:
            issues.append({"row": None, "level": "warning", "field": "date",
                           "message": "Date de séance absente du fichier : précisez-la"})
        stype = session_type or guess_session_type(parsed.meta.get("Session") or parsed.meta.get("Activity") or filename)
        metrics = compute_metrics(parsed.series, th)
        metrics["session_label"] = parsed.meta.get("Activity") or parsed.meta.get("Session")
        sess = GpsSession(
            player_id=player.id if player else None, club_id=(club.id if club else (player.club_id if player else None)),
            date=d, session_type=stype, vendor=parsed.vendor, device=parsed.meta.get("Device") or parsed.meta.get("creator"),
            data_kind="timeseries", sample_rate_hz=metrics.get("sample_rate_hz"),
            duration_s=float(parsed.series["t"].iloc[-1]) if len(parsed.series) else None, start_time=start,
            thresholds=th, metrics=metrics, available_variables=[c for c in parsed.series.columns if c != "t"],
            source_file_id=rec.id,
        )
        db.add(sess)
        db.flush()
        series_path = SERIES_DIR / f"{sess.id}.csv.gz"
        parsed.series.to_csv(series_path, index=False, compression="gzip")
        sess.series_path = str(series_path)
        created.append(sess)
    else:
        dates = parse_dates(pd.Series([r.get("date") or "" for r in parsed.summaries])) if parsed.summaries else []
        for i, r in enumerate(parsed.summaries):
            name = r.get("player") or player_name
            player = get_or_create_player(db, name, club.id if club else None) if name else None
            d = dates.iloc[i] if len(dates) and dates.iloc[i] else session_date
            metrics = {
                "total_distance_m": r.get("total_distance"), "distance_per_min": r.get("distance_per_min"),
                "max_speed_kmh": r.get("max_speed_kmh"), "hsr_distance_m": r.get("hsr_distance"),
                "sprint_distance_m": r.get("sprint_distance"), "sprints": r.get("sprints"),
                "accelerations": r.get("accelerations"), "decelerations": r.get("decelerations"),
                "player_load": r.get("player_load"), "hml_distance_m": r.get("hml_distance"),
                "duration_min": r.get("duration"), "session_label": r.get("session"),
                "heart_rate": ({"max_measured_bpm": r.get("hr_max"), "mean_bpm": r.get("hr_avg")}
                               if r.get("hr_max") or r.get("hr_avg") else None),
                "thresholds": {"note": "Seuils définis par le logiciel du fabricant (résumé exporté)"},
                "notes": ["Résumé fabricant : valeurs reprises telles qu'exportées, non recalculées"],
            }
            if metrics["distance_per_min"] is None and metrics["total_distance_m"] and metrics["duration_min"]:
                metrics["distance_per_min"] = round(metrics["total_distance_m"] / metrics["duration_min"], 1)
            sess = GpsSession(
                player_id=player.id if player else None,
                club_id=club.id if club else (player.club_id if player else None), date=d,
                session_type=session_type or guess_session_type(r.get("session")), vendor=parsed.vendor,
                data_kind="summary", metrics=metrics, thresholds={},
                available_variables=sorted(k for k, v in r.items() if v is not None), source_file_id=rec.id,
            )
            db.add(sess)
            created.append(sess)
        db.flush()

    for sess in created:
        if sess.session_type == "match" and sess.date and sess.club_id:
            m = find_match(db, sess.date, sess.club_id)
            sess.match_id = m.id if m else None

    rec.status = "processed" if created else "failed"
    if any(i["field"] in ("player", "date") for i in issues):
        rec.status = "partial"
    rec.issues = issues
    rec.meta = {**(rec.meta or {}), "vendor": parsed.vendor, "data_kind": parsed.data_kind,
                "recognised_columns": parsed.recognised, "sessions": len(created),
                "file_metadata": {k: str(v) for k, v in parsed.meta.items()},
                "sample_rate_hz": created[0].sample_rate_hz if created else None}
    return {"vendor": parsed.vendor, "data_kind": parsed.data_kind, "sessions": [s.id for s in created],
            "issues": issues, "recognised_columns": parsed.recognised}


def load_series(sess: GpsSession) -> pd.DataFrame | None:
    if not sess.series_path or not Path(sess.series_path).exists():
        return None
    return pd.read_csv(sess.series_path)


def recompute_session(sess: GpsSession, thresholds: dict | None = None, kickoff_offsets: dict | None = None) -> None:
    series = load_series(sess)
    if series is None:
        raise ValueError("Pas de série temporelle : un résumé fabricant ne peut pas être recalculé")
    if thresholds is not None:
        sess.thresholds = merged_thresholds(thresholds)
    if kickoff_offsets is not None:
        sess.kickoff_offsets = kickoff_offsets
    label = (sess.metrics or {}).get("session_label")
    sess.metrics = {**compute_metrics(series, sess.thresholds, sess.kickoff_offsets or None), "session_label": label}
