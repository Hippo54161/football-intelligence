"""Universal file analysis: any file a user drops is opened, described and routed.

- ZIP archives are expanded (nested folders included); Excel workbooks are split into one unit per sheet.
- Each unit gets a detected category, a format, recognised / unrecognised columns with suggestions,
  issues, and whether it can be imported as is.
- StatsBomb raw files (events / lineups / matches JSON) are recognised and paired by match id.
- Nothing is imported here: the user reviews the analysis, adjusts categories and column mappings,
  then the same files are sent to /api/import with those decisions.
"""
from __future__ import annotations

import difflib
import json
import re
import uuid
import zipfile
from dataclasses import dataclass, field
from pathlib import Path

import pandas as pd

from ..stats_registry import (IDENTITY_ALIAS_INDEX, IDENTITY_ALIASES, PLAYER_ALIAS_INDEX, PLAYER_BY_KEY, TEAM_ALIAS_INDEX,
                              TEAM_BY_KEY, norm)
from .common import GPS_NATIVE_EXT, VIDEO_EXT, detect_category, map_columns, read_tabular, read_text

MAX_UNITS = 300
SKIP = re.compile(r"(^|/)(__MACOSX|\.DS_Store|Thumbs\.db|\._)")
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic"}


@dataclass
class Unit:
    """One importable piece: a file, an archive member, or an Excel sheet (saved as CSV)."""
    name: str          # reference name, e.g. "data.zip/events/123.json" or "book.xlsx#Joueurs"
    path: Path
    origin: str        # file | archive | sheet
    extra: dict = field(default_factory=dict)


def explode(path: Path, filename: str, workdir: Path) -> list[Unit]:
    """Expand archives and multi-sheet workbooks into units."""
    ext = Path(filename).suffix.lower()
    if ext == ".zip":
        units: list[Unit] = []
        with zipfile.ZipFile(path) as z:
            for info in z.infolist():
                if info.is_dir() or SKIP.search(info.filename):
                    continue
                if len(units) >= MAX_UNITS:
                    break
                member = Path(info.filename).name
                dest = workdir / f"{uuid.uuid4().hex}_{member}"
                with z.open(info) as src, dest.open("wb") as out:
                    out.write(src.read())
                for u in explode(dest, member, workdir):
                    suffix = u.name[len(member):] if u.name.startswith(member) else ""
                    u.name = f"{filename}/{info.filename}{suffix}"
                    if u.origin == "file":
                        u.origin = "archive"
                    units.append(u)
        return units
    if ext in (".xlsx", ".xls"):
        try:
            sheets = pd.read_excel(path, sheet_name=None)
        except Exception:  # noqa: BLE001 - unreadable workbook: analysed as a single (failing) unit
            return [Unit(filename, path, "file")]
        non_empty = {k: v.dropna(how="all") for k, v in sheets.items()}
        non_empty = {k: v for k, v in non_empty.items() if not v.empty}
        if len(non_empty) <= 1:
            return [Unit(filename, path, "file")]
        units = []
        for sheet, df in non_empty.items():
            safe = re.sub(r"[^A-Za-z0-9_-]+", "_", str(sheet))
            dest = workdir / f"{uuid.uuid4().hex}_{Path(filename).stem}_{safe}.csv"
            df.to_csv(dest, index=False)
            units.append(Unit(f"{filename}#{sheet}", dest, "sheet", {"sheet": str(sheet)}))
        return units
    return [Unit(filename, path, "file")]


# ------------------------------------------------------------------ StatsBomb raw files
def statsbomb_kind(path: Path) -> tuple[str | None, object]:
    """Return ('events' | 'lineups' | 'matches' | None, parsed JSON)."""
    if path.suffix.lower() != ".json":
        return None, None
    try:
        data = json.loads(read_text(path))
    except Exception:  # noqa: BLE001
        return None, None
    if not isinstance(data, list) or not data or not isinstance(data[0], dict):
        return None, data
    first = data[0]
    if isinstance(first.get("type"), dict) and "index" in first and "period" in first:
        return "events", data
    if "team_name" in first and isinstance(first.get("lineup"), list):
        return "lineups", data
    if "match_id" in first and isinstance(first.get("home_team"), dict):
        return "matches", data
    return None, data


def statsbomb_match_id(name: str) -> int | None:
    m = re.search(r"(\d{3,})\.json$", name)
    return int(m.group(1)) if m else None


def match_from_events(mid, events: list[dict], date: str | None) -> dict:
    """Rebuilds the minimal match record from the event stream (teams from the two Starting XI, score from goals)."""
    xi = [e for e in events if (e.get("type") or {}).get("name") == "Starting XI"]
    teams = [e["team"]["name"] for e in xi[:2]] if len(xi) >= 2 else []
    if len(teams) < 2:
        teams = list(dict.fromkeys(e["team"]["name"] for e in events if e.get("team")))[:2]
    goals = {t: 0 for t in teams}
    for e in events:
        if e.get("period") == 5:
            continue
        name = (e.get("type") or {}).get("name")
        team = (e.get("team") or {}).get("name")
        if team not in goals:
            continue
        if name == "Shot" and ((e.get("shot") or {}).get("outcome") or {}).get("name") == "Goal":
            goals[team] += 1
        elif name == "Own Goal For":
            goals[team] += 1
    home, away = (teams + ["?", "?"])[:2]
    return {"match_id": mid, "match_date": date, "home_score": goals.get(home, 0), "away_score": goals.get(away, 0),
            "home_team": {"home_team_name": home}, "away_team": {"away_team_name": away}}


