"""STATISTICAL DATA IMPORT: player / team / event files -> canonical database rows.

Pipeline: read -> recognise columns -> detect granularity -> validate -> normalise -> store.
Inconsistent values are never silently "fixed": the offending field is dropped
from that row and the problem is recorded in the file's issue list.
"""
from __future__ import annotations

import json

from pathlib import Path

import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Event, ImportedFile, PlayerStat, TeamMatchStat
from ..stats_registry import PLAYER_BY_KEY, TEAM_BY_KEY, norm
from .common import map_columns, parse_dates, read_tabular, season_from_date, to_number
from .entities import (find_player, get_or_create_club, get_or_create_match, get_or_create_player,
                       parse_venue)

# (part, whole): part must not exceed whole.
PLAYER_RULES = [
    ("shots_on_target", "shots"), ("goals", "shots"), ("passes_completed", "passes_attempted"),
    ("dribbles_completed", "dribbles_attempted"), ("duels_won", "duels"), ("aerials_won", "aerials"),
    ("tackles_won", "tackles"), ("crosses_completed", "crosses_attempted"), ("npxg", "xg"),
    ("penalty_goals", "goals"),
]
TEAM_RULES = [("sot_for", "shots_for"), ("passes_completed", "passes_attempted"), ("duels_won", "duels"),
              ("aerials_won", "aerials"), ("set_piece_goals", "goals_for"),
              ("set_piece_goals_against", "goals_against")]


def detect_kind(ident: dict[str, str]) -> str | None:
    keys = set(ident.values())
    if {"event_type", "minute"} <= keys:
        return "events"
    if "player" in keys:
        return "player"
    if "club" in keys:
        return "team"
    return None


def _col(ident: dict[str, str], key: str) -> str | None:
    return next((c for c, k in ident.items() if k == key), None)


def _val(row, col):
    if col is None:
        return None
    v = row[col]
    if v is None or (isinstance(v, float) and pd.isna(v)):
        return None
    s = str(v).strip()
    return s or None


def validate_stats(stats: dict, rules, *, granularity: str, row_no: int, team: bool = False) -> list[dict]:
    issues = []
    for k, v in list(stats.items()):
        if v < 0:
            issues.append({"row": row_no, "level": "error", "field": k, "message": f"Valeur négative ({v})"})
            stats.pop(k)
    for part, whole in rules:
        if part in stats and whole in stats and stats[part] > stats[whole] + 1e-9:
            issues.append({"row": row_no, "level": "error", "field": part,
                           "message": f"{part}={stats[part]} > {whole}={stats[whole]} : valeur écartée"})
            stats.pop(part)
    if not team and granularity == "match" and "minutes" in stats and stats["minutes"] > 130:
        issues.append({"row": row_no, "level": "error", "field": "minutes",
                       "message": f"{stats['minutes']} minutes sur un match : valeur écartée"})
        stats.pop("minutes")
    if not team and stats.get("shots") == 0 and stats.get("xg", 0) > 0:
        issues.append({"row": row_no, "level": "error", "field": "xg",
                       "message": f"xG={stats['xg']} sans aucun tir : valeur écartée"})
        stats.pop("xg")
        stats.pop("npxg", None)
    if "xg" in stats and "shots" in stats and stats["shots"] > 0 and stats["xg"] / stats["shots"] > 0.9:
        issues.append({"row": row_no, "level": "warning", "field": "xg",
                       "message": "xG par tir > 0.9 : valeur atypique, à vérifier"})
    if team and "possession" in stats and not 0 <= stats["possession"] <= 100:
        issues.append({"row": row_no, "level": "error", "field": "possession", "message": "Possession hors 0-100"})
        stats.pop("possession")
    return issues


def preview(path: Path) -> dict:
    """Column recognition and validation preview, without writing anything."""
    df, meta = read_tabular(path)
    ident, _, _ = map_columns(list(df.columns), "player")
    kind = detect_kind(ident)
    ident, stat_map, unmapped = map_columns(list(df.columns), "team" if kind == "team" else "player")
    defs = TEAM_BY_KEY if kind == "team" else PLAYER_BY_KEY
    return {
        "kind": kind,
        "rows": int(len(df)),
        "identity_columns": ident,
        "stat_columns": {c: {"key": k, "label": defs[k].label} for c, k in stat_map.items()},
        "unmapped_columns": unmapped,
        "sample": df.head(5).astype(str).to_dict(orient="records"),
        "metadata": meta,
    }


