/* Glossary of every indicator used in the app: what it means, how this app computes it, what it does not say. */
import { useMemo, useState } from 'react'

type Term = { term: string; family: string; what: string; how: string; limit?: string }

export const GLOSSARY: Term[] = [
  { term: 'xG (buts attendus)', family: 'Attaque', what: 'Probabilité qu\'un tir finisse au fond, selon la position, l\'angle, la partie du corps et la situation de jeu. La somme des xG d\'un match dit combien de buts « valaient » les occasions.',
    how: 'Valeur fournie par StatsBomb pour leurs matchs ; pour les tirs codés en vidéo, modèle ouvert de l\'application (régression logistique entraînée sur 5 606 tirs StatsBomb).',
    limit: 'Mesure l\'occasion avant la frappe, pas la qualité de la frappe ni du gardien.' },
  { term: 'npxG', family: 'Attaque', what: 'xG hors penalties.', how: 'Somme des xG des tirs qui ne sont pas des penalties.', limit: 'Évite qu\'un tireur de penalties paraisse plus dangereux qu\'il ne l\'est dans le jeu.' },
  { term: 'xA (passes décisives attendues)', family: 'Création', what: 'xG du tir provoqué par une passe : la valeur de l\'occasion offerte, que le coéquipier marque ou non.',
    how: 'Pour chaque passe qui mène à un tir, l\'xG de ce tir.', limit: 'Ne valorise pas la passe avant-dernière ni les appels.' },
  { term: 'Grosse occasion', family: 'Attaque', what: 'Tir dont l\'xG est d\'au moins 0,3 (environ une chance sur trois de marquer).', how: 'Seuil fixe appliqué aux xG des tirs.' },
  { term: 'xT (menace créée)', family: 'Création', what: 'Combien une passe ou une conduite rapproche l\'équipe d\'un but : chaque zone du terrain a une valeur de danger, l\'xT est le gain de danger entre départ et arrivée.',
    how: 'Grille de 12 × 8 zones apprise sur les matchs importés (itération de valeur, méthode de K. Singh) ; seuls les gains positifs des actions réussies comptent.', limit: 'Dépend des matchs importés ; ne voit pas les adversaires autour du ballon.' },
  { term: 'Passe progressive', family: 'Construction', what: 'Passe réussie qui rapproche nettement le ballon du but adverse.',
    how: 'Gain vers le but d\'au moins 30 m dans sa moitié, 15 m en franchissant la ligne médiane, 10 m dans la moitié adverse.' },
  { term: 'Passe clé', family: 'Création', what: 'Passe suivie directement d\'un tir d\'un coéquipier.', how: 'Marquée par le fournisseur (StatsBomb : « shot assist ») ou par le codage vidéo.' },
  { term: 'Passe réussie à moins de 20 m du but', family: 'Création', what: 'Passe réussie qui arrive à moins de 20 m du but adverse sans partir de la surface (souvent appelée « deep completion »).', how: 'Distance entre le point d\'arrivée et le centre du but.' },
  { term: 'Domination territoriale', family: 'Possession', what: 'Part des passes vers le dernier tiers adverse réalisées par chaque équipe : qui joue le plus chez l\'autre.', how: 'Passes d\'une équipe vers le dernier tiers ÷ total des deux équipes.' },
  { term: 'Possession', family: 'Possession', what: 'Part du temps de jeu où chaque équipe a le ballon.', how: 'Durée des possessions fournie par StatsBomb ; estimation par la détection vidéo pour les matchs analysés en vidéo.' },
  { term: 'PPDA', family: 'Défense', what: 'Passes laissées à l\'adversaire dans ses 60 % du terrain avant une action défensive. Plus c\'est bas, plus le pressing est intense.',
    how: 'Passes adverses dans leurs 60 % ÷ (tacles + interceptions + fautes) dans cette zone.', limit: 'Sans données de fautes (ancien import), la valeur est plus haute que le PPDA usuel ; l\'application le signale.' },
  { term: 'Récupération haute', family: 'Défense', what: 'Ballon récupéré ou intercepté dans les 40 % du terrain les plus proches du but adverse.', how: 'Récupérations et interceptions avec x ≥ 60 (sur 100).' },
  { term: 'Sous pression', family: 'Contexte', what: 'Action faite alors qu\'un adversaire presse le porteur.', how: 'Indicateur « under pressure » de StatsBomb.' },
  { term: 'Note de match (sur 10)', family: 'Notes', what: 'Note de la performance d\'un joueur sur un match, propre à l\'application.',
    how: '6,0 de base, puis bonus et malus : buts (penalty à moitié), passes décisives, xG hors penalty, passes clés, xT, dribbles, actions défensives, ballons perdus, précision de passe ; bornée entre 3 et 10, non calculée sous 15 minutes. Formule complète dans le Match Center.',
    limit: 'Ne mesure que ce que les événements enregistrent (pas les appels, le placement sans ballon).' },
  { term: 'Note de gardien (sur 10)', family: 'Notes', what: 'Note de match propre aux gardiens.', how: '6,0 + arrêts + buts évités (xG des tirs cadrés subis hors penalty − buts encaissés hors penalty, négatif s\'il encaisse plus que prévu) + sorties et précision de passe. Un gardien sans tir à arrêter reste noté.',
    limit: 'Sans xG après tir (non publié en données ouvertes), un arrêt sur une frappe imparable n\'est pas mieux valorisé qu\'un arrêt facile.' },
  { term: 'Note moyenne', family: 'Notes', what: 'Moyenne des notes de match d\'un joueur sur la saison, pondérée par les minutes jouées.', how: 'Seuls les matchs notés comptent ; « petit échantillon » sous 5 matchs.' },
  { term: 'Centile', family: 'Comparaison', what: 'Rang d\'une valeur face à un groupe : 50 = dans la moyenne, 90 = parmi les 10 % meilleurs.', how: 'Comparé aux joueurs du même poste avec assez de minutes, dans les données importées.',
    limit: 'Dépend des joueurs présents dans l\'application, pas de tout un championnat.' },
  { term: 'Profil au poste', family: 'Comparaison', what: 'Moyenne des centiles d\'un joueur sur les compétences de son poste. Ce n\'est pas une note de performance.', how: 'Compétences et indicateurs propres à chaque poste (ex. finition, appels, création pour un avant-centre).' },
  { term: 'Par 90 minutes', family: 'Comparaison', what: 'Valeur ramenée à un match complet pour comparer des joueurs au temps de jeu différent.', how: 'Total ÷ minutes jouées × 90.', limit: 'Peu fiable sous ~900 minutes.' },
  { term: 'Heatmap (zones d\'activité)', family: 'Cartes', what: 'Où un joueur ou une équipe agit sur le terrain : plus c\'est clair, plus il y a d\'actions.', how: 'Densité lissée des actions localisées (noyau gaussien d\'environ 4,5 m), attaque vers la droite.' },
  { term: 'Réseau de passes', family: 'Cartes', what: 'Position moyenne des titulaires et volume de passes entre eux.', how: 'Nœud = position moyenne des passes données et reçues ; trait = au moins 3 passes réussies entre deux joueurs.' },
  { term: 'Sonar de passes', family: 'Cartes', what: 'Directions dans lesquelles un joueur passe et avec quelle réussite.', how: '12 secteurs ; longueur = nombre de passes, opacité = taux de réussite.' },
  { term: 'Dynamique du match (momentum)', family: 'Match', what: 'Quelle équipe était la plus dangereuse minute par minute.', how: 'xT des passes et conduites réussies + xG des tirs, par minute, lissé sur 3 minutes.' },
  { term: 'Positions au moment du tir', family: 'Match', what: 'Où se trouvaient les joueurs visibles à l\'instant de la frappe (adversaires dans l\'angle, gardien).', how: 'Données « freeze frame » de StatsBomb ; absentes sur les penalties.' },
  { term: 'ACWR (charge)', family: 'Physique', what: 'Charge des 7 derniers jours rapportée à celle des 28 derniers : une hausse brutale augmente le risque de blessure.', how: 'Entre 0,8 et 1,3 = zone habituelle ; au-delà, l\'application signale une hausse.', limit: 'Repère statistique, pas un diagnostic médical.' },
  { term: 'HSR / sprint', family: 'Physique', what: 'Distance à haute intensité et efforts au-dessus du seuil de sprint, mesurés par le GPS.', how: 'Seuils de vitesse configurables ; valeurs mesurées par les capteurs.' },
  { term: 'Indice de confiance', family: 'Fiabilité', what: 'À quel point un résultat repose sur des données suffisantes et cohérentes (sur 100).', how: 'Volume de données, complétude, cohérence, comparabilité et fiabilité de la source.' },
]

