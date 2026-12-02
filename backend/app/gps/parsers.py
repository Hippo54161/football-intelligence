"""GPS & tracking adapters. One adapter per format / vendor family, all returning a
``ParsedGps``: either a normalised time series or a vendor summary.

Normalised series columns (SI units): t [s from start], speed [m/s], lat, lon [deg],
x, y [m, local positioning systems], hr [bpm], acc [m/s^2], player_load [vendor AU, cumulative],
odometer [m, cumulative].

IMPORTANT: vendor exports change between software versions and club configurations.
These adapters target the commonly documented export layouts; every parse records
which columns were recognised and which unit assumptions were made, so a mismatch is
visible instead of silently wrong.
"""
from __future__ import annotations

import io
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

from ..importers.common import read_tabular, read_text, sniff_sep, split_metadata_lines, to_number
from ..stats_registry import norm


@dataclass
class ParsedGps:
    vendor: str
    data_kind: str  # timeseries | summary
    series: pd.DataFrame | None = None
    summaries: list[dict] = field(default_factory=list)  # one per player/session row
    meta: dict = field(default_factory=dict)
    assumptions: list[str] = field(default_factory=list)
    recognised: dict = field(default_factory=dict)


# ----------------------------------------------------------------- vendor id
VENDOR_PATTERNS = [
    ("catapult", ("openfield", "catapult", "velocityband", "totalplayerload")),
    ("statsports", ("statsports", "apex", "hmldistance", "highmetabolicloaddistance", "dynamicstressload", "hsrdistance")),
    ("polar", ("polar", "samplerate", "hrbpm")),
    ("playerdata", ("playerdata",)),
    ("wimu", ("wimu", "realtrack")),
    ("kinexon", ("kinexon", "kxn")),
    ("garmin", ("garmin",)),
]


def detect_vendor(filename: str, columns: list[str], meta: dict) -> str:
    hay = " ".join([norm(filename), *(norm(c) for c in columns), norm(" ".join(f"{k} {v}" for k, v in meta.items()))])
    for vendor, pats in VENDOR_PATTERNS:
        if any(p in hay for p in pats):
            return vendor
    return "generic"


# ---------------------------------------------------------------- time parse
def parse_time_column(s: pd.Series) -> tuple[np.ndarray, datetime | None, str]:
    """Return (seconds_from_start, absolute_start, description)."""
    num = pd.to_numeric(s, errors="coerce")
    if num.notna().mean() > 0.95:
        v = num.to_numpy(dtype=float)
        lo = np.nanmin(v)
        if np.nanmedian(v) > 1e11:  # epoch ms
            return (v - lo) / 1000.0, datetime.utcfromtimestamp(lo / 1000), "epoch_ms"
        if np.nanmedian(v) > 1e8:  # epoch s
            return v - lo, datetime.utcfromtimestamp(lo), "epoch_s"
        return v - lo, None, "seconds"
    st = s.astype(str).str.strip()
    if st.str.match(r"^\d{1,2}:\d{2}(:\d{2})?([.,]\d+)?$").mean() > 0.95:
        def hms(x: str) -> float:
            p = [float(q) for q in x.replace(",", ".").split(":")]
            return p[0] * 3600 + p[1] * 60 + p[2] if len(p) == 3 else p[0] * 60 + p[1]
        v = np.array([hms(x) for x in st])
        wraps = np.cumsum(np.diff(v, prepend=v[0]) < -43200)  # midnight wrap
        v = v + wraps * 86400
        return v - v[0], None, "clock"
    dt = pd.to_datetime(st, errors="coerce", utc=True, format="mixed")
    if dt.notna().mean() > 0.95:
        start = dt.min()
        return (dt - start).dt.total_seconds().to_numpy(), start.to_pydatetime().replace(tzinfo=None), "datetime"
    raise ValueError("Colonne temporelle non reconnue")


