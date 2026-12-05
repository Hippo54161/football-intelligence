"""Entity resolution for clubs, players and matches (case/accent-insensitive)."""
from __future__ import annotations

from datetime import date

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..models import Club, Match, Player
from ..stats_registry import norm


def find_club(db: Session, name: str | None) -> Club | None:
    if not name:
        return None
    key = norm(name)
    for c in db.scalars(select(Club)):
        if norm(c.name) == key:
            return c
    return None


def get_or_create_club(db: Session, name: str, **fields) -> Club:
    club = find_club(db, name)
    if club is None:
        club = Club(name=str(name).strip(), **{k: v for k, v in fields.items() if v})
        db.add(club)
        db.flush()
    else:
        for k, v in fields.items():
            if v and not getattr(club, k):
                setattr(club, k, v)
    return club


def find_player(db: Session, name: str, club_id: int | None = None) -> Player | None:
    key = norm(name)
    candidates = [p for p in db.scalars(select(Player)) if norm(p.name) == key]
    if club_id is not None:
        same = [p for p in candidates if p.club_id == club_id]
        if same:
            return same[0]
    return candidates[0] if len(candidates) == 1 else None


def get_or_create_player(db: Session, name: str, club_id: int | None, **fields) -> Player:
    player = find_player(db, name, club_id)
    if player is None:
        player = Player(name=str(name).strip(), club_id=club_id, **{k: v for k, v in fields.items() if v is not None})
        db.add(player)
        db.flush()
    else:
        if club_id and player.club_id != club_id:
            player.club_id = club_id  # latest import wins for current club
        for k, v in fields.items():
            if v is not None and getattr(player, k) in (None, ""):
                setattr(player, k, v)
    return player


def find_match(db: Session, d: date, club_a: int, club_b: int | None = None) -> Match | None:
    q = select(Match).where(Match.date == d).where(or_(Match.home_club_id == club_a, Match.away_club_id == club_a))
    for m in db.scalars(q):
        if club_b is None or club_b in (m.home_club_id, m.away_club_id):
            return m
    return None


def get_or_create_match(db: Session, d: date, club_id: int, opponent_id: int, venue: str | None,
                        season: str | None, competition: str | None) -> Match:
    m = find_match(db, d, club_id, opponent_id)
    if m is None:
        home, away = (opponent_id, club_id) if venue == "away" else (club_id, opponent_id)
        m = Match(date=d, home_club_id=home, away_club_id=away, season=season, competition=competition)
        db.add(m)
        db.flush()
    elif competition and m.competition and m.competition != competition and m.competition.startswith(competition):
        m.competition = competition   # an earlier import kept the round in the name ("R3 — Journée 9")
    return m


def parse_venue(v) -> str | None:
    if v is None:
        return None
    s = norm(str(v))
    if s in {"home", "h", "domicile", "dom", "d"}:
        return "home"
    if s in {"away", "a", "exterieur", "ext", "e"}:
        return "away"
    return None
