"""Physical metrics from a normalised GPS / LPS time series.

All thresholds are configurable (per club / per vendor convention). Defaults follow
commonly used football bands; they are NOT universal and every result carries the
thresholds that produced it.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .parsers import haversine_m

DEFAULT_THRESHOLDS = {
    # Speed zone lower bounds in km/h: Z1 walk, Z2 jog, Z3 run, Z4 high-speed running, Z5 sprint.
    "speed_zones_kmh": [0.0, 7.2, 14.4, 19.8, 25.2],
    "hsr_kmh": 19.8,
    "sprint_kmh": 25.2,
    "sprint_min_duration_s": 1.0,
    "acc_ms2": 3.0,
    "dec_ms2": -3.0,
    "acc_min_duration_s": 0.5,
    "max_plausible_speed_kmh": 40.0,
    "max_gap_s": 5.0,          # longer gaps are treated as signal loss, not running
    "rhie_max_recovery_s": 21.0,  # repeated high-intensity effort bout definition
    "rhie_min_efforts": 3,
    "hr_zones_pct": [50, 60, 70, 80, 90],
    "hr_max": None,            # if None: maximum measured in the session (flagged)
    "block_minutes": 15,
}
ZONE_NAMES = ["Z1 marche", "Z2 trot", "Z3 course", "Z4 haute intensité", "Z5 sprint"]


def merged_thresholds(overrides: dict | None) -> dict:
    th = dict(DEFAULT_THRESHOLDS)
    th.update({k: v for k, v in (overrides or {}).items() if v is not None})
    return th


def _runs(mask: np.ndarray) -> list[tuple[int, int]]:
    """Contiguous True runs as (start_idx, end_idx_inclusive)."""
    if mask.size == 0:
        return []
    m = np.concatenate([[False], mask, [False]]).astype(int)
    d = np.diff(m)
    starts = np.where(d == 1)[0]
    ends = np.where(d == -1)[0] - 1
    return list(zip(starts.tolist(), ends.tolist()))


def prepare_series(df: pd.DataFrame, th: dict) -> tuple[pd.DataFrame, list[str]]:
    """Derive speed when missing, remove implausible values, light smoothing."""
    notes: list[str] = []
    s = df.copy().sort_values("t").reset_index(drop=True)
    t = s["t"].to_numpy(dtype=float)
    if "speed" not in s or s["speed"].isna().all():
        if {"lat", "lon"} <= set(s.columns) and s["lat"].notna().sum() > 2:
            d = haversine_m(s["lat"].shift().to_numpy(), s["lon"].shift().to_numpy(), s["lat"].to_numpy(), s["lon"].to_numpy())
            dt = np.diff(t, prepend=np.nan)
            s["speed"] = d / dt
            notes.append("Vitesse dérivée des positions GPS (distance/temps) : sensible au bruit de positionnement")
        elif {"x", "y"} <= set(s.columns):
            d = np.hypot(s["x"].diff(), s["y"].diff())
            s["speed"] = d / s["t"].diff()
            notes.append("Vitesse dérivée des positions locales (x, y)")
        elif "odometer" in s:
            s["speed"] = s["odometer"].diff() / s["t"].diff()
            notes.append("Vitesse dérivée de la distance cumulée")
        else:
            return s, ["Aucune vitesse ni position : métriques de course indisponibles"]
    v = s["speed"].to_numpy(dtype=float, copy=True)
    vmax = th["max_plausible_speed_kmh"] / 3.6
    bad = (v > vmax) | (v < 0)
    if bad.any():
        notes.append(f"{int(bad.sum())} échantillons de vitesse non plausibles (> {th['max_plausible_speed_kmh']} km/h) "
                     "retirés puis interpolés")
        v[bad] = np.nan
    v = pd.Series(v).interpolate(limit_direction="both").to_numpy()
    fs = 1.0 / np.median(np.diff(t)) if len(t) > 1 else 1.0
    if fs >= 5:  # median filter ~0.5 s against GNSS spikes, only for high-rate data
        win = int(max(3, round(fs * 0.5)) // 2 * 2 + 1)
        v = pd.Series(v).rolling(win, center=True, min_periods=1).median().to_numpy()
    s["speed"] = v
    return s, notes


def compute_metrics(series: pd.DataFrame, thresholds: dict | None = None,
                    kickoff_offsets: dict | None = None) -> dict:
    th = merged_thresholds(thresholds)
    s, notes = prepare_series(series, th)
    t = s["t"].to_numpy(dtype=float)
    n = len(t)
    if n < 2:
        return {"error": "Série trop courte", "notes": notes}
    dt_fwd = np.diff(t, append=t[-1])
    gap = dt_fwd > th["max_gap_s"]
    if gap.any():
        notes.append(f"{int(gap.sum())} interruption(s) de signal > {th['max_gap_s']} s exclue(s) des calculs")
    dt_eff = np.where(gap, 0.0, dt_fwd)
    fs = 1.0 / float(np.median(np.diff(t)))
    duration = float(t[-1] - t[0])
    active = float(dt_eff.sum())
    m: dict = {
        "sample_rate_hz": round(fs, 2),
        "duration_min": round(duration / 60, 2),
        "recorded_min": round(active / 60, 2),
        "thresholds": th,
        "notes": notes,
    }
    if "speed" not in s:
        m["available"] = False
    else:
        v = s["speed"].to_numpy(dtype=float)
        step = v * dt_eff
        total = float(step.sum())
        kmh = v * 3.6
        m.update({
            "total_distance_m": round(total, 1),
            "distance_per_min": round(total / (active / 60), 1) if active else None,
            "avg_speed_kmh": round(total / active * 3.6, 2) if active else None,
            "max_speed_kmh": round(float(np.nanmax(kmh)), 2),
        })
        edges = list(th["speed_zones_kmh"]) + [np.inf]
        zones = []
        for i, name in enumerate(ZONE_NAMES[: len(edges) - 1]):
            mask = (kmh >= edges[i]) & (kmh < edges[i + 1])
            zones.append({"zone": name, "from_kmh": edges[i], "to_kmh": None if np.isinf(edges[i + 1]) else edges[i + 1],
                          "distance_m": round(float(step[mask].sum()), 1), "time_s": round(float(dt_eff[mask].sum()), 1)})
        m["speed_zones"] = zones
        m["low_intensity_distance_m"] = round(sum(z["distance_m"] for z in zones[:2]), 1)
        m["moderate_intensity_distance_m"] = zones[2]["distance_m"] if len(zones) > 2 else None
        m["hsr_distance_m"] = round(float(step[kmh >= th["hsr_kmh"]].sum()), 1)
        m["sprint_distance_m"] = round(float(step[kmh >= th["sprint_kmh"]].sum()), 1)

        # Sprints: contiguous runs above the sprint threshold lasting at least min duration.
        sprints = []
        for a, b in _runs(kmh >= th["sprint_kmh"]):
            dur = float(t[b] - t[a] + dt_eff[b])
            if dur >= th["sprint_min_duration_s"]:
                sprints.append({"start_s": round(float(t[a]), 2), "duration_s": round(dur, 2),
                                "distance_m": round(float(step[a:b + 1].sum()), 1),
                                "max_speed_kmh": round(float(kmh[a:b + 1].max()), 2)})
        m["sprints"] = len(sprints)
        m["sprint_list"] = sprints
        m["sprint_mean_duration_s"] = round(float(np.mean([x["duration_s"] for x in sprints])), 2) if sprints else None
        hsr_efforts = [r for r in _runs(kmh >= th["hsr_kmh"]) if t[r[1]] - t[r[0]] + dt_eff[r[1]] >= th["sprint_min_duration_s"]]
        m["hsr_efforts"] = len(hsr_efforts)

        # Accelerations: vendor channel if present, else derivative of the smoothed speed.
        if "acc" in s and s["acc"].notna().mean() > 0.9:
            acc = s["acc"].to_numpy(dtype=float)
            m["acc_source"] = "canal accélération du fabricant"
        else:
            win = int(max(1, round(fs * 0.5)))
            vs = pd.Series(v).rolling(win, center=True, min_periods=1).mean().to_numpy()
            acc = np.gradient(vs, t)
            m["acc_source"] = "dérivée de la vitesse lissée (0,5 s)"
        efforts = []
        for kind, mask in (("acc", acc >= th["acc_ms2"]), ("dec", acc <= th["dec_ms2"])):
            for a, b in _runs(mask):
                dur = float(t[b] - t[a] + dt_eff[b])
                if dur >= th["acc_min_duration_s"]:
                    seg = acc[a:b + 1]
                    efforts.append({"type": kind, "start_s": round(float(t[a]), 2), "duration_s": round(dur, 2),
                                    "peak_ms2": round(float(seg.max() if kind == "acc" else seg.min()), 2)})
        accs = [e for e in efforts if e["type"] == "acc"]
        decs = [e for e in efforts if e["type"] == "dec"]
        m["accelerations"] = len(accs)
        m["decelerations"] = len(decs)
        m["acc_mean_peak_ms2"] = round(float(np.mean([e["peak_ms2"] for e in accs])), 2) if accs else None
        m["dec_mean_peak_ms2"] = round(float(np.mean([e["peak_ms2"] for e in decs])), 2) if decs else None

        # Repeated high-intensity efforts (bouts of >= N sprints/acc/dec with short recovery).
        hi = sorted([x["start_s"] for x in sprints] + [e["start_s"] for e in efforts])
        bouts, cur = 0, 1
        for prev, nxt in zip(hi, hi[1:]):
            if nxt - prev <= th["rhie_max_recovery_s"]:
                cur += 1
            else:
                bouts += cur >= th["rhie_min_efforts"]
                cur = 1
        bouts += cur >= th["rhie_min_efforts"] if hi else 0
        m["rhie_bouts"] = int(bouts)
        m["high_intensity_efforts"] = len(hi)

        # Distance by period: real halves if kick-off offsets are known, else fixed blocks.
        blocks = []
        if kickoff_offsets and "1" in kickoff_offsets:
            starts = sorted((int(k), float(v)) for k, v in kickoff_offsets.items())
            for i, (period, start) in enumerate(starts):
                end = starts[i + 1][1] if i + 1 < len(starts) else t[-1] + 1
                mask = (t >= start) & (t < end)
                blocks.append({"label": f"Période {period}", "distance_m": round(float(step[mask].sum()), 1),
                               "minutes": round(float(dt_eff[mask].sum()) / 60, 1)})
            m["period_basis"] = "mi-temps (horodatage du coup d'envoi fourni)"
        else:
            size = th["block_minutes"] * 60
            for i in range(int(np.ceil((t[-1] - t[0] + 1e-9) / size))):
                mask = (t - t[0] >= i * size) & (t - t[0] < (i + 1) * size)
                blocks.append({"label": f"{i * th['block_minutes']}-{(i + 1) * th['block_minutes']} min",
                               "distance_m": round(float(step[mask].sum()), 1),
                               "minutes": round(float(dt_eff[mask].sum()) / 60, 1)})
            m["period_basis"] = f"blocs de {th['block_minutes']} min depuis le début de l'enregistrement"
        m["periods"] = blocks

    if "player_load" in s and s["player_load"].notna().any():
        pl = s["player_load"].dropna().to_numpy()
        m["player_load"] = round(float(pl[-1] - pl[0]) if np.all(np.diff(pl) >= -1e-9) else float(pl.sum()), 1)
        m["player_load_per_min"] = round(m["player_load"] / (active / 60), 2) if active else None
    else:
        m["player_load"] = None
        m["player_load_note"] = "PlayerLoad indisponible : nécessite le canal accéléromètre du fabricant"

    if "hr" in s and s["hr"].notna().mean() > 0.5:
        hr = s["hr"].to_numpy(dtype=float)
        ok = np.isfinite(hr) & (hr > 30) & (hr < 230)
        hr_max_ref = th["hr_max"] or float(np.nanmax(hr[ok]))
        zones_hr = []
        edges = list(th["hr_zones_pct"]) + [101]
        for i in range(len(edges) - 1):
            lo, hi_ = edges[i] / 100 * hr_max_ref, edges[i + 1] / 100 * hr_max_ref
            mask = ok & (hr >= lo) & (hr < hi_)
            zones_hr.append({"zone": f"{edges[i]}-{min(edges[i + 1], 100)}% FCmax", "time_s": round(float(dt_eff[mask].sum()), 1)})
        m["heart_rate"] = {
            "mean_bpm": round(float(np.nanmean(hr[ok])), 1),
            "max_measured_bpm": round(float(np.nanmax(hr[ok])), 1),
            "hr_max_reference_bpm": round(hr_max_ref, 1),
            "hr_max_reference_source": "configurée" if th["hr_max"] else "max. mesurée dans la séance (sous-estime souvent la FCmax réelle)",
            "zones": zones_hr,
            "hrv": None,
            "hrv_note": "Variabilité cardiaque non calculable : nécessite les intervalles R-R, absents de ce fichier",
        }
    else:
        m["heart_rate"] = None
    return m


def downsample_for_display(series: pd.DataFrame, max_points: int = 1500) -> dict:
    """Speed curve + track in local metres, downsampled for the frontend."""
    s = series.sort_values("t")
    step = max(1, len(s) // max_points)
    d = s.iloc[::step]
    out: dict = {"t": d["t"].round(2).tolist()}
    if "speed" in d:
        out["speed_kmh"] = (d["speed"] * 3.6).round(2).fillna(0).tolist()
    if "hr" in d:
        out["hr"] = d["hr"].round(0).where(d["hr"].notna(), None).tolist()
    if {"lat", "lon"} <= set(d.columns) and d["lat"].notna().any():
        lat0, lon0 = float(d["lat"].mean()), float(d["lon"].mean())
        out["track_x"] = ((d["lon"] - lon0) * 111320 * np.cos(np.radians(lat0))).round(2).fillna(0).tolist()
        out["track_y"] = ((d["lat"] - lat0) * 110540).round(2).fillna(0).tolist()
    elif {"x", "y"} <= set(d.columns):
        out["track_x"], out["track_y"] = d["x"].round(2).tolist(), d["y"].round(2).tolist()
    return out
