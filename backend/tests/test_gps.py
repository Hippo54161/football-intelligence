"""GPS engine: reference series with hand-computable answers + every parser format."""
from datetime import datetime, timedelta

import numpy as np
import pandas as pd
import pytest

from app.analytics.fusion import match_clock_to_recording, recording_to_match_clock
from app.gps.load import acwr, detect_anomalies
from app.gps.metrics import compute_metrics
from app.gps.parsers import haversine_m, parse_gps_file

HZ = 10


def series(speeds_ms, hz=HZ):
    v = np.asarray(speeds_ms, dtype=float)
    return pd.DataFrame({"t": np.arange(len(v)) / hz, "speed": v})


def test_constant_speed_distance_and_zones():
    m = compute_metrics(series([5.0] * 1000))  # 5 m/s for 99.9 s
    assert m["total_distance_m"] == pytest.approx(499.5, abs=0.01)
    assert m["max_speed_kmh"] == pytest.approx(18.0)
    assert m["avg_speed_kmh"] == pytest.approx(18.0)
    # 18 km/h lies in Z3 (14.4-19.8): all distance there, zone sum == total.
    z = {x["zone"]: x["distance_m"] for x in m["speed_zones"]}
    assert z["Z3 course"] == pytest.approx(499.5, abs=0.01)
    assert sum(z.values()) == pytest.approx(m["total_distance_m"], abs=0.1)
    assert m["sprints"] == 0 and m["hsr_distance_m"] == 0


def test_single_sprint_detected_with_duration_and_distance():
    v = [4.0] * 200 + [8.0] * 30 + [4.0] * 200  # 3 s at 28.8 km/h
    m = compute_metrics(series(v))
    assert m["sprints"] == 1
    s = m["sprint_list"][0]
    assert s["duration_s"] == pytest.approx(3.0, abs=0.25)
    assert s["distance_m"] == pytest.approx(24.0, abs=2.5)
    assert m["max_speed_kmh"] == pytest.approx(28.8, abs=0.1)


def test_short_burst_is_not_a_sprint():
    v = [4.0] * 100 + [8.0] * 5 + [4.0] * 100  # 0.5 s above threshold < 1 s minimum
    assert compute_metrics(series(v))["sprints"] == 0


def test_acceleration_and_deceleration_from_speed():
    up = np.linspace(0, 6, 16)          # 4 m/s^2 over 1.5 s
    v = [0.0] * 50 + list(up) + [6.0] * 50 + list(up[::-1]) + [0.0] * 50
    m = compute_metrics(series(v))
    assert m["accelerations"] == 1
    assert m["decelerations"] == 1


def test_custom_thresholds_are_respected_and_reported():
    m = compute_metrics(series([6.0] * 300), {"sprint_kmh": 20.0, "hsr_kmh": 15.0})
    assert m["sprints"] == 1  # 21.6 km/h above custom 20 km/h
    assert m["thresholds"]["sprint_kmh"] == 20.0


def test_implausible_spike_removed():
    v = [5.0] * 100 + [30.0] + [5.0] * 100  # 108 km/h glitch
    m = compute_metrics(series(v))
    assert m["max_speed_kmh"] < 19
    assert any("non plausibles" in n for n in m["notes"])


def test_signal_gap_excluded():
    t = np.concatenate([np.arange(0, 10, 0.1), np.arange(60, 70, 0.1)])
    m = compute_metrics(pd.DataFrame({"t": t, "speed": 5.0}))
    assert m["total_distance_m"] == pytest.approx(5 * 9.9 * 2, abs=1)  # gap not counted as running


def test_speed_derived_from_positions():
    # 1 m/s due north for 100 s at 1 Hz
    lat = 45 + np.arange(101) / 110574.0
    m = compute_metrics(pd.DataFrame({"t": np.arange(101.0), "lat": lat, "lon": 5.0}))
    assert m["total_distance_m"] == pytest.approx(100, rel=0.02)


def test_haversine_one_degree_latitude():
    assert haversine_m(0, 0, 1, 0) == pytest.approx(111195, rel=1e-3)


def test_periods_from_kickoff_offsets():
    v = [5.0] * (HZ * 600)
    m = compute_metrics(series(v), kickoff_offsets={"1": 0, "2": 300})
    assert [p["label"] for p in m["periods"]] == ["Période 1", "Période 2"]
    assert m["periods"][0]["distance_m"] == pytest.approx(1500, abs=1)


def test_heart_rate_zones_and_no_hrv():
    df = series([3.0] * 600)
    df["hr"] = 150.0
    m = compute_metrics(df, {"hr_max": 200})
    assert m["heart_rate"]["mean_bpm"] == 150
    zone = next(z for z in m["heart_rate"]["zones"] if z["zone"].startswith("70"))
    assert zone["time_s"] == pytest.approx(59.9, abs=0.2)
    assert m["heart_rate"]["hrv"] is None