# ------------------------------------------------------------ column aliases
TS_ALIASES = {
    "t": ("timestamp", "time", "seconds", "temps", "elapsedtime", "datetime", "utc", "ts"),
    "speed": ("velocity", "speed", "vitesse", "speedms", "speedkmh", "velocityms", "velocitykmh", "instantspeed"),
    "lat": ("latitude", "lat"),
    "lon": ("longitude", "lon", "lng", "long"),
    "x": ("x", "xm", "posx", "positionx"),
    "y": ("y", "ym", "posy", "positiony"),
    "hr": ("heartrate", "hr", "hrbpm", "fc", "frequencecardiaque", "heartratebpm"),
    "acc": ("acceleration", "acc", "accel", "accelerationms2"),
    "player_load": ("playerload", "playerloadau"),
    "odometer": ("odometer", "cumulativedistance", "distancem", "distances", "distancesm", "distance"),
}
SUMMARY_ALIASES = {
    "player": ("playername", "player", "athlete", "athletename", "name", "joueur"),
    "date": ("sessiondate", "date", "day"),
    "session": ("sessiontitle", "session", "activity", "drilltitle", "periodname", "seance", "sessiontype"),
    "duration": ("duration", "totalduration", "durationmin", "totaltime", "duree"),
    "total_distance": ("totaldistance", "distance", "distancetotale", "totaldistancem"),
    "distance_per_min": ("distancepermin", "metersperminute", "mmin", "distancemin"),
    "max_speed": ("maxspeed", "maximumvelocity", "topspeed", "vmax", "maxvelocity"),
    "hsr_distance": ("hsrdistance", "highspeedrunning", "highspeedrunningdistance", "velocityband5totaldistance", "hsr"),
    "sprint_distance": ("sprintdistance", "velocityband6totaldistance", "distanceensprint"),
    "sprints": ("sprints", "numberofsprints", "sprintcount", "nbsprints"),
    "accelerations": ("accelerations", "accels", "accelerationefforts", "nbaccelerations"),
    "decelerations": ("decelerations", "decels", "decelerationefforts", "nbdecelerations"),
    "player_load": ("totalplayerload", "playerload", "playerloadtotal"),
    "hml_distance": ("hmldistance", "highmetabolicloaddistance"),
    "hr_max": ("heartratemax", "maxheartrate", "hrmax", "fcmax"),
    "hr_avg": ("heartrateavg", "averageheartrate", "hravg", "fcmoyenne"),
}


def _match_cols(columns: list[str], aliases: dict) -> dict[str, str]:
    """Match columns to aliases, ignoring unit suffixes such as '(km/h)'."""
    out: dict[str, str] = {}
    for c in columns:
        bare = norm(re.sub(r"\(.*?\)|\[.*?\]", "", c)) or norm(c)
        for key, als in aliases.items():
            if key not in out and (bare in als or norm(c) in als):
                out[key] = c
                break
    return out


def _unit_hint(colname: str) -> str:
    low = colname.lower().replace(" ", "")
    if "km/h" in low or "kmh" in low or "kph" in low:
        return "kmh"
    if "m/s" in low or "(ms)" in low or "ms-1" in low:
        return "ms"
    return ""


def _speed_to_ms(values: np.ndarray, colname: str, assumptions: list[str]) -> np.ndarray:
    hint = _unit_hint(colname)
    if hint == "kmh":
        return values / 3.6
    if hint == "ms":
        return values
    finite = values[np.isfinite(values)]
    if finite.size and np.nanpercentile(finite, 99) > 13:
        assumptions.append(f"Unité de '{colname}' non indiquée : valeurs > 13 => km/h supposés (HYPOTHÈSE)")
        return values / 3.6
    assumptions.append(f"Unité de '{colname}' non indiquée : m/s supposés (HYPOTHÈSE)")
    return values


# --------------------------------------------------------------- adapters
def parse_tabular_gps(path: Path, filename: str) -> ParsedGps:
    meta: dict = {}
    if path.suffix.lower() in (".csv", ".txt"):
        meta, body = split_metadata_lines(read_text(path))
        lines = body.splitlines()
        # Polar-style: a summary block, then a 'Sample rate,Time,...' table further down.
        idx = next((i for i, line in enumerate(lines) if norm(re.split(r"[,;\t]", line)[0]) == "samplerate"), None)
        if idx:
            head = pd.read_csv(io.StringIO("\n".join(lines[:idx])), sep=sniff_sep(lines[0]))
            if len(head):
                meta.update({str(k).strip(): str(v) for k, v in head.iloc[0].to_dict().items()})
            body = "\n".join(lines[idx:])
        sep = sniff_sep(body)
        df = pd.read_csv(io.StringIO(body), sep=sep, decimal="," if sep == ";" else ".", skipinitialspace=True)
        df.columns = [str(c).strip() for c in df.columns]
    else:
        df, meta = read_tabular(path)
    vendor = detect_vendor(filename, list(df.columns), meta)
    ts = _match_cols(list(df.columns), TS_ALIASES)
    has_signal = any(k in ts for k in ("speed", "lat", "x", "hr", "acc"))
    if "t" in ts and has_signal and len(df) > 20:
        return _build_series(df, ts, vendor, meta)
    summ = _match_cols(list(df.columns), SUMMARY_ALIASES)
    if not set(summ) - {"player", "date", "session"}:
        raise ValueError("Aucune variable GPS reconnue (vitesse, position, distance, fréquence cardiaque...)")
    return _build_summary(df, summ, vendor, meta)


