"""FastAPI application: Data Center, Club / Player Intelligence, GPS, Fusion, Video, Reports."""
from __future__ import annotations

import datetime as dt
import math
import os
import shutil
import uuid
from datetime import date, datetime
from pathlib import Path

import numpy as np
from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel
from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session

from . import video as video_engine
from .analytics.club import club_analysis
from .analytics.fusion import fuse_club, fuse_player_match
from .analytics.league import league_table, seasons_available
from .analytics.player import build_profiles, comparison_pool, metric_table, player_analysis, player_stat_keys, scout, _age
from .analytics.prediction import predict_match
from .db import DATABASE_URL, FILES_DIR, get_db, init_db
from .gps.metrics import DEFAULT_THRESHOLDS, compute_metrics, downsample_for_display
from .gps.parsers import parse_gps_file
from .gps.service import import_gps, load_series, recompute_session
from .importers.common import detect_category, file_format, read_tabular
from .importers.stats import import_stats, preview as stats_preview
from .models import (Analysis, Club, Event, GpsSession, ImportedFile, Match, Player, PlayerStat, TeamMatchStat,
                     VideoAsset, VideoTag)
from .reports import EXPORTERS
from .stats_registry import POSITION_PROFILE_METRICS, position_group

app = FastAPI(title="Football Intelligence API", version="0.1.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
init_db()

API_KEY = os.environ.get("FI_API_KEY")
# Role-based keys: FI_API_KEYS='{"key1": "admin", "key2": "analyst", "key3": "viewer"}'
#   viewer  -> read only (GET)            analyst -> read + import/analyse (no DELETE)
#   admin   -> everything (incl. GDPR deletion)
try:
    import json as _json
    API_KEYS: dict[str, str] = _json.loads(os.environ.get("FI_API_KEYS", "{}"))
except ValueError:
    API_KEYS = {}
if API_KEY:
    API_KEYS.setdefault(API_KEY, "admin")


def role_allows(role: str | None, method: str) -> bool:
    if role == "admin":
        return True
    if role == "analyst":
        return method != "DELETE"
    if role == "viewer":
        return method in ("GET", "HEAD", "OPTIONS")
    return False


# FI_PUBLIC_READ=1: anonymous visitors may READ (GET + read-only computations) without a key;
# every write (import, delete, validation, AI report...) still requires an analyst/admin key.
PUBLIC_READ = os.environ.get("FI_PUBLIC_READ", "0") == "1"
READ_ONLY_POSTS = {"/api/scouting", "/api/scouting/fit", "/api/exports/scouting"}


def request_role(request: Request) -> str | None:
    key = request.headers.get("x-api-key", "")
    if key and key in API_KEYS:
        return API_KEYS[key]
    if not API_KEYS:
        return "admin"  # no keys configured: local single-user mode
    return "public" if PUBLIC_READ else None


@app.middleware("http")
async def api_key_guard(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api") and path not in ("/api/health", "/api/whoami") and request.method != "OPTIONS":
        role = request_role(request)
        if role is None:
            return JSONResponse({"detail": "Clé API invalide ou manquante"}, status_code=401)
        if role == "public":
            if not (request.method in ("GET", "HEAD") or (request.method == "POST" and path in READ_ONLY_POSTS)):
                return JSONResponse({"detail": "Consultation publique : une clé d'accès (analyste ou admin) est requise "
                                               "pour modifier les données."}, status_code=403)
        elif not role_allows(role, request.method):
            return JSONResponse({"detail": f"Action non autorisée pour le rôle « {role} »"}, status_code=403)
    return await call_next(request)


@app.get("/api/whoami")
def whoami(request: Request):
    role = request_role(request)
    return {"role": role, "public_read": PUBLIC_READ, "keys_configured": bool(API_KEYS)}


def clean(o):
    """Make analytics output JSON-safe: NaN -> None, numpy -> python, dates -> ISO."""
    if isinstance(o, dict):
        return {str(k): clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating, float)):
        f = float(o)
        return None if math.isnan(f) or math.isinf(f) else f
    if isinstance(o, (np.bool_,)):
        return bool(o)
    if isinstance(o, (date, datetime)):
        return o.isoformat()
    if isinstance(o, np.ndarray):
        return clean(o.tolist())
    return o


def ok(o) -> JSONResponse:
    return JSONResponse(clean(o))


# ------------------------------------------------------------------ health
@app.get("/api/health")
def health():
    return {"status": "ok", "database": DATABASE_URL.split(":", 1)[0], "video_runtime": video_engine.cv_runtime(),
            "auth": f"clés API avec rôles ({len(API_KEYS)} clé(s))" if API_KEYS else "désactivée (définir FI_API_KEYS)"}


# --------------------------------------------------------------- data center
def _store(upload: UploadFile, folder: Path | None = None) -> Path:
    dest = (folder or FILES_DIR) / f"{uuid.uuid4().hex}_{Path(upload.filename or 'file').name}"
    with dest.open("wb") as f:
        shutil.copyfileobj(upload.file, f)
    return dest


def _detect(path: Path, filename: str) -> tuple[str, list[str] | None]:
    cols, meta = None, None
    if Path(filename).suffix.lower() in (".csv", ".txt", ".xlsx", ".xls", ".json", ".xml"):
        try:
            df, meta = read_tabular(path)
            cols = list(df.columns)
        except Exception:  # noqa: BLE001 - unreadable as a flat table (e.g. Polar layout); GPS parser will try
            cols = []
            meta = {"_unreadable_as_table": True}
    cat = detect_category(filename, cols, meta)
    if cols == [] and cat == "stats":
        cat = "gps"
    return cat, cols


@app.post("/api/import/preview")
def import_preview(file: UploadFile = File(...)):
    path = _store(file)
    try:
        cat, cols = _detect(path, file.filename)
        if cat == "stats" or cat == "events":
            return ok({"category": cat, **stats_preview(path)})
        if cat == "gps":
            parsed = parse_gps_file(path, file.filename)
            out = {"category": "gps", "vendor": parsed.vendor, "data_kind": parsed.data_kind,
                   "recognised_columns": parsed.recognised, "assumptions": parsed.assumptions,
                   "metadata": {k: str(v) for k, v in parsed.meta.items()}}
            if parsed.data_kind == "timeseries":
                out["samples"] = len(parsed.series)
                out["variables"] = [c for c in parsed.series.columns if c != "t"]
                out["metrics_preview"] = compute_metrics(parsed.series)
                out["display"] = downsample_for_display(parsed.series, 600)
            else:
                out["rows"] = parsed.summaries[:20]
            return ok(out)
        return ok({"category": cat, "columns": cols})
    except Exception as e:  # noqa: BLE001
        raise HTTPException(422, f"Lecture impossible : {e}") from e
    finally:
        path.unlink(missing_ok=True)


def _batch_units(files: list[UploadFile], workdir: Path, keep: bool = True):
    from .importers.universal import explode
    units = []
    for up in files:
        path = _store(up, None if keep else workdir)
        units.extend(explode(path, up.filename or path.name, workdir))
    return units


def _statsbomb_context(units, analyses) -> dict:
    """Pairs StatsBomb events with lineups and calendar entries found in the same batch."""
    from .importers.universal import statsbomb_kind
    lineups, matches = {}, {}
    for u, a in zip(units, analyses):
        kind = (a.get("statsbomb") or {}).get("kind")
        if kind == "lineups":
            lineups[a["statsbomb"]["match_id"]] = u
        elif kind == "matches":
            _, data = statsbomb_kind(u.path)
            for m in data or []:
                matches[m.get("match_id")] = m
    return {"lineups": lineups, "matches": matches}


@app.post("/api/import/analyse")
def import_analyse(files: list[UploadFile] = File(...)):
    """Opens every file (archives and workbook sheets included) and reports what it is and how it would be imported."""
    from .importers.universal import analyse
    workdir = FILES_DIR / f"analyse_{uuid.uuid4().hex}"
    workdir.mkdir(parents=True, exist_ok=True)
    try:
        units = _batch_units(files, workdir, keep=False)
        analyses = [analyse(u) for u in units]
        ctx = _statsbomb_context(units, analyses)
        for a in analyses:
            sb = a.get("statsbomb") or {}
            if sb.get("kind") == "events":
                mid = sb.get("match_id")
                a["pairing"] = {"lineups": mid in ctx["lineups"], "match_info": mid in ctx["matches"]}
                if mid not in ctx["lineups"]:
                    a["issues"].append({"level": "warning", "message": "Fichier de compositions absent : minutes et postes "
                                                                         "seront déduits des événements uniquement."})
                if mid not in ctx["matches"]:
                    a["issues"].append({"level": "warning", "message": "Calendrier absent : équipes et score reconstruits à partir "
                                                                         "des événements ; indiquez la date du match dans le formulaire."})
        counts: dict[str, int] = {}
        for a in analyses:
            counts[a["category"]] = counts.get(a["category"], 0) + 1
        return ok({"units": analyses, "summary": {"files": len(files), "units": len(analyses),
                                                   "importable": sum(a["importable"] for a in analyses), "by_category": counts}})
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


@app.post("/api/import")
def import_files(files: list[UploadFile] = File(...), club: str | None = Form(None), player: str | None = Form(None),
                 season: str | None = Form(None), competition: str | None = Form(None),
                 session_type: str | None = Form(None), session_date: str | None = Form(None),
                 source: str = Form("user_upload"), source_reliability: str = Form("user"),
                 category: str | None = Form(None), decisions: str | None = Form(None), db: Session = Depends(get_db)):
    """Imports every unit of every file. `decisions` (JSON, optional) is keyed by unit name:
    {"skip": bool, "category": str, "mapping": {column: target | null}} as chosen after /api/import/analyse."""
    import json as _json

    from .importers.universal import analyse, apply_mapping, match_from_events, statsbomb_kind
    from .player_routes import import_statsbomb_match

    try:
        choice = _json.loads(decisions) if decisions else {}
    except ValueError as e:
        raise HTTPException(400, "decisions doit être un objet JSON") from e
    sdate = date.fromisoformat(session_date) if session_date else None
    workdir = FILES_DIR / "units"
    workdir.mkdir(parents=True, exist_ok=True)
    units = _batch_units(files, workdir)
    analyses = [analyse(u) for u in units]
    kept = [(u, a) for u, a in zip(units, analyses) if not (choice.get(u.name) or {}).get("skip")]
    ctx = _statsbomb_context([u for u, _ in kept], [a for _, a in kept])
    results = []
    for u, a in zip(units, analyses):
        d = choice.get(u.name) or {}
        if d.get("skip"):
            results.append({"filename": u.name, "category": a["category"], "status": "skipped"})
            continue
        cat = d.get("category") or category or a["category"]
        if cat in ("statsbomb_lineups", "statsbomb_matches"):
            results.append({"filename": u.name, "category": cat, "status": "used",
                            "detail": "Utilisé pour compléter les événements StatsBomb du même lot."})
            continue
        if cat == "statsbomb_events":
            _, events = statsbomb_kind(u.path)
            mid = (a.get("statsbomb") or {}).get("match_id")
            m = ctx["matches"].get(mid)
            if m is None and not sdate:
                results.append({"filename": u.name, "category": cat, "status": "failed",
                                "error": "Date du match inconnue : ajoutez le fichier calendrier StatsBomb ou saisissez la date."})
                continue
            match = m or match_from_events(mid, events, sdate.isoformat())
            lu = ctx["lineups"].get(mid)
            lineups = statsbomb_kind(lu.path)[1] if lu else []
            comp = (m or {}).get("competition", {}).get("competition_name") or competition or "Compétition non renseignée"
            seas = (m or {}).get("season", {}).get("season_name") or season or str(match["match_date"])[:4]
            try:
                res = import_statsbomb_match(db, match, events, lineups, comp, seas, source="StatsBomb (fichier importé)")
                results.append({"filename": u.name, "category": cat, "status": "processed" if res["status"] == "imported" else res["status"],
                                "rows": res.get("rows")})
            except Exception as e:  # noqa: BLE001
                db.rollback()
                results.append({"filename": u.name, "category": cat, "status": "failed", "error": str(e)})
            continue
        if cat in ("image", "unknown"):
            results.append({"filename": u.name, "category": cat, "status": "skipped", "detail": a.get("detail")})
            continue
        path = u.path
        if cat in ("stats", "events") and d.get("mapping"):
            df, _ = read_tabular(path)
            df = apply_mapping(df, d["mapping"])
            path = path.with_name(path.stem + "_mapped.csv")
            df.to_csv(path, index=False)
        rec = ImportedFile(filename=u.name, stored_path=str(path), category=cat, file_format=file_format(u.path.name),
                           source=source, source_reliability=source_reliability, season=season,
                           meta={"origin": u.origin, **u.extra, **({"mapping": d["mapping"]} if d.get("mapping") else {})},
                           history=[{"at": datetime.utcnow().isoformat(), "action": "import", "category": cat}])
        db.add(rec)
        db.flush()
        try:
            if cat in ("stats", "events"):
                res = import_stats(db, rec, path, default_club=club, default_season=season, competition=competition)
            elif cat == "gps":
                res = import_gps(db, rec, path, u.path.name, player_name=player, club_name=club,
                                 session_type=session_type, session_date=sdate)
            elif cat == "video":
                va = VideoAsset(title=u.name, stored_path=str(path), season=season, status="stored_not_analyzed",
                                status_detail="Fichier stocké. Analyse automatique non exécutée (voir statut du moteur vidéo).",
                                meta=video_engine.probe(path))
                db.add(va)
                db.flush()
                rec.status, rec.meta = "not_analyzed", {**rec.meta, "video_id": va.id, **va.meta}
                res = {"video_id": va.id, "status": va.status}
            elif cat == "document":
                rec.status = "not_analyzed"
                rec.issues = [{"level": "warning", "message": "PDF stocké : l'extraction automatique de tableaux PDF n'est pas "
                                                             "prise en charge. Exportez les données en CSV/Excel."}]
                res = {"status": rec.status}
            else:
                rec.status = "failed"
                res = {"error": "Type de fichier non reconnu"}
        except Exception as e:  # noqa: BLE001 - surface the parser error to the user, keep the file record
            rec.status = "failed"
            rec.issues = [{"level": "error", "message": str(e)}]
            res = {"error": str(e)}
        rec.history = [*rec.history, {"at": datetime.utcnow().isoformat(), "action": "processed", "status": rec.status}]
        db.commit()
        results.append({"file_id": rec.id, "filename": u.name, "category": cat, "status": rec.status, **res})
    return ok({"results": results})


@app.get("/api/files")
def list_files(db: Session = Depends(get_db)):
    clubs = {c.id: c.name for c in db.scalars(select(Club))}
    files = list(db.scalars(select(ImportedFile).order_by(ImportedFile.uploaded_at.desc())))
    out = []
    for f in files:
        sess = list(db.scalars(select(GpsSession).where(GpsSession.source_file_id == f.id)))
        stat_clubs = {r for r in db.scalars(select(PlayerStat.club_id).where(PlayerStat.source_file_id == f.id)) if r}
        team_clubs = {r for r in db.scalars(select(TeamMatchStat.club_id).where(TeamMatchStat.source_file_id == f.id)) if r}
        cids = stat_clubs | team_clubs | {s.club_id for s in sess if s.club_id}
        out.append({"id": f.id, "filename": f.filename, "category": f.category, "format": f.file_format, "source": f.source,
                    "source_reliability": f.source_reliability, "uploaded_at": f.uploaded_at, "status": f.status,
                    "season": f.season or (f.meta or {}).get("season"), "clubs": sorted(clubs.get(c, "?") for c in cids),
                    "gps_sessions": [{"id": s.id, "player_id": s.player_id, "date": s.date, "type": s.session_type} for s in sess],
                    "meta": f.meta, "issues": f.issues, "history": f.history})
    tree: dict = {}
    for s in db.scalars(select(GpsSession)):
        club = clubs.get(s.club_id, "Sans club")
        season = _season_of(s.date)
        p = db.get(Player, s.player_id) if s.player_id else None
        node = tree.setdefault(club, {}).setdefault(season or "Saison inconnue", {}).setdefault(
            f"Match {s.match_id}" if s.match_id else (s.date.isoformat() if s.date else "Date inconnue"), {})
        node.setdefault(p.name if p else "Joueur non associé", []).append(
            {"session_id": s.id, "type": s.session_type, "file_id": s.source_file_id})
    return ok({"files": out, "tree": tree})


def _season_of(d):
    from .importers.common import season_from_date
    return season_from_date(d)


@app.delete("/api/files/{file_id}")
def delete_file(file_id: int, db: Session = Depends(get_db)):
    """Right to erasure: removes the file and every row derived from it."""
    f = db.get(ImportedFile, file_id)
    if not f:
        raise HTTPException(404, "Fichier inconnu")
    for s in db.scalars(select(GpsSession).where(GpsSession.source_file_id == file_id)):
        if s.series_path:
            Path(s.series_path).unlink(missing_ok=True)
    counts = {}
    for model in (GpsSession, PlayerStat, TeamMatchStat, Event):
        r = db.execute(delete(model).where(model.source_file_id == file_id))
        counts[model.__tablename__] = r.rowcount
    if f.stored_path:
        Path(f.stored_path).unlink(missing_ok=True)
    vid = (f.meta or {}).get("video_id")
    if vid and (va := db.get(VideoAsset, vid)) and va.stored_path == f.stored_path:
        for t in db.scalars(select(VideoTag).where(VideoTag.video_id == vid)):
            db.delete(t)
        db.delete(va)
        counts["video_assets"] = 1
    db.delete(f)
    db.commit()
    return {"deleted": file_id, "rows_removed": counts}


# ------------------------------------------------------------------ entities
@app.get("/api/seasons")
def seasons(db: Session = Depends(get_db)):
    return seasons_available(db)


@app.get("/api/clubs")
def clubs(db: Session = Depends(get_db)):
    out = []
    for c in db.scalars(select(Club).order_by(Club.name)):
        n_players = len(list(db.scalars(select(Player.id).where(Player.club_id == c.id))))
        out.append({"id": c.id, "name": c.name, "league": c.league, "country": c.country, "coach": c.coach, "players": n_players})
    return out


@app.get("/api/players")
def players(club_id: int | None = None, q: str | None = None, limit: int = 500, db: Session = Depends(get_db)):
    query = select(Player).order_by(Player.name)
    if club_id:
        query = query.where(Player.club_id == club_id)
    if q:
        query = query.where(Player.name.ilike(f"%{q}%") | Player.short_name.ilike(f"%{q}%"))
    names = {c.id: c.name for c in db.scalars(select(Club))}
    return [{"id": p.id, "name": p.name, "short_name": p.short_name, "club_id": p.club_id, "club": names.get(p.club_id), "position": p.position,
             "group": position_group(p.position), "age": _age(p), "nationality": p.nationality,
             "photo_url": p.photo_url, "photo_checked": p.photo_checked}
            for p in db.scalars(query.limit(max(1, min(limit, 20000))))]


@app.get("/api/matches")
def matches(club_id: int | None = None, db: Session = Depends(get_db)):
    q = select(Match).order_by(Match.date.desc())
    if club_id:
        q = q.where(or_(Match.home_club_id == club_id, Match.away_club_id == club_id))
    names = {c.id: c.name for c in db.scalars(select(Club))}
    return ok([{"id": m.id, "date": m.date, "season": m.season, "home": names.get(m.home_club_id),
                "away": names.get(m.away_club_id), "home_id": m.home_club_id, "away_id": m.away_club_id,
                "score": f"{m.home_goals}-{m.away_goals}" if m.home_goals is not None else None} for m in db.scalars(q)])


@app.get("/api/league-table")
def table(season: str | None = None, db: Session = Depends(get_db)):
    return league_table(db, season)


# ----------------------------------------------------------------- analyses
def _save(db: Session, kind: str, target: int | None, params: dict, result: dict):
    db.add(Analysis(kind=kind, target_id=target, params=params, result=clean(result),
                    confidence=(result.get("confidence") or {}).get("score")))
    db.commit()


@app.get("/api/clubs/{club_id}/analysis")
def club_report(club_id: int, season: str | None = None, db: Session = Depends(get_db)):
    try:
        res = club_analysis(db, club_id, season)
    except KeyError as e:
        raise HTTPException(404, str(e)) from e
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    _save(db, "club", club_id, {"season": season}, res)
    return ok(res)


@app.get("/api/players/{player_id}/analysis")
def player_report(player_id: int, season: str | None = None, min_minutes: float = 450, db: Session = Depends(get_db)):
    try:
        res = player_analysis(db, player_id, season, min_minutes)
    except KeyError as e:
        raise HTTPException(404, str(e)) from e
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    _save(db, "player", player_id, {"season": season, "min_minutes": min_minutes}, res)
    return ok(res)


@app.get("/api/compare/players")
def compare_players(ids: str, season: str | None = None, min_minutes: float = 450, db: Session = Depends(get_db)):
    pids = [int(x) for x in ids.split(",") if x.strip()]
    from .analytics.player import default_season
    season = season or default_season(db)
    profiles = build_profiles(db, season)
    out = []
    groups = {profiles.loc[p, "group"] for p in pids if p in profiles.index}
    group = groups.pop() if len(groups) == 1 else None
    keys = POSITION_PROFILE_METRICS.get(group or "MF")
    for pid in pids:
        if pid not in profiles.index:
            continue
        row = profiles.loc[pid]
        pool = comparison_pool(profiles, row["group"], min_minutes)
        out.append({"player_id": pid, "name": row["name"], "club": row["club"], "minutes": row["minutes"],
                    "group": row["group"], "metrics": metric_table(row, pool, keys)})
    return ok({"season": season, "group": group, "players": out,
               "note": None if group else "Postes différents : comparaison moins pertinente (percentiles calculés dans le groupe de chaque joueur)"})


@app.get("/api/metrics/player")
def player_metric_keys():
    return player_stat_keys()


class ScoutRequest(BaseModel):
    position_group: str | None = None
    age_min: int | None = None
    age_max: int | None = None
    league: str | None = None
    min_minutes: float = 900
    season: str | None = None
    weights: dict[str, float]
    min_top_speed_kmh: float | None = None
    exclude_club_id: int | None = None
    budget_eur: float | None = None


@app.post("/api/scouting")
def scouting(req: ScoutRequest, db: Session = Depends(get_db)):
    res = scout(db, position_group_=req.position_group, age_min=req.age_min, age_max=req.age_max, league=req.league,
                min_minutes=req.min_minutes, season=req.season, weights=req.weights,
                min_top_speed_kmh=req.min_top_speed_kmh, exclude_club_id=req.exclude_club_id)
    if req.budget_eur:
        res["notes"].insert(0, f"Budget indiqué ({req.budget_eur:,.0f} €) non appliqué : aucune source de valeur marchande "
                               "ou de salaire fiable n'est connectée.")
    _save(db, "scouting", None, req.model_dump(), res)
    return ok(res)


@app.get("/api/predict")
def predict(home: int, away: int, season: str | None = None, use_xg: bool = False, db: Session = Depends(get_db)):
    try:
        res = predict_match(db, home, away, season, use_xg)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    _save(db, "prediction", None, {"home": home, "away": away, "season": season, "use_xg": use_xg}, res)
    return ok(res)


@app.get("/api/fusion/player")
def fusion_player(player_id: int, match_id: int, db: Session = Depends(get_db)):
    try:
        return ok(fuse_player_match(db, player_id, match_id))
    except KeyError as e:
        raise HTTPException(404, str(e)) from e


@app.get("/api/fusion/club/{club_id}")
def fusion_club(club_id: int, db: Session = Depends(get_db)):
    return ok(fuse_club(db, club_id))


@app.get("/api/analyses")
def analyses(limit: int = 50, db: Session = Depends(get_db)):
    rows = db.scalars(select(Analysis).order_by(Analysis.created_at.desc()).limit(limit))
    return ok([{"id": a.id, "kind": a.kind, "target_id": a.target_id, "params": a.params, "confidence": a.confidence,
                "created_at": a.created_at, "title": (a.result.get("identity") or {}).get("name") or a.result.get("home")}
               for a in rows])


@app.get("/api/analyses/{analysis_id}")
def analysis_detail(analysis_id: int, db: Session = Depends(get_db)):
    a = db.get(Analysis, analysis_id)
    if not a:
        raise HTTPException(404, "Analyse inconnue")
    return ok(a.result)


# ---------------------------------------------------------------------- GPS
@app.get("/api/gps/thresholds")
def gps_thresholds():
    return DEFAULT_THRESHOLDS


@app.get("/api/gps/sessions")
def gps_sessions(player_id: int | None = None, club_id: int | None = None, db: Session = Depends(get_db)):
    q = select(GpsSession).order_by(GpsSession.date)
    if player_id:
        q = q.where(GpsSession.player_id == player_id)
    if club_id:
        q = q.where(GpsSession.club_id == club_id)
    return ok([{"id": s.id, "player_id": s.player_id, "date": s.date, "type": s.session_type, "vendor": s.vendor,
                "data_kind": s.data_kind, "match_id": s.match_id,
                "total_distance_m": (s.metrics or {}).get("total_distance_m"),
                "max_speed_kmh": (s.metrics or {}).get("max_speed_kmh")} for s in db.scalars(q)])


@app.get("/api/gps/sessions/{sid}")
def gps_session(sid: int, db: Session = Depends(get_db)):
    s = db.get(GpsSession, sid)
    if not s:
        raise HTTPException(404, "Session inconnue")
    series = load_series(s)
    return ok({"id": s.id, "player_id": s.player_id, "date": s.date, "type": s.session_type, "vendor": s.vendor,
               "device": s.device, "data_kind": s.data_kind, "sample_rate_hz": s.sample_rate_hz,
               "available_variables": s.available_variables, "metrics": s.metrics, "thresholds": s.thresholds,
               "kickoff_offsets": s.kickoff_offsets, "match_id": s.match_id,
               "display": downsample_for_display(series) if series is not None else None})


class SessionUpdate(BaseModel):
    player_id: int | None = None
    date: dt.date | None = None
    session_type: str | None = None
    match_id: int | None = None
    kickoff_offsets: dict[str, float] | None = None
    thresholds: dict | None = None


@app.put("/api/gps/sessions/{sid}")
def update_session(sid: int, upd: SessionUpdate, db: Session = Depends(get_db)):
    s = db.get(GpsSession, sid)
    if not s:
        raise HTTPException(404, "Session inconnue")
    for k in ("player_id", "date", "session_type", "match_id"):
        if getattr(upd, k) is not None:
            setattr(s, k, getattr(upd, k))
    if upd.player_id:
        s.club_id = db.get(Player, upd.player_id).club_id
    if upd.kickoff_offsets is not None or upd.thresholds is not None:
        try:
            recompute_session(s, upd.thresholds, upd.kickoff_offsets)
        except ValueError as e:
            if upd.thresholds is not None:
                raise HTTPException(422, str(e)) from e
            s.kickoff_offsets = upd.kickoff_offsets
    db.commit()
    return gps_session(sid, db)


# -------------------------------------------------------------------- video
class VideoLink(BaseModel):
    url: str
    title: str | None = None
    club_id: int | None = None
    player_id: int | None = None
    match_id: int | None = None
    season: str | None = None


@app.post("/api/videos/link")
def video_link(v: VideoLink, db: Session = Depends(get_db)):
    try:
        status, detail = video_engine.register_link(v.url)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    va = VideoAsset(title=v.title or v.url, url=v.url, club_id=v.club_id, player_id=v.player_id, match_id=v.match_id,
                    season=v.season, status=status, status_detail=detail)
    db.add(va)
    db.add(ImportedFile(filename=v.url, category="video", file_format="link", source="link", status="not_analyzed",
                        meta={"video_id": None}, history=[{"at": datetime.utcnow().isoformat(), "action": "link_registered"}]))
    db.commit()
    return ok({"id": va.id, "status": va.status, "detail": detail})


@app.get("/api/videos")
def videos(db: Session = Depends(get_db)):
    return ok([{"id": v.id, "title": v.title, "url": v.url, "status": v.status, "detail": v.status_detail,
                "club_id": v.club_id, "player_id": v.player_id, "match_id": v.match_id, "meta": v.meta,
                "tags": [{"id": t.id, "t": t.timestamp_s, "action": t.action_type, "description": t.description,
                          "player_id": t.player_id, "tactical_note": t.tactical_note, "importance": t.importance,
                          "confidence": t.confidence, "origin": t.origin}
                         for t in db.scalars(select(VideoTag).where(VideoTag.video_id == v.id).order_by(VideoTag.timestamp_s))]}
               for v in db.scalars(select(VideoAsset).order_by(VideoAsset.created_at.desc()))])


class VideoAssoc(BaseModel):
    club_id: int | None = None
    player_id: int | None = None
    match_id: int | None = None
    season: str | None = None
    kickoff_offsets: dict[str, float] | None = None


@app.put("/api/videos/{vid}")
def video_update(vid: int, a: VideoAssoc, db: Session = Depends(get_db)):
    v = db.get(VideoAsset, vid)
    if not v:
        raise HTTPException(404, "Vidéo inconnue")
    for k in ("club_id", "player_id", "match_id", "season"):
        if getattr(a, k) is not None:
            setattr(v, k, getattr(a, k))
    if a.kickoff_offsets is not None:
        v.meta = {**(v.meta or {}), "kickoff_offsets": a.kickoff_offsets}
    db.commit()
    return {"ok": True}


@app.post("/api/videos/{vid}/analyze")
def video_analyze(vid: int, db: Session = Depends(get_db)):
    v = db.get(VideoAsset, vid)
    if not v:
        raise HTTPException(404, "Vidéo inconnue")
    res = video_engine.analyze(v)
    v.status_detail = res["detail"]
    db.commit()
    return ok(res)


class TagIn(BaseModel):
    timestamp_s: float
    action_type: str
    description: str | None = None
    player_id: int | None = None
    tactical_note: str | None = None
    importance: int = 2


@app.post("/api/videos/{vid}/tags")
def add_tag(vid: int, t: TagIn, db: Session = Depends(get_db)):
    if not db.get(VideoAsset, vid):
        raise HTTPException(404, "Vidéo inconnue")
    tag = VideoTag(video_id=vid, origin="manual", confidence=1.0, **t.model_dump())
    db.add(tag)
    db.commit()
    return {"id": tag.id}


# ------------------------------------------------------------------ reports
@app.get("/api/reports/{kind}/{target_id}")
def export_report(kind: str, target_id: int, format: str = Query("pdf"), season: str | None = None,
                  db: Session = Depends(get_db)):
    if format not in EXPORTERS:
        raise HTTPException(400, f"Format non pris en charge : {format}")
    try:
        report = club_analysis(db, target_id, season) if kind == "club" else player_analysis(db, target_id, season)
    except (KeyError, ValueError) as e:
        raise HTTPException(422, str(e)) from e
    fn, mime = EXPORTERS[format]
    data = fn(clean(report))
    name = f"{kind}_{target_id}_{report.get('season') or 'all'}.{format}"
    return Response(data, media_type=mime, headers={"Content-Disposition": f'attachment; filename="{name}"'})


# --------------------------------------------------------------- connectors
CONNECTORS = [
    {"id": "statsbomb_open", "name": "StatsBomb Open Data", "access": "Gratuit (licence non commerciale, compétitions limitées)", "requires_key": False},
    {"id": "statsbomb", "name": "StatsBomb / Hudl API", "access": "Licence commerciale", "requires_key": True},
    {"id": "opta", "name": "Opta (Stats Perform)", "access": "Licence commerciale", "requires_key": True},
    {"id": "wyscout", "name": "Wyscout API", "access": "Abonnement", "requires_key": True},
    {"id": "skillcorner", "name": "SkillCorner (tracking)", "access": "Licence commerciale", "requires_key": True},
    {"id": "api_football", "name": "API-Football", "access": "Freemium avec quotas", "requires_key": True},
    {"id": "fbref", "name": "FBref", "access": "Pas d'API publique : import manuel des tableaux exportés (CSV)", "requires_key": False},
    {"id": "understat", "name": "Understat", "access": "Pas d'API officielle : vérifier les conditions d'utilisation", "requires_key": False},
    {"id": "transfermarkt", "name": "Transfermarkt", "access": "Pas d'API officielle : scraping interdit par les CGU", "requires_key": False},
    {"id": "sofascore", "name": "Sofascore", "access": "Pas d'API publique autorisée", "requires_key": False},
    {"id": "fotmob", "name": "FotMob", "access": "Pas d'API publique autorisée", "requires_key": False},
    {"id": "catapult", "name": "Catapult Connect API", "access": "Client Catapult + accès API", "requires_key": True},
    {"id": "statsports", "name": "STATSports API", "access": "Client STATSports + accès API", "requires_key": True},
]


@app.get("/api/connectors")
def connectors():
    return [{**c, "status": "configuré" if os.environ.get(f"FI_{c['id'].upper()}_KEY") else "non configuré",
             "implemented": False,
             "note": "Connecteur préparé, non implémenté : nécessite un contrat ou une clé, et la vérification des "
                     "droits d'usage. En attendant, importez les exports fichiers dans « Données »."} for c in CONNECTORS]


from .player_routes import router as player_router  # noqa: E402

app.include_router(player_router)

from .coding_routes import router as coding_router  # noqa: E402

app.include_router(coding_router)


# ---------------------------------------------------------------- production: serve the built frontend
STATIC_DIR = Path(os.environ.get("FI_STATIC_DIR", Path(__file__).resolve().parent.parent / "static"))
if (STATIC_DIR / "index.html").exists():
    @app.get("/{full_path:path}", include_in_schema=False)
    def spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(404, "Route inconnue")
        f = (STATIC_DIR / full_path).resolve()
        if full_path and f.is_file() and STATIC_DIR.resolve() in f.parents:
            return FileResponse(f)
        return FileResponse(STATIC_DIR / "index.html")


@app.on_event("startup")
def seed_demo_if_empty():
    """FI_SEED_DEMO=1: on an empty database, import the SYNTHETIC demo dataset in the background so a
    freshly deployed instance (or an ephemeral free-tier disk) always has something to show."""
    if os.environ.get("FI_SEED_DEMO") != "1":
        return
    import threading

    def run():
        from .db import SessionLocal
        with SessionLocal() as db:
            if db.query(Club).count():
                return
        from fastapi.testclient import TestClient

        from scripts.seed_demo import seed
        seed(TestClient(app, headers={"x-api-key": next((k for k, r in API_KEYS.items() if r == "admin"), "")}))
    threading.Thread(target=run, daemon=True).start()