def test_acwr_constant_load_equals_one():
    start = datetime(2025, 1, 1).date()
    sessions = [{"date": start + timedelta(days=i), "load": 100.0} for i in range(40)]
    out = acwr(sessions)["daily"]
    assert out[-1]["acwr_rolling"] == pytest.approx(1.0)
    assert out[10]["acwr_rolling"] is None  # not enough chronic history


def test_anomaly_detected_against_personal_baseline():
    start = datetime(2025, 1, 1).date()
    rng = np.random.default_rng(0)
    ss = [{"id": i, "date": start + timedelta(days=7 * i), "session_type": "match",
           "metrics": {"total_distance_m": 10000 + rng.normal(0, 150)}} for i in range(10)]
    ss[-1]["metrics"]["total_distance_m"] = 13000
    an = detect_anomalies(ss)
    assert any(a["session_id"] == 9 and a["direction"] == "hausse" for a in an)


def test_clock_mapping_both_halves():
    offs = {"1": 600, "2": 4020}
    assert match_clock_to_recording(1, 10, 30, offs) == 600 + 630
    assert match_clock_to_recording(2, 50, 30, offs) == 4020 + 5 * 60 + 30
    assert match_clock_to_recording(1, 45 + 2, 0, offs) == 600 + 47 * 60  # stoppage time stays in period 1
    assert recording_to_match_clock(4020 + 330, offs) == (2, 50, 30)


# ------------------------------------------------------------------ parsers
def test_openfield_csv_with_metadata(tmp_path):
    t = np.arange(300) / 10
    body = pd.DataFrame({"Timestamp": 1_756_000_000 + t, "Velocity": 5.0, "Heart Rate": 140, "Player Load": np.arange(300) * 0.01})
    p = tmp_path / "export.csv"
    p.write_text('# OpenField Export : Reference time : 2025-08-16T15:00:00\n# Athlete: "Test Joueur"\n' + body.to_csv(index=False))
    parsed = parse_gps_file(p, p.name)
    assert parsed.vendor == "catapult" and parsed.data_kind == "timeseries"
    assert parsed.meta["Athlete"] == "Test Joueur"
    m = compute_metrics(parsed.series)
    assert m["total_distance_m"] == pytest.approx(149.5, abs=0.1)
    assert m["player_load"] == pytest.approx(2.99, abs=0.01)


def test_kmh_column_converted(tmp_path):
    p = tmp_path / "generic.csv"
    pd.DataFrame({"time": np.arange(100), "Speed (km/h)": 18.0}).to_csv(p, index=False)
    parsed = parse_gps_file(p, p.name)
    assert parsed.series["speed"].iloc[0] == pytest.approx(5.0)
    assert parsed.assumptions == []


def test_unitless_speed_infers_kmh_and_says_so(tmp_path):
    p = tmp_path / "generic.csv"
    pd.DataFrame({"time": np.arange(100), "speed": 18.0}).to_csv(p, index=False)
    parsed = parse_gps_file(p, p.name)
    assert parsed.series["speed"].iloc[0] == pytest.approx(5.0)
    assert any("HYPOTHÈSE" in a for a in parsed.assumptions)


def test_statsports_like_summary(tmp_path):
    p = tmp_path / "apex.csv"
    pd.DataFrame([{"Player Name": "A B", "Session Date": "16/08/2025", "Session Title": "Match", "Total Distance (m)": 10500,
                   "Max Speed (km/h)": 31.2, "HSR Distance (m)": 700, "Sprints": 12}]).to_csv(p, index=False)
    parsed = parse_gps_file(p, p.name)
    assert parsed.data_kind == "summary" and parsed.vendor == "statsports"
    r = parsed.summaries[0]
    assert r["total_distance"] == 10500 and r["max_speed_kmh"] == 31.2 and r["sprints"] == 12


def test_gpx_tcx_polar_demo_files(tmp_path):
    from scripts.generate_demo import _gpx_tcx_polar
    _gpx_tcx_polar(tmp_path, np.random.default_rng(1))
    gpx = parse_gps_file(tmp_path / "gps_run.gpx", "gps_run.gpx")
    tcx = parse_gps_file(tmp_path / "gps_run.tcx", "gps_run.tcx")
    pol = parse_gps_file(tmp_path / "gps_polar.csv", "gps_polar.csv")
    assert len(gpx.series) == len(tcx.series) == len(pol.series) == 900
    assert "hr" in gpx.series and "hr" in tcx.series and "hr" in pol.series
    assert pol.vendor == "polar"
    d_tcx = compute_metrics(tcx.series)["total_distance_m"]
    d_pol = compute_metrics(pol.series)["total_distance_m"]
    d_gpx = compute_metrics(gpx.series)["total_distance_m"]
    # same synthetic run: speed-based (Polar), odometer-derived (TCX) and position-derived (GPX) agree within 5 %
    assert d_tcx == pytest.approx(d_pol, rel=0.05)
    assert d_gpx == pytest.approx(d_pol, rel=0.05)