def import_stats(db: Session, rec: ImportedFile, path: Path, *, default_club: str | None = None,
                 default_season: str | None = None, competition: str | None = None) -> dict:
    df, meta = read_tabular(path)
    ident, _, _ = map_columns(list(df.columns), "player")
    kind = detect_kind(ident)
    if kind is None:
        rec.status = "failed"
        rec.issues = [{"row": None, "level": "error", "field": None,
                       "message": "Impossible d'identifier une colonne joueur ou club. "
                                  "Précisez le club concerné ou renommez la colonne (ex. 'Player', 'Team')."}]
        return {"kind": None, "imported": 0, "issues": rec.issues}
    if kind == "events":
        return import_events(db, rec, df, ident, default_club=default_club, default_season=default_season,
                             competition=competition)
    ident, stat_map, unmapped = map_columns(list(df.columns), "team" if kind == "team" else "player")
    if not stat_map:
        rec.status = "failed"
        rec.issues = [{"row": None, "level": "error", "field": None,
                       "message": "Aucune colonne statistique reconnue. S'il s'agit d'un export GPS, réimportez-le "
                                  "en forçant la catégorie 'gps'. Colonnes : " + ", ".join(map(str, df.columns[:15]))}]
        return {"kind": kind, "imported": 0, "issues": rec.issues, "unmapped_columns": unmapped}
    dates = parse_dates(df[_col(ident, "date")]) if _col(ident, "date") else None
    issues: list[dict] = []
    imported = 0
    for idx, (_, row) in enumerate(df.iterrows()):
        row_no = idx + 2  # spreadsheet row (header = 1)
        d = dates.iloc[idx] if dates is not None else None
        stats = {k: n for c, k in stat_map.items() if (n := to_number(row[c])) is not None}
        club_name = _val(row, _col(ident, "club")) or default_club
        season = _val(row, _col(ident, "season")) or default_season or season_from_date(d)
        comp = _val(row, _col(ident, "competition")) or competition
        if kind == "player":
            ok = _import_player_row(db, rec, row, ident, stats, d, club_name, season, comp, row_no, issues)
        else:
            ok = _import_team_row(db, rec, row, ident, stats, d, club_name, season, comp, row_no, issues)
        imported += int(ok)
    if kind == "player":
        _refresh_positions(db, rec.id)
    n_err = sum(1 for i in issues if i["level"] == "error")
    rec.status = "failed" if imported == 0 else ("partial" if n_err else "processed")
    rec.issues = issues
    rec.meta = {**(rec.meta or {}), "kind": kind, "rows": int(len(df)), "imported_rows": imported,
                "column_mapping": {**ident, **stat_map}, "unmapped_columns": unmapped, "file_metadata": meta}
    return {"kind": kind, "imported": imported, "rows": int(len(df)), "issues": issues,
            "unmapped_columns": unmapped, "column_mapping": {**ident, **stat_map}}


def _import_player_row(db, rec, row, ident, stats, d, club_name, season, comp, row_no, issues) -> bool:
    name = _val(row, _col(ident, "player"))
    if not name:
        issues.append({"row": row_no, "level": "error", "field": "player", "message": "Nom de joueur manquant"})
        return False
    granularity = "match" if d else "season"
    if granularity == "season" and _col(ident, "matches") and (m := to_number(row[_col(ident, "matches")])):
        stats.setdefault("appearances", m)
    issues += validate_stats(stats, PLAYER_RULES, granularity=granularity, row_no=row_no)
    club = get_or_create_club(db, club_name, league=comp) if club_name else None
    if club is None:
        issues.append({"row": row_no, "level": "warning", "field": "club",
                       "message": "Club inconnu : joueur importé sans club"})
    if club and (coach := _val(row, _col(ident, "coach"))):
        club.coach = coach
    height = to_number(_val(row, _col(ident, "height")))
    weight = to_number(_val(row, _col(ident, "weight")))
    shirt = to_number(_val(row, _col(ident, "shirt_number")))
    age = to_number(_val(row, _col(ident, "age")))
    birth = parse_dates(pd.Series([_val(row, _col(ident, "birth_date"))])).iloc[0] if _col(ident, "birth_date") else None
    player = get_or_create_player(
        db, name, club.id if club else None,
        position=_val(row, _col(ident, "position")), secondary_positions=_val(row, _col(ident, "secondary_positions")),
        nationality=_val(row, _col(ident, "nationality")), foot=_val(row, _col(ident, "foot")),
        height_cm=height, age=int(age) if age else None, birth_date=birth, weight_kg=weight,
        shirt_number=int(shirt) if shirt else None, photo_url=_val(row, _col(ident, "photo")),
    )
    venue = parse_venue(_val(row, _col(ident, "venue")))
    opponent = _val(row, _col(ident, "opponent"))
    match_id = None
    if d and club and opponent:
        opp = get_or_create_club(db, opponent)
        m = get_or_create_match(db, d, club.id, opp.id, venue, season, comp)
        _set_match_stage(m, _val(row, _col(ident, "stage")))
        match_id = m.id
    q = select(PlayerStat).where(PlayerStat.player_id == player.id, PlayerStat.granularity == granularity)
    q = q.where(PlayerStat.date == d) if d else q.where(PlayerStat.season == season)
    existing = db.scalars(q).first()
    if existing:
        issues.append({"row": row_no, "level": "warning", "field": None,
                       "message": f"Ligne déjà importée pour {name} : remplacée par cette version"})
        line = existing
    else:
        line = PlayerStat(player_id=player.id)
        db.add(line)
    line.club_id = club.id if club else None
    line.match_id, line.season, line.competition = match_id, season, comp
    line.granularity, line.date, line.opponent, line.venue = granularity, d, opponent, venue
    line.stats, line.source_file_id = stats, rec.id
    line.position = _val(row, _col(ident, "position")) if granularity == "match" else None
    if club:
        _extend_history(player, club.name, d or season)
    return True