export function GlossaryDrawer({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('')
  const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const list = useMemo(() => GLOSSARY.filter((t) => !q || norm(`${t.term} ${t.what} ${t.family}`).includes(norm(q))), [q])
  const families = [...new Set(list.map((t) => t.family))]
  return (
    <div className="gl-scrim" onClick={onClose}>
      <aside className="gl-drawer" role="dialog" aria-modal="true" aria-label="Glossaire" onClick={(e) => e.stopPropagation()}>
        <header className="gl-head">
          <div><span className="eyebrow">Glossaire</span><h2>Comprendre les indicateurs</h2></div>
          <button className="rp-btn" onClick={onClose} aria-label="Fermer">✕</button>
        </header>
        <input autoFocus placeholder="Chercher : xG, PPDA, centile…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Chercher un terme" />
        <div className="gl-list">
          {families.map((f) => (
            <section key={f}>
              <h4>{f}</h4>
              {list.filter((t) => t.family === f).map((t) => (
                <details key={t.term} open={!!q}>
                  <summary><b>{t.term}</b></summary>
                  <p>{t.what}</p>
                  <p className="small"><span className="muted">Calcul dans l'application : </span>{t.how}</p>
                  {t.limit && <p className="small warn">Limite : {t.limit}</p>}
                </details>))}
            </section>))}
          {!list.length && <p className="muted small">Aucun terme ne correspond.</p>}
        </div>
      </aside>
    </div>
  )
}
