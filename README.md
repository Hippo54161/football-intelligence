# Football Intelligence — jalon 1 (socle + moteurs)

**Site en ligne : https://hippo54161.github.io/football-intelligence/** — le moteur tourne dans le navigateur, les données restent chez chaque utilisateur. Détails : [DEPLOY.md](DEPLOY.md).

Plateforme d'analyse footballistique : statistiques, GPS et événements, croisés dans un moteur
de calcul traçable. Chaque sortie est typée (fait observé, résultat calculé, interprétation,
hypothèse, prédiction) et porte un indice de confiance sur 100, ainsi que ses limites.

## Démarrer

```bash
cd backend && uv venv .venv && uv pip install --python .venv/bin/python fastapi "uvicorn[standard]" pandas numpy scipy scikit-learn sqlalchemy openpyxl python-multipart fitparse pytest httpx reportlab
.venv/bin/uvicorn app.main:app --port 8000
cd ../frontend && npm install && npm run dev   # http://localhost:5173
.venv/bin/python -m pytest                     # 68 tests (depuis backend/)
```

PostgreSQL : définir `DATABASE_URL=postgresql+psycopg://…` (SQLite par défaut).
Accès : définir `FI_API_KEYS='{"cle1": "admin", "cle2": "analyst", "cle3": "viewer"}'` (ou `FI_API_KEY` pour une clé admin unique), puis envoyer l'en-tête `X-API-Key`.

## Architecture

```
backend/app/
  stats_registry.py       clés statistiques canoniques + alias de colonnes (FR/EN, FBref-like…)
  models.py               Club, Player, Match, PlayerStat, TeamMatchStat, Event, GpsSession,
                          ImportedFile (historique, statut, remarques), VideoAsset/Tag, Analysis
  importers/              lecture CSV/XLSX/JSON/XML, détection de catégorie, contrôle d'incohérences
  gps/parsers.py          un adaptateur par format : CSV OpenField-like, résumés STATSports-like,
                          Polar, CSV/JSON génériques, GPX, TCX, FIT
  gps/metrics.py          distance, zones de vitesse, HSR, sprints, acc/déc, RHIE, périodes, FC
  gps/load.py             ACWR (glissant + EWMA), monotonie/contrainte, anomalies vs référence individuelle
  analytics/player.py     PLAYER INTELLIGENCE : par 90, percentiles par poste, similarité, évolution, scouting
  analytics/club.py       CLUB INTELLIGENCE : offensive/défensive, PPDA, effectif, physique collectif, réseau de passes
  analytics/prediction.py Poisson (Maher) avec rétrécissement + intervalles bootstrap
  analytics/fusion.py     DATA FUSION : synchronisation événements ↔ GPS ↔ vidéo, efficacité physique/production
  analytics/confidence.py indice de confiance auditable + typage des affirmations
  reports.py              exports PDF / Excel / CSV / JSON
frontend/src/             React + TypeScript + Recharts : Club, Player, Scouting, Data Center
```

## État réel des fonctionnalités

| Module | État |
|---|---|
| Import stats CSV/Excel/JSON, reconnaissance de colonnes, contrôles | Fait, testé |
| GPS : séries temporelles et résumés fabricants, GPX/TCX/FIT | Fait, testé sur fichiers de référence. **Les adaptateurs fabricants suivent les formats d'export documentés, pas des exports réels de vos appareils** : à valider avec un vrai fichier de chaque marque (PlayerData, WIMU et Kinexon passent par l'adaptateur générique). |
| Club / Player Intelligence, scouting, comparaison | Fait, testé |
| Prédiction victoire/nul/défaite | Fait ; à calibrer (score de Brier) sur un historique réel |
| Fusion stats × GPS × événements | Fait ; synchronisation via l'horodatage des coups d'envoi, à saisir |
| Exports PDF/XLSX/CSV/JSON | Fait, testé |
| Vidéo | Ingestion, statut et chronologie manuelle uniquement. **Pas de vision par ordinateur** (YOLO, tracking, calibration du terrain) : point d'intégration dans `app/video.py`. |
| Import PDF | Stocké, non extrait |
| Connecteurs Opta/StatsBomb/Wyscout… | Listés et préparés, non implémentés (licences et clés nécessaires) |
| Sécurité | Clés API avec rôles (viewer / analyst / admin) et suppression RGPD par fichier. Pas encore de comptes utilisateurs ni d'isolation entre clubs. |

## Module Player Intelligence (jalon 2)

Fiche joueur en 9 onglets : Overview, Technical Analysis, Tactical Analysis, Physical Performance, GPS Tracking,
Video Intelligence, Player Comparison, Development, Scouting Report.