# ------------------------------------------------------------------ column suggestions and mapping
ID_LABELS = {
    "player": "joueur", "club": "club / équipe", "opponent": "adversaire", "date": "date", "season": "saison",
    "competition": "compétition", "stage": "journée / tour", "venue": "domicile / extérieur", "position": "poste", "secondary_positions": "postes secondaires",
    "age": "âge", "birth_date": "date de naissance", "nationality": "nationalité", "foot": "pied fort", "height": "taille",
    "weight": "poids", "shirt_number": "numéro", "photo": "photo (URL)", "formation": "système", "coach": "entraîneur",
    "matches": "matchs joués", "result": "résultat", "minute": "minute (événement)", "second": "seconde (événement)",
    "period": "période", "event_type": "type d'événement",
}


def targets(kind: str) -> dict[str, str]:
    """{canonical_key: label} a column can be mapped to."""
    defs = TEAM_BY_KEY if kind == "team" else PLAYER_BY_KEY
    out = {f"id:{k}": f"Identité — {ID_LABELS.get(k, k)}" for k in IDENTITY_ALIASES}
    out.update({k: d.label for k, d in defs.items()})
    return out


# Everyday French / English headings that are not provider aliases (suggestions only, always shown to the user).
EXTRA_SUGGESTIONS = {
    "nomcomplet": "id:player", "nomjoueur": "id:player", "nomdujoueur": "id:player", "prenomnom": "id:player",
    "fullname": "id:player", "joueuse": "id:player", "jour": "id:date", "datematch": "id:date", "adversaires": "id:opponent",
    "tempsdejeu": "minutes", "tempsjoue": "minutes", "minutesjouees": "minutes", "realisations": "goals",
    "butsmarques": "goals", "passesdecisives": "assists", "passesde": "assists", "titularisations": "starts",
    "cartonsjaunes": "yellow_cards", "cartonsrouges": "red_cards", "arrets": "saves",
}


def suggest(column: str, kind: str) -> str | None:
    """Closest known heading (identity or statistic). Exact alias, then common synonyms, then the longest
    alias contained in the heading, then close spelling. Only a suggestion: the user confirms it."""
    n = norm(re.sub(r"\(.*?\)|\[.*?\]", "", column))
    if not n:
        return None
    index = {**{a: f"id:{k}" for a, k in IDENTITY_ALIAS_INDEX.items()},
             **(TEAM_ALIAS_INDEX if kind == "team" else PLAYER_ALIAS_INDEX)}
    valid = set(index.values())
    if n in index:
        return index[n]
    if n in EXTRA_SUGGESTIONS and EXTRA_SUGGESTIONS[n] in valid:
        return EXTRA_SUGGESTIONS[n]
    contained = [a for a in list(index) + list(EXTRA_SUGGESTIONS) if len(a) >= 4 and a in n]
    if contained:
        best = max(contained, key=len)
        target = index.get(best) or EXTRA_SUGGESTIONS.get(best)
        if target in valid:
            return target
    best = difflib.get_close_matches(n, list(index), n=1, cutoff=0.82)
    return index[best[0]] if best else None


def apply_mapping(df: pd.DataFrame, mapping: dict[str, str | None]) -> pd.DataFrame:
    """Renames user-mapped columns to a canonical name the importer recognises; drops ignored ones.
    A column already holding the target name is dropped first so the user's choice wins."""
    rename, drop = {}, []
    for col, target in mapping.items():
        if col not in df.columns:
            continue
        if not target:
            drop.append(col)
        else:
            rename[col] = target[3:] if target.startswith("id:") else target
    clash = [c for c in df.columns if c in rename.values() and c not in rename]
    return df.drop(columns=drop + clash).rename(columns=rename)


