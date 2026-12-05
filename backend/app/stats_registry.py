"""Canonical statistic registry.

Every statistic the platform understands has one canonical key. Importers map
source column names onto these keys through the alias lists; analytics only
ever reads canonical keys. Adding a provider = adding aliases, never code.
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field


@dataclass(frozen=True)
class StatDef:
    key: str
    label: str
    category: str  # offense | defense | passing | possession | discipline | general
    aliases: tuple[str, ...] = field(default_factory=tuple)
    countable: bool = True  # summable across matches, eligible for per-90
    higher_is_better: bool = True


def norm(name: str) -> str:
    """Normalise a column name: lowercase, strip accents and non-alphanumerics."""
    s = unicodedata.normalize("NFKD", str(name)).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]", "", s.lower())


# --- identity / context columns (not statistics) ---------------------------
IDENTITY_ALIASES: dict[str, tuple[str, ...]] = {
    "player": ("player", "joueur", "playername", "name", "nom", "athlete", "athletename"),
    "club": ("club", "team", "equipe", "squad", "teamname", "clubname"),
    "opponent": ("opponent", "adversaire", "opp", "vs", "against"),
    "date": ("date", "matchdate", "sessiondate", "datedumatch", "day"),
    "season": ("season", "saison"),
    "competition": ("competition", "league", "championnat", "comp"),
    "stage": ("stage", "round", "journee", "tour", "phase", "matchweek", "gameweek"),
    "venue": ("venue", "homeaway", "domicileexterieur", "lieu", "ha"),
    "position": ("position", "pos", "poste", "role"),
    "secondary_positions": ("secondarypositions", "postessecondaires", "otherpositions"),
    "age": ("age",),
    "birth_date": ("birthdate", "datedenaissance", "dob", "born"),
    "nationality": ("nationality", "nation", "nationalite", "country"),
    "foot": ("foot", "preferredfoot", "piedfort", "pied"),
    "height": ("height", "taille", "heightcm"),
    "weight": ("weight", "poids", "weightkg"),
    "shirt_number": ("shirtnumber", "jerseynumber", "numero", "dossard", "kitnumber"),
    "photo": ("photo", "photourl", "picture"),
    "formation": ("formation", "system", "systeme", "lineup"),
    "coach": ("coach", "manager", "entraineur"),
    "matches": ("matches", "mp", "matchesplayed", "apps", "appearances", "matchsjoues"),
    "result": ("result", "resultat", "res"),
    "minute": ("minute", "eventminute"),
    "second": ("second", "sec", "eventsecond"),
    "period": ("period", "periode", "half", "mitemps"),
    "event_type": ("eventtype", "type", "action", "typeaction"),
    "x": ("x", "locationx", "startx", "posx"),
    "y": ("y", "locationy", "starty", "posy"),
    "recipient": ("recipient", "passrecipient", "receveur", "receiver"),
    "outcome": ("outcome", "issue", "successful", "reussi"),
}

PLAYER_STATS: list[StatDef] = [
    StatDef("minutes", "Minutes jouées", "general", ("minutes", "min", "mins", "minutesplayed", "tempsdejeu")),
    StatDef("starts", "Titularisations", "general", ("starts", "titularisations", "gs", "started")),
    StatDef("goals", "Buts", "offense", ("goals", "gls", "buts", "goal")),
    StatDef("assists", "Passes décisives", "offense", ("assists", "ast", "passesdecisives", "assist")),
    StatDef("penalty_goals", "Buts sur penalty", "offense", ("penaltygoals", "pk", "pkgoals", "butspenalty")),
    StatDef("xg", "Buts attendus (xG)", "offense", ("xg", "expectedgoals")),
    StatDef("npxg", "xG hors penalty", "offense", ("npxg", "nonpenaltyxg", "npexpectedgoals")),
    StatDef("xa", "Passes décisives attendues (xA)", "offense", ("xa", "xag", "expectedassists", "xassists")),
    StatDef("shots", "Tirs", "offense", ("shots", "sh", "tirs", "totalshots")),
    StatDef("shots_on_target", "Tirs cadrés", "offense", ("shotsontarget", "sot", "tirscadres", "ontarget")),
    StatDef("key_passes", "Passes clés", "passing", ("keypasses", "kp", "passescles")),
    StatDef("big_chances_created", "Grosses occasions créées", "passing", ("bigchancescreated", "grossesoccasionscreees", "bcc")),
    StatDef("passes_completed", "Passes réussies", "passing", ("passescompleted", "cmp", "passesreussies", "accuratepasses")),
    StatDef("passes_attempted", "Passes tentées", "passing", ("passesattempted", "att", "passes", "passestentees", "totalpasses")),
    StatDef("progressive_passes", "Passes progressives", "passing", ("progressivepasses", "prgp", "passesprogressives")),
    StatDef("progressive_carries", "Courses progressives", "possession", ("progressivecarries", "prgc", "coursesprogressives", "progressiveruns")),
    StatDef("dribbles_completed", "Dribbles réussis", "possession", ("dribblescompleted", "succ", "dribblesreussis", "successfuldribbles", "takeonswon")),
    StatDef("dribbles_attempted", "Dribbles tentés", "possession", ("dribblesattempted", "dribbles", "dribblestentes", "takeons")),
    StatDef("touches_in_box", "Touches dans la surface", "possession", ("touchesinbox", "attpen", "touchesdanslasurface", "touchesoppbox")),
    StatDef("crosses_completed", "Centres réussis", "passing", ("crossescompleted", "accuratecrosses", "centresreussis")),
    StatDef("crosses_attempted", "Centres tentés", "passing", ("crossesattempted", "crosses", "centres", "crs")),
    StatDef("tackles", "Tacles tentés", "defense", ("tackles", "tkl", "tacles")),
    StatDef("tackles_won", "Tacles réussis", "defense", ("tackleswon", "tklw", "taclesreussis")),
    StatDef("interceptions", "Interceptions", "defense", ("interceptions", "int")),
    StatDef("recoveries", "Récupérations", "defense", ("recoveries", "recov", "ballrecoveries", "recuperations")),
    StatDef("duels", "Duels disputés", "defense", ("duels", "duelsdisputes", "totalduels")),
    StatDef("duels_won", "Duels gagnés", "defense", ("duelswon", "duelsgagnes")),
    StatDef("aerials", "Duels aériens disputés", "defense", ("aerials", "aerialduels", "duelsaeriens")),
    StatDef("aerials_won", "Duels aériens gagnés", "defense", ("aerialswon", "aerialduelswon", "duelsaeriensgagnes")),
    StatDef("pressures", "Pressings", "defense", ("pressures", "press", "pressings")),
    StatDef("blocks", "Contres", "defense", ("blocks", "blk", "contres")),
    StatDef("errors", "Erreurs menant à un tir", "defense", ("errors", "err", "errorsleadingtoshot", "erreurs"), higher_is_better=False),
    StatDef("yellow_cards", "Cartons jaunes", "discipline", ("yellowcards", "crdy", "cartonsjaunes", "yellow"), higher_is_better=False),
    StatDef("red_cards", "Cartons rouges", "discipline", ("redcards", "crdr", "cartonsrouges", "red"), higher_is_better=False),
    StatDef("saves", "Arrêts", "goalkeeping", ("saves", "arrets", "sv")),
    StatDef("shots_on_target_against", "Tirs cadrés subis", "goalkeeping", ("shotsontargetagainst", "sota", "tirscadressubis")),
    StatDef("goals_conceded", "Buts encaissés (gardien)", "goalkeeping", ("goalsconceded", "gagk", "butsencaissesgardien"), higher_is_better=False),
    StatDef("psxg", "Post-Shot xG subis", "goalkeeping", ("psxg", "postshotxg")),
    StatDef("crosses_claimed", "Centres captés", "goalkeeping", ("crossesclaimed", "crossesstopped", "stp", "centrescaptes")),
    StatDef("sweeper_actions", "Sorties hors surface", "goalkeeping", ("sweeperactions", "opa", "sortieshorssurface")),
    StatDef("rating", "Note de match (source)", "general", ("rating", "note", "matchrating"), countable=False),
]

TEAM_STATS: list[StatDef] = [
    StatDef("goals_for", "Buts marqués", "offense", ("goalsfor", "gf", "butsmarques", "goals", "score")),
    StatDef("goals_against", "Buts encaissés", "defense", ("goalsagainst", "ga", "butsencaisses", "conceded"), higher_is_better=False),
    StatDef("xg_for", "xG", "offense", ("xgfor", "xg", "expectedgoals")),
    StatDef("xg_against", "xGA", "defense", ("xgagainst", "xga", "expectedgoalsagainst"), higher_is_better=False),
    StatDef("possession", "Possession (%)", "possession", ("possession", "poss", "possessionpct"), countable=False),
    StatDef("shots_for", "Tirs", "offense", ("shotsfor", "shots", "sh", "tirs")),
    StatDef("shots_against", "Tirs concédés", "defense", ("shotsagainst", "tirsconcedes"), higher_is_better=False),
    StatDef("sot_for", "Tirs cadrés", "offense", ("shotsontarget", "sot", "tirscadres", "sotfor")),
    StatDef("big_chances", "Grosses occasions", "offense", ("bigchances", "grossesoccasions")),
    StatDef("passes_completed", "Passes réussies", "passing", ("passescompleted", "cmp", "passesreussies")),
    StatDef("passes_attempted", "Passes tentées", "passing", ("passesattempted", "passes", "att", "passestentees")),
    StatDef("progressive_passes", "Passes progressives", "passing", ("progressivepasses", "prgp")),
    StatDef("progressive_carries", "Courses progressives", "possession", ("progressivecarries", "prgc")),
    StatDef("key_passes", "Passes clés", "passing", ("keypasses", "kp")),
    StatDef("final_third_entries", "Entrées dernier tiers", "possession", ("finalthirdentries", "entreesderniertiers", "final3rd")),
    StatDef("box_entries", "Entrées dans la surface", "possession", ("boxentries", "entreessurface", "penaltyareaentries")),
    StatDef("crosses", "Centres", "passing", ("crosses", "centres", "crs")),
    StatDef("set_piece_goals", "Buts sur CPA", "offense", ("setpiecegoals", "butscpa", "spgoals")),
    StatDef("set_piece_goals_against", "Buts encaissés sur CPA", "defense", ("setpiecegoalsagainst", "butscpaencaisses"), higher_is_better=False),
    StatDef("tackles", "Tacles", "defense", ("tackles", "tkl", "tacles")),
    StatDef("interceptions", "Interceptions", "defense", ("interceptions", "int")),
    StatDef("recoveries", "Récupérations", "defense", ("recoveries", "recuperations")),
    StatDef("duels", "Duels disputés", "defense", ("duels",)),
    StatDef("duels_won", "Duels gagnés", "defense", ("duelswon", "duelsgagnes")),
    StatDef("aerials", "Duels aériens disputés", "defense", ("aerials", "aerialduels")),
    StatDef("aerials_won", "Duels aériens gagnés", "defense", ("aerialswon",)),
    StatDef("opp_passes", "Passes adverses autorisées (zone PPDA)", "defense", ("opppasses", "opponentpasses", "passesadverses"), higher_is_better=False),
    StatDef("def_actions", "Actions défensives (zone PPDA)", "defense", ("defactions", "defensiveactions", "actionsdefensives")),
    StatDef("ppda", "PPDA (fourni par la source)", "defense", ("ppda",), countable=False, higher_is_better=False),
    StatDef("errors", "Erreurs défensives", "defense", ("errors", "erreurs", "errorsleadingtogoal"), higher_is_better=False),
    StatDef("counter_attacks", "Transitions offensives", "offense", ("counterattacks", "transitions", "fastbreaks", "contreattaques")),
]

PLAYER_BY_KEY = {s.key: s for s in PLAYER_STATS}
TEAM_BY_KEY = {s.key: s for s in TEAM_STATS}


def build_alias_index(defs: list[StatDef]) -> dict[str, str]:
    idx: dict[str, str] = {}
    for d in defs:
        idx.setdefault(norm(d.key), d.key)
        for a in d.aliases:
            idx.setdefault(norm(a), d.key)
    return idx


PLAYER_ALIAS_INDEX = build_alias_index(PLAYER_STATS)
TEAM_ALIAS_INDEX = build_alias_index(TEAM_STATS)
IDENTITY_ALIAS_INDEX = {norm(a): k for k, aliases in IDENTITY_ALIASES.items() for a in (k, *aliases)}


# Position groups used for like-for-like comparisons.
POSITION_GROUPS = {
    "GK": {"gk", "g", "goalkeeper", "gardien", "po"},
    "DF": {"df", "cb", "lb", "rb", "lwb", "rwb", "dc", "dd", "dg", "defender", "defenseur", "d", "fb", "wb"},
    "MF": {"mf", "dm", "cm", "am", "cdm", "cam", "lm", "rm", "mdc", "mc", "moc", "midfielder", "milieu", "m"},
    "FW": {"fw", "st", "cf", "lw", "rw", "ss", "bu", "ag", "ad", "att", "forward", "attaquant", "f", "w"},
}
POSITION_GROUP_LABELS = {"GK": "Gardien", "DF": "Défenseur", "MF": "Milieu", "FW": "Attaquant"}


def position_group(pos: str | None) -> str | None:
    if not pos:
        return None
    first = re.split(r"[,/;\s]+", str(pos).strip())[0]
    p = norm(first)
    for g, members in POSITION_GROUPS.items():
        if p in members or p == g.lower():
            return g
    return None


# Metrics shown per position group in profiles / radars (all per-90 or ratios).
POSITION_PROFILE_METRICS = {
    "FW": ["npxg_p90", "goals_p90", "shots_p90", "xa_p90", "key_passes_p90", "dribbles_completed_p90",
           "touches_in_box_p90", "shot_accuracy", "progressive_carries_p90", "pressures_p90"],
    "MF": ["xa_p90", "key_passes_p90", "progressive_passes_p90", "progressive_carries_p90", "pass_accuracy",
           "dribbles_completed_p90", "interceptions_p90", "tackles_won_p90", "recoveries_p90", "npxg_p90"],
    "DF": ["tackles_won_p90", "interceptions_p90", "recoveries_p90", "duel_win_rate", "aerial_win_rate",
           "blocks_p90", "progressive_passes_p90", "pass_accuracy", "progressive_carries_p90", "errors_p90"],
    "GK": ["pass_accuracy", "progressive_passes_p90", "errors_p90"],
}

# Derived ratios: key -> (numerator, denominator, label, higher_is_better)
DERIVED_RATIOS = {
    "shot_accuracy": ("shots_on_target", "shots", "Précision des tirs", True),
    "conversion_rate": ("goals", "shots", "Taux de conversion", True),
    "pass_accuracy": ("passes_completed", "passes_attempted", "Précision des passes", True),
    "dribble_success": ("dribbles_completed", "dribbles_attempted", "Réussite dribbles", True),
    "duel_win_rate": ("duels_won", "duels", "Duels gagnés (%)", True),
    "aerial_win_rate": ("aerials_won", "aerials", "Duels aériens gagnés (%)", True),
    "cross_accuracy": ("crosses_completed", "crosses_attempted", "Précision des centres", True),
    "xg_per_shot": ("xg", "shots", "xG par tir", True),
    "tackle_success": ("tackles_won", "tackles", "Tacles gagnés (%)", True),
    "save_pct": ("saves", "shots_on_target_against", "Pourcentage d'arrêts", True),
}


def metric_label(key: str) -> str:
    if key in DERIVED_RATIOS:
        return DERIVED_RATIOS[key][2]
    if key.endswith("_p90"):
        base = key[:-4]
        d = PLAYER_BY_KEY.get(base) or TEAM_BY_KEY.get(base)
        return f"{d.label if d else base} /90"
    d = PLAYER_BY_KEY.get(key) or TEAM_BY_KEY.get(key)
    return d.label if d else key


def metric_higher_is_better(key: str) -> bool:
    if key in DERIVED_RATIOS:
        return DERIVED_RATIOS[key][3]
    base = key[:-4] if key.endswith("_p90") else key
    d = PLAYER_BY_KEY.get(base) or TEAM_BY_KEY.get(base)
    return d.higher_is_better if d else True
