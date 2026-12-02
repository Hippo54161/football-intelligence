# Mettre Football Intelligence en ligne (lien permanent)

Résultat : une adresse du type **https://football-intelligence.onrender.com**, à ouvrir dans n'importe
quel navigateur et à partager. Les visiteurs **consultent** librement ; importer, modifier ou supprimer
exige une clé d'accès que vous seul détenez.

## 1. Mettre le code sur GitHub (une fois)

Le code doit être dans un dépôt GitHub (privé conseillé). Depuis le dossier du projet :

```bash
git init && git add . && git commit -m "Football Intelligence"
gh repo create football-intelligence --private --source . --push
```

Le `.gitignore` exclut les bases de données locales, les environnements et les secrets.

## 2. Créer le service sur Render (une fois, ~5 minutes)

1. Créez un compte sur https://render.com (connexion avec GitHub).
2. **New → Blueprint**, choisissez le dépôt `football-intelligence`. Render lit `render.yaml`.
3. Render demande la valeur de **`FI_API_KEYS`**. Générez une clé secrète :
   ```bash
   python3 -c "import secrets; print(secrets.token_urlsafe(24))"
   ```
   puis saisissez : `{"VOTRE_CLE": "admin"}`
   (vous pouvez ajouter d'autres clés : `{"cle1": "admin", "cle2": "analyst", "cle3": "viewer"}`).
4. **Apply**. Premier déploiement : 5 à 10 minutes. L'adresse s'affiche en haut de la page du service.

Ensuite, chaque `git push` redéploie automatiquement.

## 3. Utiliser le lien

- Partagez l'adresse : les visiteurs voient tout en lecture seule.
- Pour importer ou modifier : barre latérale → **Saisir une clé** → votre clé admin.
  Elle reste mémorisée dans votre navigateur seulement.

## À savoir sur l'offre gratuite

| Point | Offre gratuite | Pour l'éviter |
|---|---|---|
| Mise en veille après 15 min sans visite ; 1re ouverture ~50 s | oui | plan Starter (~7 $/mois) |
| Données importées perdues au redémarrage/redéploiement (la démo fictive est recréée automatiquement) | oui | plan Starter + disque persistant (décommenter `disk:` dans `render.yaml`) ou base PostgreSQL (`DATABASE_URL`) |

Tant que vous ne partagez que la démo, l'offre gratuite suffit. Pour y mettre de vraies données
de club : plan payant + disque, et ne partagez jamais votre clé admin.

## Vérifier en local avant de déployer (optionnel)

```bash
docker build -t football-intelligence .
docker run -p 8000:8000 -e FI_PUBLIC_READ=1 -e FI_SEED_DEMO=1 -e 'FI_API_KEYS={"ma-cle":"admin"}' football-intelligence
```
puis ouvrez http://localhost:8000.
