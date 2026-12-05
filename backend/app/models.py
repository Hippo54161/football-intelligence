"""ORM models.

Hierarchy kept by the Data Center: CLUB -> SEASON -> MATCH -> PLAYER -> SESSION -> FILES.
Statistics are stored as JSON dicts keyed by the canonical keys of
``stats_registry`` so that new providers never require a migration.
"""
from __future__ import annotations

from datetime import date, datetime

from sqlalchemy import JSON, Boolean, Date, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base


def _now() -> datetime:
    return datetime.utcnow()


class Club(Base):
    __tablename__ = "clubs"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(200), unique=True, index=True)
    country: Mapped[str | None] = mapped_column(String(100))
    league: Mapped[str | None] = mapped_column(String(200))
    coach: Mapped[str | None] = mapped_column(String(200))
    players: Mapped[list["Player"]] = relationship(back_populates="club")


class Player(Base):
    __tablename__ = "players"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(200), index=True)
    club_id: Mapped[int | None] = mapped_column(ForeignKey("clubs.id"), index=True)
    position: Mapped[str | None] = mapped_column(String(50))
    secondary_positions: Mapped[str | None] = mapped_column(String(100))
    birth_date: Mapped[date | None] = mapped_column(Date)
    age: Mapped[int | None] = mapped_column(Integer)
    nationality: Mapped[str | None] = mapped_column(String(100))
    foot: Mapped[str | None] = mapped_column(String(20))
    height_cm: Mapped[float | None] = mapped_column(Float)
    weight_kg: Mapped[float | None] = mapped_column(Float)
    shirt_number: Mapped[int | None] = mapped_column(Integer)
    short_name: Mapped[str | None] = mapped_column(String(100))  # usual name from the provider (e.g. 'Lionel Messi')
    photo_url: Mapped[str | None] = mapped_column(String(500))
    photo_credit: Mapped[str | None] = mapped_column(String(400))   # author + licence, shown next to the photo
    photo_page: Mapped[str | None] = mapped_column(String(500))     # file page on Wikimedia Commons
    photo_checked: Mapped[str | None] = mapped_column(String(40))   # ISO date of the last free-photo lookup
    wikidata_id: Mapped[str | None] = mapped_column(String(20))      # identity matched on Wikidata (source of birth date / height / foot when not imported)
    club_history: Mapped[list | None] = mapped_column(JSON)  # [{"club","from","to"}], only from imported data
    club: Mapped[Club | None] = relationship(back_populates="players")


class Match(Base):
    __tablename__ = "matches"
    id: Mapped[int] = mapped_column(primary_key=True)
    date: Mapped[date] = mapped_column(Date, index=True)
    season: Mapped[str | None] = mapped_column(String(20), index=True)
    competition: Mapped[str | None] = mapped_column(String(200))
    stage: Mapped[str | None] = mapped_column(String(60))   # phase of the competition (group stage, final…), from the provider
    home_club_id: Mapped[int] = mapped_column(ForeignKey("clubs.id"))
    away_club_id: Mapped[int] = mapped_column(ForeignKey("clubs.id"))
    home_goals: Mapped[int | None] = mapped_column(Integer)
    away_goals: Mapped[int | None] = mapped_column(Integer)
    home_club: Mapped[Club] = relationship(foreign_keys=[home_club_id])
    away_club: Mapped[Club] = relationship(foreign_keys=[away_club_id])


class ImportedFile(Base):
    __tablename__ = "imported_files"
    id: Mapped[int] = mapped_column(primary_key=True)
    filename: Mapped[str] = mapped_column(String(300))
    stored_path: Mapped[str | None] = mapped_column(String(500))
    category: Mapped[str] = mapped_column(String(20))  # stats | gps | video | events
    file_format: Mapped[str] = mapped_column(String(20))
    source: Mapped[str] = mapped_column(String(100), default="user_upload")
    source_reliability: Mapped[str] = mapped_column(String(20), default="user")  # provider | user | synthetic | unknown
    uploaded_at: Mapped[datetime] = mapped_column(DateTime, default=_now)
    club_id: Mapped[int | None] = mapped_column(ForeignKey("clubs.id"))
    player_id: Mapped[int | None] = mapped_column(ForeignKey("players.id"))
    match_id: Mapped[int | None] = mapped_column(ForeignKey("matches.id"))
    season: Mapped[str | None] = mapped_column(String(20))
    meta: Mapped[dict] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(30), default="pending")  # pending | processed | partial | failed | not_analyzed
    issues: Mapped[list] = mapped_column(JSON, default=list)
    history: Mapped[list] = mapped_column(JSON, default=list)