def _build_series(df: pd.DataFrame, ts: dict, vendor: str, meta: dict) -> ParsedGps:
    assumptions: list[str] = []
    t, start, tdesc = parse_time_column(df[ts["t"]])
    out = pd.DataFrame({"t": t})
    if "speed" in ts:
        v = pd.to_numeric(df[ts["speed"]], errors="coerce").to_numpy(dtype=float)
        out["speed"] = _speed_to_ms(v, ts["speed"], assumptions)
    for k in ("lat", "lon", "x", "y", "hr", "acc", "player_load", "odometer"):
        if k in ts:
            out[k] = pd.to_numeric(df[ts[k]], errors="coerce").to_numpy(dtype=float)
    if "odometer" in out and _unit_hint(ts["odometer"]) == "" and "km" in ts["odometer"].lower():
        out["odometer"] *= 1000
    if "lat" in out and (out["lat"].abs() > 90).any():
        out = out.drop(columns=["lat", "lon"], errors="ignore")
        assumptions.append("Latitudes hors bornes : coordonnées ignorées")
    out = out.dropna(subset=["t"]).sort_values("t").drop_duplicates("t").reset_index(drop=True)
    if start is None:
        for k in ("Reference time", "Date", "Start time", "Session Date"):
            if k in meta:
                try:
                    start = pd.to_datetime(f"{meta[k]} {meta.get('Start time', '')}".strip()
                                           if k == "Date" else meta[k], dayfirst=True).to_pydatetime()
                    break
                except (ValueError, TypeError):
                    pass
    return ParsedGps(vendor=vendor, data_kind="timeseries", series=out,
                     meta={**meta, "time_format": tdesc, "start_time": start.isoformat() if start else None},
                     assumptions=assumptions, recognised=dict(ts))


def _build_summary(df: pd.DataFrame, summ: dict, vendor: str, meta: dict) -> ParsedGps:
    assumptions: set[str] = set()
    rows = []
    for _, r in df.iterrows():
        rec: dict = {}
        for key, col in summ.items():
            if key in ("player", "session", "date"):
                rec[key] = None if pd.isna(r[col]) else str(r[col]).strip()
            else:
                rec[key] = to_number(r[col])
        if rec.get("max_speed") is not None:
            ms = rec.pop("max_speed")
            hint = _unit_hint(summ["max_speed"])
            if hint == "kmh" or (hint == "" and ms > 13):
                rec["max_speed_kmh"] = ms
            else:
                rec["max_speed_kmh"] = ms * 3.6
            if hint == "":
                assumptions.add("Unité de vitesse max. non indiquée : déduite de l'ordre de grandeur (HYPOTHÈSE)")
        if rec.get("total_distance") is not None and "km" in summ["total_distance"].lower() and rec["total_distance"] < 30:
            rec["total_distance"] *= 1000
        if rec.get("duration") is not None and rec["duration"] > 400:
            assumptions.add("Durée > 400 : secondes supposées, converties en minutes (HYPOTHÈSE)")
            rec["duration"] /= 60
        rows.append(rec)
    return ParsedGps(vendor=vendor, data_kind="summary", summaries=rows, meta=meta,
                     assumptions=sorted(assumptions), recognised=dict(summ))


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def parse_gpx(path: Path) -> ParsedGps:
    root = ET.fromstring(read_text(path).encode())
    creator = root.attrib.get("creator", "")
    rows = []
    for el in root.iter():
        if _local(el.tag) != "trkpt":
            continue
        rec = {"lat": float(el.attrib["lat"]), "lon": float(el.attrib["lon"])}
        for ch in el.iter():
            name = _local(ch.tag).lower()
            if name == "time":
                rec["time"] = ch.text
            elif name == "hr":
                rec["hr"] = float(ch.text)
            elif name == "speed":
                rec["speed"] = float(ch.text)
        rows.append(rec)
    if not rows:
        raise ValueError("GPX sans points de trace")
    df = pd.DataFrame(rows)
    t, start, _ = parse_time_column(df["time"])
    out = pd.DataFrame({"t": t, "lat": df["lat"], "lon": df["lon"]})
    for k in ("hr", "speed"):
        if k in df:
            out[k] = df[k].astype(float)
    out = out.sort_values("t").drop_duplicates("t").reset_index(drop=True)
    return ParsedGps(vendor=detect_vendor(path.name, [], {"creator": creator}), data_kind="timeseries", series=out,
                     meta={"creator": creator, "start_time": start.isoformat() if start else None},
                     recognised={k: k for k in out.columns})