def _set_match_stage(match, stage) -> None:
    """Matchday / round ('Journée 9', '2e tour') goes on the match, never into the competition name."""
    if stage and not match.stage:
        match.stage = str(stage).strip()


def _refresh_positions(db: Session, file_id: int) -> None:
    """Main position = most frequent position in match lines; others become secondary positions."""
    from collections import Counter

    from ..models import Player
    db.flush()
    pids = {r.player_id for r in db.scalars(select(PlayerStat).where(PlayerStat.source_file_id == file_id))}
    for pid in pids:
        cnt = Counter(p for p in db.scalars(select(PlayerStat.position).where(PlayerStat.player_id == pid)) if p)
        if not cnt:
            continue
        player = db.get(Player, pid)
        ranked = [p for p, _ in cnt.most_common()]
        player.position = ranked[0]
        if len(ranked) > 1:
            player.secondary_positions = ", ".join(ranked[1:])


def _extend_history(player, club_name: str, when) -> None:
    """Club history built ONLY from imported lines (never from outside knowledge)."""
    hist = list(player.club_history or [])
    w = str(when) if when else None
    if hist and hist[-1]["club"] == club_name:
        if w and (hist[-1].get("to") or "") < w:
            hist[-1] = {**hist[-1], "to": w}
        if w and (not hist[-1].get("from") or hist[-1]["from"] > w):
            hist[-1] = {**hist[-1], "from": w}
    else:
        hist.append({"club": club_name, "from": w, "to": w})
    player.club_history = hist


EVENT_EXTRA = {
    "end_x": ("endx", "passendx", "tox", "xend", "endlocationx", "x2"),
    "end_y": ("endy", "passendy", "toy", "yend", "endlocationy", "y2"),
    "xg": ("xg", "shotxg", "expectedgoals", "statsbombxg"),
    "body_part": ("bodypart", "partieducorps", "shotbodypart"),
    "situation": ("situation", "playpattern", "phasedejeu"),
    "assist": ("assist", "goalassist", "passedecisive"),
    "key_pass": ("keypass", "shotassist", "passecle"),
    "extra_json": ("extra", "extrajson"),
}


def _truthy(v) -> bool:
    if v is None:
        return False
    if str(v).strip().lower() in ("true", "yes", "oui", "vrai", "x"):
        return True
    n = to_number(v)
    return bool(n) and n > 0


def _extra(row, extra_cols) -> dict | None:
    out = {k: True for k in ("assist", "key_pass") if k in extra_cols and _truthy(_val(row, extra_cols[k]))}
    raw = _val(row, extra_cols.get("extra_json")) if "extra_json" in extra_cols else None
    if raw:
        try:
            more = json.loads(raw)
            if isinstance(more, dict):
                out.update(more)
        except (ValueError, TypeError):
            pass
    return out or None


def _event_extra_cols(columns) -> dict[str, str]:
    out = {}
    for c in columns:
        n = norm(c)
        for k, als in EVENT_EXTRA.items():
            if k not in out and n in als:
                out[k] = c
    return out