class PlayerStat(Base):
    """A player statistic line: one match (granularity='match') or a season total."""

    __tablename__ = "player_stats"
    id: Mapped[int] = mapped_column(primary_key=True)
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"), index=True)
    club_id: Mapped[int | None] = mapped_column(ForeignKey("clubs.id"), index=True)
    match_id: Mapped[int | None] = mapped_column(ForeignKey("matches.id"), index=True)
    season: Mapped[str | None] = mapped_column(String(20), index=True)
    competition: Mapped[str | None] = mapped_column(String(200))
    granularity: Mapped[str] = mapped_column(String(10), default="match")
    date: Mapped[date | None] = mapped_column(Date)
    opponent: Mapped[str | None] = mapped_column(String(200))
    venue: Mapped[str | None] = mapped_column(String(10))  # home | away
    position: Mapped[str | None] = mapped_column(String(20))  # position played in that match, if provided
    stats: Mapped[dict] = mapped_column(JSON, default=dict)
    source_file_id: Mapped[int | None] = mapped_column(ForeignKey("imported_files.id"))


class TeamMatchStat(Base):
    __tablename__ = "team_match_stats"
    id: Mapped[int] = mapped_column(primary_key=True)
    club_id: Mapped[int] = mapped_column(ForeignKey("clubs.id"), index=True)
    match_id: Mapped[int] = mapped_column(ForeignKey("matches.id"), index=True)
    formation: Mapped[str | None] = mapped_column(String(20))
    stats: Mapped[dict] = mapped_column(JSON, default=dict)
    source_file_id: Mapped[int | None] = mapped_column(ForeignKey("imported_files.id"))


class Event(Base):
    """Event-level data (passes, shots, ...) with match clock and pitch location."""

    __tablename__ = "events"
    id: Mapped[int] = mapped_column(primary_key=True)
    match_id: Mapped[int | None] = mapped_column(ForeignKey("matches.id"), index=True)
    club_id: Mapped[int | None] = mapped_column(ForeignKey("clubs.id"), index=True)
    player_id: Mapped[int | None] = mapped_column(ForeignKey("players.id"), index=True)
    recipient_id: Mapped[int | None] = mapped_column(ForeignKey("players.id"))
    period: Mapped[int] = mapped_column(Integer, default=1)
    minute: Mapped[int] = mapped_column(Integer)
    second: Mapped[int] = mapped_column(Integer, default=0)
    event_type: Mapped[str] = mapped_column(String(50))
    outcome: Mapped[str | None] = mapped_column(String(50))
    x: Mapped[float | None] = mapped_column(Float)  # 0-100, attacking left->right
    y: Mapped[float | None] = mapped_column(Float)  # 0-100
    end_x: Mapped[float | None] = mapped_column(Float)
    end_y: Mapped[float | None] = mapped_column(Float)
    xg: Mapped[float | None] = mapped_column(Float)          # provider xG of a shot, only if supplied
    body_part: Mapped[str | None] = mapped_column(String(20))
    situation: Mapped[str | None] = mapped_column(String(30))  # open_play | set_piece | counter | penalty ...
    extra: Mapped[dict | None] = mapped_column(JSON)          # flags: assist, key_pass, through_ball ...
    source_file_id: Mapped[int | None] = mapped_column(ForeignKey("imported_files.id"))