| Brique | Fichier | État |
|---|---|---|
| Cartes : heatmaps (5 couches), passes classées, réseau, tirs, défense, dribbles/conduites, positions moyennes, influence xT | `analytics/events_engine.py`, `frontend/src/pitch.tsx` | Fait, testé. Nécessite des événements localisés (x, y, et point d'arrivée pour passes et conduites). |
| Filtres match / mi-temps / tranche de minutes / saison / phase | `events_engine.Filters` | Fait. Minutes d'une tranche estimées (pas d'horaire de remplacement), et c'est signalé. |
| xT entraîné sur les événements importés (Singh 2019) | `train_xt` | Fait. **Ce n'est pas un xT fournisseur** ; refusé sous 1 500 passes/conduites ou 50 tirs. |
| Indicateurs avancés avec définition, méthode et nature (mesuré / fournisseur / calculé / estimé / indisponible) | `advanced()` | Fait. Indisponibles faute de données : passes cassant des lignes, passes en profondeur, xA par événement. |
| Notes /100 par rôle (8 rôles, 7 compétences chacun), rang, régularité, progression (Welch + d de Cohen) | `analytics/ratings.py` | Fait, testé. Une compétence non mesurable vaut `None`, jamais une note par défaut. |
| Timeline, changements de poste, comparaison de deux périodes | `ratings.timeline / compare_periods` | Fait, testé |
| Comparateur 2-4 joueurs, profils similaires, adéquation à un besoin tactique | `analytics/player_suite.py` | Fait, testé |
| Rapport en 12 sections avec preuves | `build_report` | Fait (rédaction par règles, déterministe) |
| Rapport rédigé par IA (Claude, `claude-opus-5-5`) | `llm_rewrite` | **Préparé, non testé** : nécessite `pip install anthropic` et `ANTHROPIC_API_KEY` sur le serveur. Les nombres absents des faits sont signalés. |
| Bibliothèque vidéo : séquences générées par synchronisation des événements, validation manuelle, lecture | `video.build_clips_from_events`, `/api/videos/{id}/file` | Logique testée ; **lecture non vérifiée faute de vidéo réelle** (pas de ffmpeg pour en générer une). Détection automatique par vision : non implémentée. |
| Exports : rapport PDF, comparaison PDF/Excel/CSV, scouting PDF/Excel, historique CSV/Excel, cartes en SVG | `reports.py`, `player_routes.py` | Fait, testé (sauf le SVG, vérifié à l'écran) |
| Rôles d'accès viewer / analyst / admin | `FI_API_KEYS='{"cle": "analyst"}'` | Fait, testé (fonction de droits). Pas encore de comptes utilisateurs ni d'isolation par club. |
| Migration de schéma | `db._add_missing_columns` | Ajout de colonnes uniquement ; utiliser Alembic en production. |

## AI Football Analyst (gratuit, local)

Onglet « AI Football Analyst ». Une question en français devient une opération analytique sur vos données ; **chaque chiffre vient du moteur de calcul**, jamais d'un modèle de langage.

| Couche | Technologie | Licence | Coût |
|---|---|---|---|
| Analyse de la question (toujours active) | Règles déterministes (`frontend/src/analyst/intents.ts`) | — | gratuit |
| Exécution | Moteur Python dans le navigateur (Pyodide) | MPL-2.0 | gratuit |
| Modèle local optionnel | WebLLM + Qwen2.5 0.5B / 1.5B / 7B Instruct (WebGPU) | Apache-2.0 | gratuit, téléchargé une fois |
| Modèle local optionnel (alternative) | Ollama sur votre machine (`OLLAMA_ORIGINS=<url du site>`) | MIT | gratuit |
| Rédaction / vidéo Claude (onglet Assistant IA) | API Anthropic, votre clé | commerciale | **payant, optionnel** |

Qwen2.5-3B est exclu volontairement (licence Qwen Research, usage non commercial). Le modèle est choisi selon WebGPU, la mémoire et l'espace de stockage disponibles ; sans WebGPU, le mode règles reste pleinement fonctionnel. Le modèle sert uniquement à (1) reformuler une question ambiguë en plan JSON validé, (2) rédiger une interprétation à partir des faits calculés ; une interprétation contenant un nombre absent des faits est rejetée.

Questions reconnues : heatmap, pressing, récupérations, passes, tirs, actions défensives (avec « N derniers matchs » et « 1re / 2e mi-temps »), comparaison de joueurs, profil / radar, évolution, physique (joueur ou club), points faibles et profil d'un club, schéma tactique (positions moyennes réelles, marquées « reconstruit » quand agrégées), rapport de scouting.

Registre des sources (`GET /api/sources`, affiché dans l'onglet) : StatsBomb Open Data (intégré, attribution obligatoire), vos fichiers (intégré), FBref (import manuel uniquement : pas d'API, scraping restreint), Understat (non intégré : pas d'API publique documentée), Wikidata (CC0, non intégré), API-Football (freemium, 100 requêtes/jour : non intégré car non gratuit au sens strict).

Tests : `cd backend && python -m pytest -q` · `cd frontend && npm test` (analyseur de questions).

## Vidéo : codage assisté et détection automatique (gratuit)

**Codage vidéo** (liens YouTube via le lecteur officiel, ou fichiers importés) : le match, les effectifs (saisie ou liste collée), puis le codage des actions au clavier (Espace, flèches, numéro de maillot + Entrée, une lettre par action, O pour l'issue, Z pour annuler) et à la souris sur le terrain. Statistiques en direct, contrôles d'incohérences, receveurs de passe déduits uniquement de l'action suivante d'un coéquipier. La publication crée de vrais événements localisés et des statistiques par joueur (seulement les types d'actions codés ; pas d'xG ; totaux d'équipe uniquement en codage complet). Les vidéos YouTube ne sont jamais téléchargées (conditions de YouTube).

**Détection automatique** (fichiers vidéo importés uniquement) : YOLOX-Tiny / Nano (Apache-2.0, Megvii) exécutés dans le navigateur par onnxruntime-web (MIT), WebGPU sinon WebAssembly. Joueurs et ballon détectés, suivis, répartis en équipes par couleur de maillot ; après calibrage d'une caméra fixe (≥ 4 repères du terrain, contrôle visuel des lignes recalculées), positions en mètres, distances, vitesses (sauts > 36 km/h écartés), occupation par équipe et positions moyennes. Mesuré : 39 à 122 ms par image (WebGPU, image 1280×720). Les modèles sont téléchargés depuis la publication officielle YOLOX au moment du build (`frontend/scripts/fetch-models.mjs`). Toutes les valeurs sont des estimations ; une réalisation TV (zooms, panoramiques) ne permet pas de positions fiables.