# ------------------------------------------------------------------ analysis
def analyse(unit: Unit) -> dict:
    path = unit.path
    ext = path.suffix.lower()
    out: dict = {"name": unit.name, "origin": unit.origin, "format": ext.lstrip(".") or "?",
                 "size_kb": round(path.stat().st_size / 1024, 1), "category": "unknown", "importable": False,
                 "issues": [], "columns": [], "rows": None, "detail": ""}
    if ext in VIDEO_EXT:
        out.update(category="video", importable=True,
                   detail="Vidéo : stockée et rattachable aux joueurs ; analyse automatique optionnelle (Vidéo → Analyse par Claude).")
        return out
    if ext in GPS_NATIVE_EXT:
        out.update(category="gps", importable=True, detail="Trace GPS native : distance, vitesses et sprints calculés à l'import.")
        return out
    if ext == ".pdf":
        out.update(category="document", importable=True,
                   detail="PDF stocké comme document. Les tableaux PDF ne sont pas extraits automatiquement (risque "
                          "d'erreurs de lecture) : exportez-les en CSV ou Excel pour les analyser.")
        out["issues"].append({"level": "warning", "message": "Aucune donnée chiffrée ne sera extraite de ce PDF."})
        return out
    if ext in IMAGE_EXT:
        out.update(category="image", detail="Image : aucune donnée exploitable automatiquement (lecture de tableaux sur "
                                            "image non fiable).")
        out["issues"].append({"level": "warning", "message": "Fichier non importé : format sans données structurées."})
        return out

    sb, data = statsbomb_kind(path)
    if sb:
        out.update(category=f"statsbomb_{sb}", format="StatsBomb JSON", rows=len(data), importable=sb == "events",
                   statsbomb={"kind": sb, "match_id": statsbomb_match_id(unit.name)})
        if sb == "events":
            teams = list(dict.fromkeys(e["team"]["name"] for e in data if e.get("team")))
            out["detail"] = f"Événements StatsBomb : {len(data)} événements ({' – '.join(teams[:2])})."
        elif sb == "lineups":
            out["detail"] = "Compositions StatsBomb : complètent le fichier d'événements du même match (minutes, postes, numéros)."
        else:
            out["detail"] = f"Calendrier StatsBomb : {len(data)} match(s) ; fournit dates, scores et entraîneurs."
        return out

    try:
        df, meta = read_tabular(path)
    except Exception as e:  # noqa: BLE001
        if ext in (".csv", ".txt", ".json", ".xml"):
            out.update(category="gps", importable=True,
                       detail="Format non tabulaire : sera lu par les lecteurs GPS spécialisés (Polar, exports fabricants).")
            out["issues"].append({"level": "info", "message": f"Lecture en tableau impossible ({e}) : tentative en GPS."})
            return out
        out["issues"].append({"level": "error", "message": f"Fichier illisible : {e}"})
        out["detail"] = "Format non reconnu."
        return out

    cols = list(df.columns)
    cat = detect_category(path.name, cols, meta)
    out.update(category=cat, rows=int(len(df)), sample=df.head(3).astype(str).to_dict(orient="records"))
    if cat == "gps":
        out.update(importable=True, detail="Export GPS (résumé ou série temporelle), reconnu par ses colonnes de vitesse, distance ou charge.")
        return out

    ident, _, _ = map_columns(cols, "player")
    suggested_ids = {suggest(c, "player") for c in cols if c not in ident}
    kind = "player" if "player" in ident.values() or "id:player" in suggested_ids else "team"
    ident, stat_map, unmapped = map_columns(cols, kind)
    labels = TEAM_BY_KEY if kind == "team" else PLAYER_BY_KEY
    out["kind"] = kind
    out["targets"] = targets(kind)
    used = set(stat_map.values()) | {f"id:{v}" for v in ident.values()}
    sugg: dict[str, str | None] = {}
    for c in cols:
        if c in ident:
            out["columns"].append({"name": c, "status": "identity", "target": f"id:{ident[c]}"})
        elif c in stat_map:
            out["columns"].append({"name": c, "status": "stat", "target": stat_map[c], "label": labels[stat_map[c]].label})
        else:
            s = suggest(c, kind)
            s = s if s in out["targets"] and s not in used else None   # one column per target
            if s:
                used.add(s)
            sugg[c] = s
            out["columns"].append({"name": c, "status": "unmapped", "suggestion": s})
    who = {"player", "club"} & set(ident.values())
    who_s = {v[3:] for v in sugg.values() if v in ("id:player", "id:club")}
    stats_s = [v for v in sugg.values() if v and not v.startswith("id:")]
    if cat == "events":
        out["detail"] = f"Événements localisés : {len(df)} lignes (cartes, heatmaps, xT)."
        have = set(ident.values()) | {v[3:] for v in sugg.values() if v and v.startswith("id:")}
        need = {"minute", "event_type"} - have
        if need:
            out["issues"].append({"level": "error", "message": f"Colonnes indispensables absentes : {', '.join(sorted(need))}."})
        out["importable"] = not need
    else:
        out["detail"] = (f"Statistiques {'équipe' if kind == 'team' else 'joueurs'} : {len(df)} ligne(s), "
                         f"{len(stat_map)} indicateur(s) reconnu(s)" + (f", {len(stats_s)} suggéré(s)." if stats_s else "."))
        if not (who or who_s):
            out["issues"].append({"level": "error", "message": "Aucune colonne joueur ni club : associez une colonne à "
                                                               "« Identité — joueur » ou « Identité — club / équipe », ou indiquez le club dans le formulaire."})
        if not (stat_map or stats_s):
            out["issues"].append({"level": "warning", "message": "Aucun indicateur reconnu : associez les colonnes."})
        out["importable"] = bool((who or who_s) and (stat_map or stats_s))
    if unmapped:
        n_s = sum(1 for v in sugg.values() if v)
        out["issues"].append({"level": "info", "message": f"{len(unmapped)} colonne(s) non reconnue(s) dont {n_s} avec une "
                                                          "correspondance suggérée (pré-sélectionnée, à vérifier) ; les autres seront ignorées."})
    return out
