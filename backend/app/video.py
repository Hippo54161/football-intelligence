"""VIDEO INTELLIGENCE — ingestion, honest status tracking and manual timeline.

Automatic computer-vision analysis (player detection with YOLO, multi-object tracking,
ball detection, homography to pitch coordinates) is NOT implemented in this milestone.
The integration point is ``analyze()``: it checks the required runtime
(opencv-python, ultralytics, model weights) and refuses to pretend otherwise.
A link that has not been downloaded and processed is never reported as analysed.
"""
from __future__ import annotations

import importlib.util
import json
import shutil
import subprocess
from pathlib import Path
from urllib.parse import urlparse

from .models import VideoAsset

SUPPORTED = {".mp4", ".mov", ".mkv", ".webm"}


def cv_runtime() -> dict:
    return {
        "opencv": importlib.util.find_spec("cv2") is not None,
        "ultralytics_yolo": importlib.util.find_spec("ultralytics") is not None,
        "ffprobe": shutil.which("ffprobe") is not None,
        "yt_dlp": importlib.util.find_spec("yt_dlp") is not None,
    }


def probe(path: Path) -> dict:
    if not shutil.which("ffprobe"):
        return {"size_bytes": path.stat().st_size, "note": "ffprobe absent : durée et résolution non lues"}
    out = subprocess.run(["ffprobe", "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", str(path)],
                         capture_output=True, text=True, timeout=30)
    try:
        data = json.loads(out.stdout or "{}")
    except json.JSONDecodeError:
        return {"size_bytes": path.stat().st_size}
    v = next((s for s in data.get("streams", []) if s.get("codec_type") == "video"), {})
    return {"size_bytes": path.stat().st_size, "duration_s": float(data.get("format", {}).get("duration", 0) or 0),
            "width": v.get("width"), "height": v.get("height"), "codec": v.get("codec_name"),
            "fps": v.get("avg_frame_rate")}


def register_link(url: str) -> tuple[str, str]:
    p = urlparse(url)
    if p.scheme not in ("http", "https") or not p.netloc:
        raise ValueError("Lien invalide : seuls les liens http(s) sont acceptés")
    host = p.netloc.lower()
    if "youtu" in host:
        detail = ("Lien YouTube enregistré : non analysé automatiquement (le téléchargement est interdit par les conditions "
                  "de YouTube). Lecture et codage manuel des actions possibles dans l'onglet « Codage vidéo ».")
    else:
        detail = ("Lien enregistré mais NON analysé : aucune vidéo n'a été téléchargée. Importez directement le fichier "
                  "MP4/MOV/MKV/WebM ou un extrait pour l'analyser.")
    return "link_not_analyzed", detail


def analyze(asset: VideoAsset) -> dict:
    rt = cv_runtime()
    missing = [k for k in ("opencv", "ultralytics_yolo") if not rt[k]]
    if not asset.stored_path:
        return {"status": "refused", "detail": "Aucun fichier vidéo local : un lien seul ne peut pas être analysé."}
    if missing:
        return {"status": "engine_unavailable", "runtime": rt,
                "detail": "Moteur de vision par ordinateur non installé (" + ", ".join(missing) + "). Pour l'activer : "
                          "pip install opencv-python ultralytics, fournir des poids YOLO entraînés sur le football, "
                          "puis implémenter le suivi (ByteTrack) et la calibration du terrain. "
                          "En attendant, utilisez la chronologie manuelle."}
    return {"status": "engine_unavailable", "runtime": rt,
            "detail": "Bibliothèques présentes, mais le pipeline de détection/suivi n'est pas encore implémenté dans ce jalon."}


# --------------------------------------------------------------------------- clip library
EVENT_STAT_KEY = {"shot": "shots", "dribble": "dribbles_attempted", "tackle": "tackles", "interception": "interceptions",
                  "recovery": "recoveries", "duel": "duels", "aerial": "aerials", "pressure": "pressures",
                  "dispossessed": "losses", "clearance": "clearances", "block": "blocks", "carry": "progressive_carries"}
CLIP_TYPES = {"pass", "shot", "dribble", "tackle", "interception", "recovery", "duel", "aerial", "dispossessed",
              "carry", "block", "clearance", "error"}


def stat_key_for(event) -> str | None:
    flags = event.extra or {}
    if event.event_type == "pass":
        return "assists" if flags.get("assist") else "key_passes" if flags.get("key_pass") else None
    if event.event_type == "shot" and (event.outcome or "").lower() == "goal":
        return "goals"
    return EVENT_STAT_KEY.get(event.event_type)


def build_clips_from_events(db, asset: VideoAsset, player_id: int | None = None, before_s: float = 6, after_s: float = 4) -> dict:
    """Index a match video by event timestamps: clip = [event time - before, event time + after].

    This is SYNCHRONISATION, not computer vision: clips inherit the event provider's labels and are
    created with validated=None so an analyst confirms them. Requires the video to be linked to a
    match and the kick-off time of each half inside the video (``meta.kickoff_offsets``).
    """
    from sqlalchemy import select

    from .analytics.fusion import match_clock_to_recording
    from .models import Event, VideoTag

    offsets = (asset.meta or {}).get("kickoff_offsets") or {}
    if not asset.match_id:
        return {"created": 0, "status": "missing_match", "detail": "Associez d'abord la vidéo à un match."}
    if not offsets:
        return {"created": 0, "status": "missing_offsets",
                "detail": "Indiquez le temps vidéo du coup d'envoi de chaque mi-temps (ex. {\"1\": 42, \"2\": 3150})."}
    q = select(Event).where(Event.match_id == asset.match_id)
    if player_id:
        q = q.where(Event.player_id == player_id)
    existing = {t.event_id for t in db.scalars(select(VideoTag).where(VideoTag.video_id == asset.id)) if t.event_id}
    duration = (asset.meta or {}).get("duration_s")
    created = skipped = 0
    for e in db.scalars(q):
        if e.event_type not in CLIP_TYPES or e.id in existing:
            continue
        if e.event_type == "pass" and not (e.extra or {}).get("key_pass"):
            continue  # only decisive passes; the full pass list stays in the pass map
        t = match_clock_to_recording(e.period, e.minute, e.second, offsets)
        if t is None or (duration and t > duration):
            skipped += 1
            continue
        db.add(VideoTag(video_id=asset.id, timestamp_s=max(0.0, t - before_s), end_s=t + after_s, action_type=e.event_type,
                        description=f"{e.minute}'{e.second:02d} — {e.event_type}" + (f" ({e.outcome})" if e.outcome else ""),
                        player_id=e.player_id, match_id=e.match_id, event_id=e.id, stat_key=stat_key_for(e),
                        importance=3 if stat_key_for(e) in ("goals", "assists") else 2, confidence=0.8,
                        origin="event_sync", validated=None))
        created += 1
    return {"created": created, "skipped_out_of_video": skipped, "status": "ok",
            "detail": "Séquences créées par synchronisation des événements (précision ± 1-2 s). À valider manuellement."}
