"""League table and match frames derived from imported results (never typed in by hand)."""
from __future__ import annotations

import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Club, Match, TeamMatchStat


def matches_frame(db: Session, season: str | None = None, competition: str | None = None) -> pd.DataFrame:
    q = select(Match).where(Match.home_goals.is_not(None), Match.away_goals.is_not(None))
    if season:
        q = q.where(Match.season == season)
    if competition:
        q = q.where(Match.competition == competition)
    rows = [{"id": m.id, "date": m.date, "season": m.season, "competition": m.competition,
             "home": m.home_club_id, "away": m.away_club_id, "hg": m.home_goals, "ag": m.away_goals}
            for m in db.scalars(q)]
    df = pd.DataFrame(rows, columns=["id", "date", "season", "competition", "home", "away", "hg", "ag"])
    if df.empty:
        return df
    tms = {(t.match_id, t.club_id): t.stats for t in db.scalars(select(TeamMatchStat).where(TeamMatchStat.match_id.in_(df["id"].tolist())))}
    df["hxg"] = [tms.get((r.id, r.home), {}).get("xg_for") for r in df.itertuples()]
    df["axg"] = [tms.get((r.id, r.away), {}).get("xg_for") for r in df.itertuples()]
    return df.sort_values("date").reset_index(drop=True)


def team_rows(df: pd.DataFrame) -> pd.DataFrame:
    """One row per (team, match) with goals for/against and venue."""
    if df.empty:
        return pd.DataFrame(columns=["match_id", "date", "club_id", "opp_id", "venue", "gf", "ga", "xgf", "xga"])
    h = pd.DataFrame({"match_id": df["id"], "date": df["date"], "club_id": df["home"], "opp_id": df["away"],
                      "venue": "home", "gf": df["hg"], "ga": df["ag"], "xgf": df["hxg"], "xga": df["axg"]})
    a = pd.DataFrame({"match_id": df["id"], "date": df["date"], "club_id": df["away"], "opp_id": df["home"],
                      "venue": "away", "gf": df["ag"], "ga": df["hg"], "xgf": df["axg"], "xga": df["hxg"]})
    out = pd.concat([h, a], ignore_index=True)
    out["pts"] = (out["gf"] > out["ga"]) * 3 + (out["gf"] == out["ga"]) * 1
    return out.sort_values("date").reset_index(drop=True)


def league_table(db: Session, season: str | None = None, competition: str | None = None) -> list[dict]:
    rows = team_rows(matches_frame(db, season, competition))
    if rows.empty:
        return []
    names = {c.id: c.name for c in db.scalars(select(Club))}
    g = rows.groupby("club_id")
    table = pd.DataFrame({
        "played": g.size(), "won": g.apply(lambda x: int((x.gf > x.ga).sum())),
        "drawn": g.apply(lambda x: int((x.gf == x.ga).sum())), "lost": g.apply(lambda x: int((x.gf < x.ga).sum())),
        "gf": g["gf"].sum(), "ga": g["ga"].sum(), "pts": g["pts"].sum(),
    })
    table["gd"] = table["gf"] - table["ga"]
    table = table.sort_values(["pts", "gd", "gf"], ascending=False)
    table["rank"] = range(1, len(table) + 1)
    return [{"club_id": int(cid), "club": names.get(cid, str(cid)), **{k: int(v) for k, v in r.items()}}
            for cid, r in table.iterrows()]


def seasons_available(db: Session) -> list[str]:
    return sorted({s for s in db.scalars(select(Match.season).distinct()) if s}, reverse=True)