def parse_tcx(path: Path) -> ParsedGps:
    root = ET.fromstring(read_text(path).encode())
    creator = ""
    rows = []
    for el in root.iter():
        name = _local(el.tag)
        if name == "Creator":
            creator = " ".join((x.text or "") for x in el.iter() if _local(x.tag) == "Name").strip()
        if name != "Trackpoint":
            continue
        rec: dict = {}
        for ch in el.iter():
            n = _local(ch.tag)
            if n == "Time":
                rec["time"] = ch.text
            elif n == "LatitudeDegrees":
                rec["lat"] = float(ch.text)
            elif n == "LongitudeDegrees":
                rec["lon"] = float(ch.text)
            elif n == "DistanceMeters":
                rec["odometer"] = float(ch.text)
            elif n == "Value" and "hr" not in rec:
                rec["hr"] = float(ch.text)
            elif n == "Speed":
                rec["speed"] = float(ch.text)
        rows.append(rec)
    if not rows:
        raise ValueError("TCX sans Trackpoint")
    df = pd.DataFrame(rows)
    t, start, _ = parse_time_column(df["time"])
    out = pd.DataFrame({"t": t})
    for k in ("lat", "lon", "odometer", "hr", "speed"):
        if k in df:
            out[k] = df[k].astype(float)
    out = out.sort_values("t").drop_duplicates("t").reset_index(drop=True)
    return ParsedGps(vendor=detect_vendor(path.name, [], {"creator": creator}), data_kind="timeseries", series=out,
                     meta={"creator": creator, "start_time": start.isoformat() if start else None},
                     recognised={k: k for k in out.columns})


def parse_fit(path: Path) -> ParsedGps:
    from fitparse import FitFile

    ff = FitFile(str(path))
    rows = []
    for msg in ff.get_messages("record"):
        v = {d.name: d.value for d in msg}
        rows.append({
            "time": v.get("timestamp"),
            "lat": v["position_lat"] * 180 / 2**31 if v.get("position_lat") is not None else np.nan,
            "lon": v["position_long"] * 180 / 2**31 if v.get("position_long") is not None else np.nan,
            "speed": v.get("enhanced_speed", v.get("speed")),
            "hr": v.get("heart_rate"),
            "odometer": v.get("distance"),
        })
    manufacturer = ""
    for msg in ff.get_messages("file_id"):
        manufacturer = str(msg.get_value("manufacturer") or "")
    if not rows:
        raise ValueError("FIT sans enregistrements 'record'")
    df = pd.DataFrame(rows).dropna(subset=["time"])
    start = pd.to_datetime(df["time"]).min()
    out = pd.DataFrame({"t": (pd.to_datetime(df["time"]) - start).dt.total_seconds().to_numpy()})
    for k in ("lat", "lon", "speed", "hr", "odometer"):
        col = pd.to_numeric(df[k], errors="coerce")
        if col.notna().any():
            out[k] = col.to_numpy()
    out = out.sort_values("t").drop_duplicates("t").reset_index(drop=True)
    return ParsedGps(vendor=manufacturer.lower() or "fit", data_kind="timeseries", series=out,
                     meta={"manufacturer": manufacturer, "start_time": start.isoformat()},
                     recognised={k: k for k in out.columns})


def parse_gps_file(path: Path, filename: str) -> ParsedGps:
    ext = Path(filename).suffix.lower()
    if ext == ".gpx":
        return parse_gpx(path)
    if ext == ".tcx":
        return parse_tcx(path)
    if ext == ".fit":
        return parse_fit(path)
    if ext in (".csv", ".txt", ".xlsx", ".xls", ".json", ".xml"):
        return parse_tabular_gps(path, filename)
    raise ValueError(f"Format GPS non pris en charge : {ext}")


def haversine_m(lat1, lon1, lat2, lon2):
    r = 6371008.8
    p1, p2 = np.radians(lat1), np.radians(lat2)
    dp, dl = p2 - p1, np.radians(lon2) - np.radians(lon1)
    a = np.sin(dp / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(dl / 2) ** 2
    return 2 * r * np.arcsin(np.sqrt(a))