def _import_team_row(db, rec, row, ident, stats, d, club_name, season, comp, row_no, issues) -> bool:
    opponent = _val(row, _col(ident, "opponent"))
    if not (club_name and opponent and d):
        issues.append({"row": row_no, "level": "error", "field": None,
                       "message": "Ligne équipe ignorée : club, adversaire et date sont requis"})
        return False
    issues += validate_stats(stats, TEAM_RULES, granularity="match", row_no=row_no, team=True)
    venue = parse_venue(_val(row, _col(ident, "venue")))
    if venue is None:
        issues.append({"row": row_no, "level": "warning", "field": "venue",
                       "message": "Lieu du match absent : HYPOTHÈSE domicile retenue"})
        venue = "home"
    club = get_or_create_club(db, club_name, league=comp)
    if coach := _val(row, _col(ident, "coach")):
        club.coach = coach
    opp = get_or_create_club(db, opponent, league=comp)
    match = get_or_create_match(db, d, club.id, opp.id, venue, season, comp)
    _set_match_stage(match, _val(row, _col(ident, "stage")))
    gf, ga = stats.get("goals_for"), stats.get("goals_against")
    is_home = match.home_club_id == club.id
    for attr, val in (("home_goals", gf if is_home else ga), ("away_goals", ga if is_home else gf)):
        if val is None:
            continue
        cur = getattr(match, attr)
        if cur is not None and cur != int(val):
            issues.append({"row": row_no, "level": "error", "field": attr,
                           "message": f"Score incohérent avec une autre source ({cur} vs {int(val)})"})
        else:
            setattr(match, attr, int(val))
    existing = db.scalars(select(TeamMatchStat).where(TeamMatchStat.club_id == club.id,
                                                      TeamMatchStat.match_id == match.id)).first()
    line = existing or TeamMatchStat(club_id=club.id, match_id=match.id)
    if not existing:
        db.add(line)
    line.stats, line.formation, line.source_file_id = stats, _val(row, _col(ident, "formation")), rec.id
    return True


def import_events(db: Session, rec: ImportedFile, df: pd.DataFrame, ident: dict, *, default_club=None,
                  default_season=None, competition=None) -> dict:
    issues: list[dict] = []
    imported = 0
    extra_cols = _event_extra_cols(df.columns)
    dates = parse_dates(df[_col(ident, "date")]) if _col(ident, "date") else None
    cache: dict = {}

    def memo(key, fn):
        if key not in cache:
            cache[key] = fn()
        return cache[key]

    for idx, (_, row) in enumerate(df.iterrows()):
        row_no = idx + 2
        club_name = _val(row, _col(ident, "club")) or default_club
        club = memo(("club", club_name), lambda: get_or_create_club(db, club_name)) if club_name else None
        match_id = rec.match_id
        d = dates.iloc[idx] if dates is not None else None
        opp = _val(row, _col(ident, "opponent"))
        if match_id is None and d and club and opp:
            match_id = memo(("match", d, club.id, opp), lambda: get_or_create_match(
                db, d, club.id, get_or_create_club(db, opp).id, parse_venue(_val(row, _col(ident, "venue"))),
                default_season or season_from_date(d), competition).id)
        minute = to_number(_val(row, _col(ident, "minute")))
        etype = _val(row, _col(ident, "event_type"))
        if minute is None or not etype:
            issues.append({"row": row_no, "level": "error", "field": None, "message": "Minute ou type d'action manquant"})
            continue
        pname = _val(row, _col(ident, "player"))
        cid = club.id if club else None
        player = memo(("p", pname, cid), lambda: find_player(db, pname, cid) or get_or_create_player(db, pname, cid)) if pname else None
        rname = _val(row, _col(ident, "recipient"))
        recipient = memo(("r", rname, cid), lambda: find_player(db, rname, cid)) if rname else None
        period = to_number(_val(row, _col(ident, "period")))
        db.add(Event(match_id=match_id, club_id=club.id if club else None, player_id=player.id if player else None,
                     recipient_id=recipient.id if recipient else None,
                     period=int(period) if period else (1 if minute < 45 else 2), minute=int(minute),
                     second=int(to_number(_val(row, _col(ident, "second"))) or 0), event_type=etype.lower(),
                     outcome=_val(row, _col(ident, "outcome")), x=to_number(_val(row, _col(ident, "x"))),
                     y=to_number(_val(row, _col(ident, "y"))),
                     end_x=to_number(_val(row, extra_cols.get("end_x"))), end_y=to_number(_val(row, extra_cols.get("end_y"))),
                     xg=to_number(_val(row, extra_cols.get("xg"))), body_part=_val(row, extra_cols.get("body_part")),
                     situation=_val(row, extra_cols.get("situation")),
                     extra=_extra(row, extra_cols),
                     source_file_id=rec.id))
        imported += 1
    rec.status = "failed" if imported == 0 else ("partial" if issues else "processed")
    rec.issues = issues
    rec.meta = {**(rec.meta or {}), "kind": "events", "rows": int(len(df)), "imported_rows": imported,
                "column_mapping": {**ident, **{v: k for k, v in extra_cols.items()}}}
    return {"kind": "events", "imported": imported, "rows": int(len(df)), "issues": issues}
