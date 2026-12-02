"""Shared helpers: reading tabular files, parsing numbers/dates, file-category detection."""
from __future__ import annotations

import io
import json
import re
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

from ..stats_registry import IDENTITY_ALIAS_INDEX, PLAYER_ALIAS_INDEX, TEAM_ALIAS_INDEX, norm

VIDEO_EXT = {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"}
GPS_NATIVE_EXT = {".gpx", ".tcx", ".fit"}
TABULAR_EXT = {".csv", ".txt", ".xlsx", ".xls", ".json", ".xml"}


def file_format(filename: str) -> str:
    return Path(filename).suffix.lower().lstrip(".") or "unknown"


def read_text(path: Path) -> str:
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "utf-16", "latin-1"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def split_metadata_lines(text: str) -> tuple[dict, str]:
    """Strip leading '#' comment lines (used by several GPS exports) into a metadata dict."""
    meta: dict[str, str] = {}
    lines = text.splitlines()
    i = 0
    while i < len(lines) and (lines[i].startswith("#") or not lines[i].strip()):
        line = lines[i].lstrip("#").strip()
        if ":" in line:
            k, v = line.split(":", 1)
            meta[k.strip().strip('"')] = v.strip().strip('"').strip(",")
        elif line:
            meta.setdefault("_header", line)
        i += 1
    return meta, "\n".join(lines[i:])


def sniff_sep(text: str) -> str:
    head = "\n".join(text.splitlines()[:5])
    counts = {s: head.count(s) for s in (",", ";", "\t", "|")}
    return max(counts, key=counts.get) if max(counts.values()) > 0 else ","


def read_tabular(path: Path) -> tuple[pd.DataFrame, dict]:
    """Read CSV / Excel / JSON / XML into a DataFrame plus any embedded metadata."""
    ext = path.suffix.lower()
    meta: dict = {}
    if ext in (".xlsx", ".xls"):
        df = pd.read_excel(path)
    elif ext == ".json":
        data = json.loads(read_text(path))
        if isinstance(data, dict):
            meta = {k: v for k, v in data.items() if not isinstance(v, list)}
            rows = next((v for v in data.values() if isinstance(v, list)), [])
        else:
            rows = data
        df = pd.json_normalize(rows)
    elif ext == ".xml":
        df = pd.read_xml(path)
    else:
        text = read_text(path)
        meta, body = split_metadata_lines(text)
        sep = sniff_sep(body)
        # Semicolon-separated files are usually European: comma decimals.
        decimal = "," if sep == ";" else "."
        df = pd.read_csv(io.StringIO(body), sep=sep, decimal=decimal, skipinitialspace=True)
    df.columns = [str(c).strip() for c in df.columns]
    df = df.dropna(how="all")
    return df, meta


_NUM_RE = re.compile(r"[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?")


def to_number(v) -> float | None:
    if v is None:
        return None
    if isinstance(v, (bool, np.bool_)):
        return float(v)
    if isinstance(v, (int, float, np.integer, np.floating)):
        return None if pd.isna(v) else float(v)
    s = str(v).strip().replace(" ", "").replace(" ", "")
    if not s or s.lower() in {"nan", "na", "n/a", "-", "--", "null", "none"}:
        return None
    s = s.rstrip("%")
    if s.count(",") == 1 and s.count(".") == 0:
        s = s.replace(",", ".")
    else:
        s = s.replace(",", "")
    return float(s) if _NUM_RE.fullmatch(s) else None


def parse_dates(series: pd.Series) -> pd.Series:
    """Parse a date column, detecting day-first formats (17/08/2025)."""
    s = series.astype(str).str.strip()
    iso = s.str.match(r"^\d{4}-\d{2}-\d{2}")
    if iso.all():
        out = pd.to_datetime(s.str[:10], errors="coerce", format="%Y-%m-%d")
    else:
        dayfirst = bool(s.str.match(r"^(1[3-9]|2\d|3[01])[/.-]").any()) or not s.str.match(r"^\d{1,2}[/.-](1[3-9]|2\d|3[01])").any()
        out = pd.to_datetime(s, errors="coerce", dayfirst=dayfirst)
    return pd.Series([d.date() if not pd.isna(d) else None for d in out], index=series.index, dtype=object)


def season_from_date(d: date | None) -> str | None:
    if d is None:
        return None
    return f"{d.year}-{d.year + 1}" if d.month >= 7 else f"{d.year - 1}-{d.year}"


def map_columns(columns: list[str], kind: str) -> tuple[dict[str, str], dict[str, str], list[str]]:
    """Return (identity_map, stat_map, unmapped) where maps are {source_col: canonical_key}.

    Statistic aliases are tried before identity aliases for 'min'-like ambiguities
    only where the identity index has no entry; first match wins per canonical key.
    """
    stat_index = PLAYER_ALIAS_INDEX if kind == "player" else TEAM_ALIAS_INDEX
    ident: dict[str, str] = {}
    stats: dict[str, str] = {}
    unmapped: list[str] = []
    used: set[str] = set()
    for c in columns:
        n = norm(c)
        if n in IDENTITY_ALIAS_INDEX and ("id:" + IDENTITY_ALIAS_INDEX[n]) not in used:
            ident[c] = IDENTITY_ALIAS_INDEX[n]
            used.add("id:" + ident[c])
        elif n in stat_index and stat_index[n] not in used:
            stats[c] = stat_index[n]
            used.add(stat_index[n])
        else:
            unmapped.append(c)
    return ident, stats, unmapped


GPS_MARKERS = {
    "speed", "velocity", "vitesse", "latitude", "longitude", "lat", "lon", "lng", "heartrate", "hrbpm",
    "playerload", "totaldistance", "hsrdistance", "sprintdistance", "distancem", "odometer",
    "maxspeed", "maximumvelocity", "speedkmh", "speedms", "distancepermin", "samplerate", "hmldistance",
    "totalplayerload", "velocitykmh", "velocityms", "distancesm", "distance", "averageheartrate",
    "sprints", "highspeedrunning", "maxheartrate", "acceleration", "decelerations",
}
EVENT_MARKERS = {"eventtype", "type", "action", "typeaction"}


def detect_category(filename: str, columns: list[str] | None = None, meta: dict | None = None) -> str:
    """Return 'video' | 'gps' | 'events' | 'stats' | 'document' | 'unknown'."""
    ext = Path(filename).suffix.lower()
    if ext in VIDEO_EXT:
        return "video"
    if ext in GPS_NATIVE_EXT:
        return "gps"
    if ext == ".pdf":
        return "document"
    if columns is None:
        return "unknown"
    # Ignore unit suffixes: "Total Distance (m)" -> "totaldistance".
    normed = {norm(re.sub(r"\(.*?\)|\[.*?\]", "", c)) for c in columns} | {norm(c) for c in columns}
    meta_text = norm(" ".join(f"{k}{v}" for k, v in (meta or {}).items()))
    if any(m in meta_text for m in ("openfield", "catapult", "statsports", "polar", "kinexon", "wimu", "playerdata")):
        return "gps"
    if len(normed & GPS_MARKERS) >= 2:
        return "gps"
    if normed & EVENT_MARKERS and ({"minute", "eventminute"} & normed):
        return "events"
    return "stats"