class GpsSession(Base):
    __tablename__ = "gps_sessions"
    id: Mapped[int] = mapped_column(primary_key=True)
    player_id: Mapped[int | None] = mapped_column(ForeignKey("players.id"), index=True)
    club_id: Mapped[int | None] = mapped_column(ForeignKey("clubs.id"), index=True)
    match_id: Mapped[int | None] = mapped_column(ForeignKey("matches.id"))
    date: Mapped[date | None] = mapped_column(Date, index=True)
    session_type: Mapped[str] = mapped_column(String(20), default="unknown")  # match | training | unknown
    vendor: Mapped[str] = mapped_column(String(50))
    device: Mapped[str | None] = mapped_column(String(100))
    data_kind: Mapped[str] = mapped_column(String(20))  # timeseries | summary
    sample_rate_hz: Mapped[float | None] = mapped_column(Float)
    duration_s: Mapped[float | None] = mapped_column(Float)
    start_time: Mapped[datetime | None] = mapped_column(DateTime)
    thresholds: Mapped[dict] = mapped_column(JSON, default=dict)
    metrics: Mapped[dict] = mapped_column(JSON, default=dict)
    available_variables: Mapped[list] = mapped_column(JSON, default=list)
    series_path: Mapped[str | None] = mapped_column(String(500))
    kickoff_offsets: Mapped[dict] = mapped_column(JSON, default=dict)  # {"1": seconds, "2": seconds}
    source_file_id: Mapped[int | None] = mapped_column(ForeignKey("imported_files.id"))


class VideoAsset(Base):
    __tablename__ = "video_assets"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(300))
    url: Mapped[str | None] = mapped_column(Text)
    stored_path: Mapped[str | None] = mapped_column(String(500))
    club_id: Mapped[int | None] = mapped_column(ForeignKey("clubs.id"))
    player_id: Mapped[int | None] = mapped_column(ForeignKey("players.id"))
    match_id: Mapped[int | None] = mapped_column(ForeignKey("matches.id"))
    season: Mapped[str | None] = mapped_column(String(20))
    status: Mapped[str] = mapped_column(String(30), default="not_analyzed")
    status_detail: Mapped[str | None] = mapped_column(Text)
    meta: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)


class VideoTag(Base):
    """A timeline entry. Manual tags are 'observed'; CV output would be 'calculated'."""

    __tablename__ = "video_tags"
    id: Mapped[int] = mapped_column(primary_key=True)
    video_id: Mapped[int] = mapped_column(ForeignKey("video_assets.id"), index=True)
    timestamp_s: Mapped[float] = mapped_column(Float)
    action_type: Mapped[str] = mapped_column(String(50))
    description: Mapped[str | None] = mapped_column(Text)
    player_id: Mapped[int | None] = mapped_column(ForeignKey("players.id"))
    tactical_note: Mapped[str | None] = mapped_column(Text)
    importance: Mapped[int] = mapped_column(Integer, default=2)  # 1-3
    confidence: Mapped[float] = mapped_column(Float, default=1.0)
    origin: Mapped[str] = mapped_column(String(20), default="manual")  # manual | event_sync | cv
    match_id: Mapped[int | None] = mapped_column(ForeignKey("matches.id"))
    event_id: Mapped[int | None] = mapped_column(ForeignKey("events.id"))
    end_s: Mapped[float | None] = mapped_column(Float)
    stat_key: Mapped[str | None] = mapped_column(String(50))
    validated: Mapped[bool | None] = mapped_column(Boolean)  # None = not reviewed


class Analysis(Base):
    __tablename__ = "analyses"
    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(String(30))  # club | player | fusion | prediction | scouting
    target_id: Mapped[int | None] = mapped_column(Integer)
    params: Mapped[dict] = mapped_column(JSON, default=dict)
    result: Mapped[dict] = mapped_column(JSON, default=dict)
    confidence: Mapped[float | None] = mapped_column(Float)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)
    started: Mapped[bool] = mapped_column(Boolean, default=True)


class AiAssessment(Base):
    """A competence estimated by an AI model from video frames. Never mixed into statistical ratings."""

    __tablename__ = "ai_assessments"
    id: Mapped[int] = mapped_column(primary_key=True)
    player_id: Mapped[int] = mapped_column(ForeignKey("players.id"), index=True)
    video_id: Mapped[int | None] = mapped_column(ForeignKey("video_assets.id"))
    match_id: Mapped[int | None] = mapped_column(ForeignKey("matches.id"))
    competence: Mapped[str] = mapped_column(String(80))
    score: Mapped[float | None] = mapped_column(Float)          # 0-100, None = not observable in the footage
    observations: Mapped[int] = mapped_column(Integer, default=0)
    evidence: Mapped[list] = mapped_column(JSON, default=list)  # [{"t": seconds, "note": str}]
    rationale: Mapped[str | None] = mapped_column(Text)
    model: Mapped[str | None] = mapped_column(String(80))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)
