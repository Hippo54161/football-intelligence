# Football Intelligence en ligne (GitHub Pages)

**Lien : https://hippo54161.github.io/football-intelligence/**

## Comment ça marche

- Le site est un site statique publié par GitHub Pages. Il n'y a **aucun serveur** : le moteur d'analyse
  Python (FastAPI, pandas, scipy, SQLite) tourne **dans le navigateur** de chaque visiteur grâce à Pyodide
  (Python compilé en WebAssembly).
- Premier chargement : environ 45 Mo téléchargés une seule fois (ensuite en cache), puis quelques secondes de démarrage.
- **Les données restent dans le navigateur de chaque personne** (IndexedDB). Elles ne sont envoyées nulle part
  et ne sont pas partagées : quelqu'un qui ouvre le lien part d'un espace vide.
- Barre latérale → **Vos données** :
  - **Sauvegarder** télécharge un `.zip` de tout l'espace (base, fichiers importés, séries GPS) ;
  - **Restaurer** recharge une sauvegarde (aussi pour passer d'un ordinateur à un autre ou partager un espace) ;
  - **Tout effacer** supprime toutes les données de ce navigateur, après confirmation.
- Vider les données de navigation du site efface l'espace : sauvegardez régulièrement.

## Mises à jour

Chaque `git push` sur `main` relance le workflow `.github/workflows/pages.yml` : tests du moteur,
construction du paquet navigateur (`backend/scripts/build_web_engine.py`), construction de l'interface,
publication. Compter 3 à 5 minutes.

## Limites de cette version

- Rapport rédigé par IA : indisponible (il nécessite un serveur avec une clé API).
- Vidéos : stockées dans le navigateur ; les fichiers très lourds (plusieurs Go) peuvent dépasser le quota du navigateur.
- Pas de partage d'un même espace en temps réel entre plusieurs personnes : on échange des sauvegardes.

## Alternative : héberger avec un serveur

Le `Dockerfile` permet toujours de lancer la version serveur (données centralisées, rôles d'accès, rapport IA) :

```bash
docker build -t football-intelligence .
docker run -p 8000:8000 -e 'FI_API_KEYS={"ma-cle":"admin"}' football-intelligence
```
