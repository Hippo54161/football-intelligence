import { ensurePhotos, type Photo } from '../photos'
import { useEffect, useState } from 'react'
import { PolarAngleAxis, PolarGrid, PolarRadiusAxis, Radar, RadarChart, ResponsiveContainer, Tooltip } from 'recharts'
import { api, fmt, type Any } from '../api'
import { SeriesLine } from '../charts'
import { DownloadButton, ScreenPdfButton } from '../download'
import { friendlyError, hasKey } from '../ai/claude'
import { writeReport } from '../ai/report'
import { saveBlob } from '../engine'
import { Pizza } from '../viz/Pizza'
import { Card, Claims, Confidence, Empty, Exports, Limits, MetricTable, PercentileBar, fmtRating, rateColor } from '../ui'
import CompareTab from './player/Compare'
import { GpsTracking, PhysicalPerformance } from './player/Physical'
import Tactical, { Advanced, CLASS_LABEL, type MapFilters, useMaps } from './player/Tactical'
import VideoTab from './player/Video'

const TABS = [
  ['overview', 'Vue d’ensemble'], ['technical', 'Analyse technique'], ['tactical', 'Analyse tactique'], ['physical', 'Physique'],
  ['gps', 'Suivi GPS'], ['video', 'Vidéo'], ['compare', 'Comparaison'], ['development', 'Progression'],
  ['report', 'Rapport de scouting'],
] as const
type TabId = typeof TABS[number][0]

export default function PlayerPage({ playerId, setPlayerId, openClub }: { playerId: number | null; setPlayerId: (id: number) => void; openClub: (id: number) => void }) {
  const [q, setQ] = useState('')
  const [list, setList] = useState<Any[]>([])
  const [r, setR] = useState<Any | null>(null)
  const [rt, setRt] = useState<Any | null>(null)
  const [err, setErr] = useState('')
  const [minMin, setMinMin] = useState(450)
  const [tab, setTab] = useState<TabId>('overview')
  const [filters, setFilters] = useState<MapFilters>({})
  const [statKey, setStatKey] = useState('')

  // every player (not only the first 500), sorted by usual name; the search also matches the full registered name
  useEffect(() => {
    api.get(`/players?limit=20000${q ? `&q=${encodeURIComponent(q)}` : ''}`)
      .then((l: Any[]) => setList([...l].sort((a, b) => (a.short_name ?? a.name).localeCompare(b.short_name ?? b.name, 'fr'))))
  }, [q])
  useEffect(() => {
    if (!playerId) return
    setR(null); setRt(null); setErr(''); setFilters({})
    api.get(`/players/${playerId}/analysis?min_minutes=${minMin}`).then(setR).catch((e) => setErr(String(e)))
    api.get(`/players/${playerId}/ratings?min_minutes=${minMin}`).then(setRt)
  }, [playerId, minMin])

  const openClip = (k: string) => { setStatKey(k); setTab('video') }

  return (
    <div>
      <div className="toolbar">
        <input placeholder="Rechercher un joueur…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={playerId ?? ''} onChange={(e) => { setPlayerId(+e.target.value); setTab('overview') }}>
          <option value="" disabled>{list.length} joueur(s)</option>
          {list.map((p) => <option key={p.id} value={p.id} title={p.name}>{p.short_name ?? p.name} — {p.club ?? 'sans club'} ({p.position ?? '?'})</option>)}
        </select>
        <label className="small muted" title="Temps de jeu minimum des joueurs du groupe de comparaison">Groupe ≥
          <input type="number" value={minMin} step={90} onChange={(e) => setMinMin(+e.target.value)} style={{ width: 76, marginLeft: 6 }} /> min</label>
        {r && <ScreenPdfButton title={`Fiche joueur — ${r.identity.short_name ?? r.identity.name} — ${r.season}`} />}
        {r && <Exports kind="player" id={r.identity.id} season={r.season} />}
      </div>
      {!playerId && <Empty>Sélectionnez un joueur pour ouvrir sa fiche analytique.</Empty>}
      {err && <div className="error">{err}</div>}
      {playerId && !r && !err && <div className="loading">Analyse en cours…</div>}
      {r && <>
        <Header r={r} rt={rt} openClub={openClub} />
        <nav className="subtabs" role="tablist">{TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</nav>
        <div className="tab-body" key={tab}>
          {tab === 'overview' && <Overview r={r} rt={rt} openClip={openClip} />}
          {tab === 'technical' && <Technical r={r} rt={rt} playerId={playerId!} />}
          {tab === 'tactical' && <Tactical playerId={playerId!} f={filters} setF={setFilters} />}
          {tab === 'physical' && <PhysicalPerformance p={r.physical} />}
          {tab === 'gps' && <GpsTracking p={r.physical} playerId={playerId!} clubId={r.identity.club_id} />}
          {tab === 'video' && <VideoTab playerId={playerId!} clubId={r.identity.club_id} statKey={statKey} setStatKey={setStatKey} />}
          {tab === 'compare' && <CompareTab playerId={playerId!} openPlayer={setPlayerId} />}
          {tab === 'development' && <Development playerId={playerId!} rt={rt} />}
          {tab === 'report' && <Report playerId={playerId!} season={r.season} />}
        </div>
      </>}
    </div>
  )
}

function initials(n: string) { return n.split(' ').map((x) => x[0]).slice(0, 2).join('') }

function Header({ r, rt, openClub }: { r: Any; rt: Any; openClub: (id: number) => void }) {
  const [photo, setPhoto] = useState<Photo>({ photo_url: r.identity.photo_url, photo_credit: r.identity.photo_credit, photo_page: r.identity.photo_page })
  useEffect(() => {
    const me = r.identity
    setPhoto({ photo_url: me.photo_url, photo_credit: me.photo_credit, photo_page: me.photo_page })
    ensurePhotos([me], (_, p) => setPhoto(p))
  }, [r.identity])
  const id = { ...r.identity, ...photo }
  const score = rt?.overall
  const mr = rt?.match_rating
  return (
    <section className="card player-head">
      {id.photo_url ? <img className="avatar" src={id.photo_url} alt={id.name} /> : <div className="avatar">{initials(id.short_name ?? id.name)}</div>}
      <div className="ph-main">
        <h1>{id.short_name ?? id.name} {id.shirt_number && <span className="muted">#{id.shirt_number}</span>}</h1>
        {id.short_name && id.short_name !== id.name && <div className="ph-full">{id.name}</div>}
        {id.photo_url && id.photo_credit && <div className="ph-credit">Photo : {id.photo_page ? <a href={id.photo_page} target="_blank" rel="noreferrer">{id.photo_credit}</a> : id.photo_credit}</div>}
        <div className="ph-sub">{id.position ?? 'Poste ?'}{id.secondary_positions ? ` · aussi ${id.secondary_positions}` : ''} · {rt?.role_label ?? id.position_group_label ?? ''}
          {id.club && <> · <button className="link" onClick={() => openClub(id.club_id)}>{id.club}</button></>} · {id.competition ?? id.league ?? ''} · saison {r.season}</div>
      </div>
      <div className="ph-rating" title={mr?.method ?? undefined}>
        <div className="ring" style={{ borderColor: rateColor(mr?.rating), color: mr?.rating != null ? rateColor(mr.rating) : undefined }}><b>{fmtRating(mr?.rating)}</b><span>/10</span></div>
        <div className="small muted">{mr?.rating != null
          ? <>Note moyenne · {mr.rated_matches} match{mr.rated_matches > 1 ? 's' : ''} noté{mr.rated_matches > 1 ? 's' : ''}{mr.rated_matches < 5 ? ' (petit échantillon)' : ''}</>
          : rt == null ? 'Calcul de la note…' : (mr?.reason ?? 'Note non disponible')}
          {score != null && <><br />Profil au poste : {fmt(score, 0)}e centile{rt.rank ? ` · ${rt.rank}e / ${rt.ranked_n}` : ''}</>}</div>
      </div>
    </section>
  )
}

function Overview({ r, rt, openClip }: { r: Any; rt: Any; openClip: (k: string) => void }) {
  const id = r.identity, t = r.totals
  const [prov, setProv] = useState<Any | null>(null)
  useEffect(() => { api.get(`/players/${id.id}/provenance`).then(setProv) }, [id.id])
  const defContrib = ['tackles_won', 'interceptions', 'recoveries'].reduce((a, k) => a + (t[k] ?? 0), 0)
  const passAcc = t.passes_completed != null && t.passes_attempted ? `${fmt((t.passes_completed / t.passes_attempted) * 100, 0)} %` : null
  const tile = (label: string, value: unknown, sub: string | null, stat?: string) => (
    <button className={`kpi ${stat ? 'clickable' : ''}`} onClick={stat ? () => openClip(stat) : undefined} title={stat ? 'Voir les séquences vidéo associées' : undefined}>
      <span className="kpi-l">{label}</span><span className="kpi-v">{fmt(value as number)}</span>{sub && <span className="kpi-s">{sub}</span>}{stat && <span className="kpi-link">▶</span>}
    </button>)
  return (
    <div className="grid">
      <Card span={3}>
        <div className="kpis">
          {rt?.match_rating?.rating != null
            ? tile('Note moyenne /10', fmtRating(rt.match_rating.rating), `${rt.match_rating.rated_matches} matchs notés · meilleur : ${fmtRating(rt.match_rating.best?.rating)} vs ${rt.match_rating.best?.opponent ?? '?'}`)
            : tile('Buts + passes décisives', (t.goals ?? 0) + (t.assists ?? 0), t.xg != null || t.xa != null ? `xG + xA ${fmt((t.xg ?? 0) + (t.xa ?? 0))} · ${fmt(id.minutes)} min` : null)}
          {tile('Matchs', id.appearances, `${fmt(id.starts)} titularisations`)}
          {tile('Minutes', id.minutes, id.sub_appearances != null ? `${id.sub_appearances} entrées en jeu` : null)}
          {tile('Buts', t.goals, `xG ${fmt(t.xg)}`, 'goals')}
          {tile('Passes décisives', t.assists, `xA ${fmt(t.xa)}`, 'assists')}
          {tile('Passes réussies', t.passes_completed, passAcc)}
          {tile('Duels gagnés', t.duels_won, t.duels ? `sur ${t.duels}` : null, 'duels')}
          {tile('Occasions créées', t.key_passes, t.big_chances_created != null ? `${t.big_chances_created} grosses occasions` : 'passes clés', 'key_passes')}
          {tile('Contributions défensives', defContrib || null, 'tacles gagnés + interceptions + récupérations', 'recoveries')}
          {r.physical.available && tile('Vitesse max.', r.physical.top_speed_kmh, 'km/h (GPS)')}
          {r.physical.available && tile('Distance / match', r.physical.averages_by_type?.match?.total_distance_m != null ? Math.round(r.physical.averages_by_type.match.total_distance_m) : null, 'm (GPS)')}
        </div>
      </Card>
      {rt?.match_rating?.matches?.length > 0 && (
        <Card title="Notes match par match" span={3} sub="Note sur 10 de chaque match, même formule que le Match Center (formule gardien pour les gardiens). « — » : match sans actions localisées ou moins de 15 minutes.">
          <div style={{ overflowX: 'auto' }}>
            <table className="tbl">
              <thead><tr><th>Date</th><th>Phase</th><th>Adversaire</th><th>Lieu</th><th>Poste</th><th className="num">Minutes</th><th className="num">Note</th></tr></thead>
              <tbody>{rt.match_rating.matches.map((m: Any) => (
                <tr key={m.match_id}><td>{m.date ?? '—'}</td><td>{m.stage ?? '—'}</td><td>{m.opponent ?? '—'}</td>
                  <td>{String(m.venue ?? '').toLowerCase() === 'home' ? 'Domicile' : String(m.venue ?? '').toLowerCase() === 'away' ? 'Extérieur' : '—'}</td><td>{m.position ?? '—'}</td>
                  <td className="num">{fmt(m.minutes, 0)}</td>
                  <td className="num"><span className="rating-badge" style={{ background: rateColor(m.rating), padding: '1px 7px' }}>{fmtRating(m.rating)}</span></td></tr>))}
              </tbody>
            </table>
          </div>
        </Card>)}
      <Card title="Informations générales" sub="Identité et profil du joueur, tels qu'ils figurent dans les données importées.">
        <table className="tbl"><tbody>
          {[['Âge', id.age != null ? `${id.age} ans` : null], ['Date de naissance', id.birth_date], ['Nationalité', id.nationality], ['Club actuel', id.club],
            ['Poste principal', id.position], ['Postes secondaires', id.secondary_positions], ['Pied fort', id.foot], ['Taille', id.height_cm ? `${id.height_cm} cm` : null],
            ['Poids', id.weight_kg ? `${id.weight_kg} kg` : null], ['Numéro', id.shirt_number], ['Compétition', id.competition ?? id.league], ['Base des données', id.data_basis],
            ['Source de l’identité', id.wikidata_id ? <a href={`https://www.wikidata.org/wiki/${id.wikidata_id}`} target="_blank" rel="noreferrer">Wikidata {id.wikidata_id} (âge, taille, pied si absents des données importées)</a> : null]]
            .map(([k, v]) => <tr key={k as string}><td className="muted">{k}</td><td>{v ?? <span className="missing">non renseigné</span>}</td></tr>)}
        </tbody></table>
      </Card>
      <Card title="Historique des clubs (données importées)" sub="Clubs où le joueur apparaît dans les données ; ce n'est pas forcément toute sa carrière.">
        {id.club_history?.length ? <ul className="timeline-list">{id.club_history.map((h: Any, i: number) => <li key={i}><b>{h.club}</b> <span className="muted small">{h.from} → {h.to}</span></li>)}</ul>
          : <Empty>Aucun historique dans les fichiers importés.</Empty>}
        <div className="muted small">Construit uniquement à partir des lignes importées ; ce n'est pas une carrière complète.</div>
      </Card>
      <Card title="Fiabilité de la fiche" sub="Confiance accordée à cette fiche selon le volume, la cohérence et la source des données.">
        <Confidence c={r.confidence} />
        {prov && <div className="prov">
          <div className="small">Statistiques : {prov.statistics.matches} matchs · {fmt(prov.statistics.minutes)} min · complétude {prov.statistics.completeness_pct} %
            {prov.statistics.missing_fields.length > 0 && <span className="muted"> (manquants : {prov.statistics.missing_fields.join(', ')})</span>}</div>
          <div className="small">Événements : {prov.events.count} · GPS : {prov.gps.sessions} séances {prov.gps.vendors.length ? `(${prov.gps.vendors.join(', ')})` : ''}</div>
          <h4>Sources</h4>
          {prov.sources.map((s: Any) => <div key={s.file_id} className="small"><span className={`dc dc-${s.data_class}`}>{CLASS_LABEL[s.data_class] ?? s.data_class}</span> {s.filename} <span className="muted">· {s.source} · importé le {new Date(s.imported_at).toLocaleDateString('fr-FR')}</span></div>)}
        </div>}
      </Card>
    </div>
  )
}

function Technical({ r, rt, playerId }: { r: Any; rt: Any; playerId: number }) {
  const { m } = useMaps(playerId, { season: r.season })
  const comps = rt?.competences ?? []
  const radar = comps.filter((c: Any) => c.score != null).map((c: Any) => ({ c: c.competence, s: c.score }))
  return (
    <div className="grid">
      <Card title={`Profil au poste — ${rt?.role_label ?? ''}`} sub="Centile de chaque compétence face aux joueurs du même poste (50 = dans la moyenne, 90 = parmi les 10 % meilleurs). Ce n'est pas une note de match.">
        {radar.length >= 3 ? <ResponsiveContainer width="100%" height={300}><RadarChart data={radar} outerRadius="62%" margin={{ left: 36, right: 36 }}>
          <PolarGrid stroke="var(--grid)" /><PolarAngleAxis dataKey="c" tick={{ fill: 'var(--text-secondary)', fontSize: 10 }} />
          <PolarRadiusAxis domain={[0, 100]} tick={false} axisLine={false} />
          <Radar dataKey="s" name="Note" stroke="var(--series-1)" fill="var(--series-1)" fillOpacity={0.22} strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
          <Tooltip contentStyle={{ background: 'var(--surface-2)', border: '1px solid var(--border)' }} formatter={(v) => [`${v}e centile`, 'Compétence']} />
        </RadarChart></ResponsiveContainer> : <Empty>Moins de 3 compétences évaluables.</Empty>}
        {rt?.warning && <div className="warn small">⚠ {rt.warning}</div>}
        <div className="muted small">Groupe de référence : {rt?.pool_basis} · n = {rt?.pool_size} · ≥ {rt?.min_minutes} min. {rt?.minutes_note}</div>
      </Card>
      <Card title="Centiles par compétence" sub="Détail du profil : chaque compétence et les statistiques qui la composent, en centile face au même poste." span={2}>
        <div className="comp-grid">{comps.map((c: Any) => (
          <div key={c.competence} className={`comp ${c.score == null ? 'na' : ''}`}>
            <div className="comp-h"><span>{c.competence}</span><b>{c.score ?? 'n/é'}</b></div>
            {c.score != null ? <PercentileBar p={c.score} /> : <div className="muted small">Non évaluable</div>}
            {c.indicators.map((i: Any) => <div key={i.key} className="small muted">{i.label} : {fmt(i.value)} (p{fmt(i.percentile, 0)}, n={i.pool_n})</div>)}
            {c.note && <div className="small note">{c.note}</div>}
            {c.ai_estimate && <div className="small ai-est" title={c.ai_estimate.note}><span className="dc dc-ai_generated">IA vidéo</span> {c.ai_estimate.score}/100 · {c.ai_estimate.observations} situation(s)</div>}
          </div>))}</div>
      </Card>
      <Card title="Profil percentile (par 90 minutes, même poste)" sub="Chaque part = un indicateur ; plus elle est longue, mieux le joueur se classe face à son poste (100 = le meilleur)." span={3}>
        <Pizza metrics={r.statistical_profile ?? []} />
        <p className="small muted">Comparé aux joueurs du même groupe de postes ayant au moins {r.comparison?.min_minutes ?? 450} minutes ({r.comparison?.pool_size ?? 0} joueurs) dans les données importées : ce ne sont pas des percentiles de championnat complet si seuls quelques matchs sont importés.</p>
      </Card>
      <Card title="Indicateurs techniques (statistiques)" sub="Valeurs sur la saison et classement en percentile parmi les joueurs du même poste."><MetricTable rows={r.technical.metrics} /><div className="muted small">{r.technical.note}</div></Card>
      <Card title="Analyse offensive" sub="Ce que le joueur produit vers le but : tirs, xG, passes clés, dribbles." ><MetricTable rows={r.offense.metrics.slice(0, 14)} /><Claims items={r.offense.claims} /></Card>
      <Card title="Analyse défensive" sub="Ce que le joueur apporte sans ballon : duels, tacles, interceptions, récupérations."><MetricTable rows={r.defense.metrics} /></Card>
      <Card title="Indicateurs avancés (données d'événements)" sub="Indicateurs calculés à partir de chaque action localisée : progression, menace créée (xT), zones." span={3}>
        {!m ? <div className="loading">…</div> : m.available ? <Advanced rows={m.advanced} /> : <Empty>{m.reason}</Empty>}
        <div className="muted small">Survolez ⓘ pour la définition, la méthode et les limites. Les indicateurs « Indisponible » nécessitent des données absentes (tracking, données 360, lien passe → tir).</div>
      </Card>
    </div>
  )
}

function Development({ playerId, rt }: { playerId: number; rt: Any }) {
  const [tl, setTl] = useState<Any | null>(null)
  const [metric, setMetric] = useState('xg')
  const [per, setPer] = useState({ a_from: '', a_to: '', b_from: '', b_to: '' })
  const [cmp, setCmp] = useState<Any | null>(null)
  useEffect(() => { api.get(`/players/${playerId}/timeline`).then((t) => {
    setTl(t)
    if (t.available && t.matches.length >= 4) {
      const d = t.matches.map((m: Any) => m.date), h = Math.floor(d.length / 2)
      setPer({ a_from: d[0], a_to: d[h - 1], b_from: d[h], b_to: d[d.length - 1] })
    }
  }) }, [playerId])
  if (!tl) return <div className="loading">…</div>
  if (!tl.available) return <Empty>Aucune donnée match par match.</Empty>
  const keys = Object.keys(tl.matches[0]).filter((k) => !['date', 'season', 'opponent', 'venue', 'position'].includes(k))
  const run = () => api.get(`/players/${playerId}/compare-periods?${new URLSearchParams(per)}`).then(setCmp)
  return (
    <div className="grid">
      <Card title="Timeline match par match" sub="Évolution de l'indicateur choisi d'un match à l'autre." span={2} right={<select value={metric} onChange={(e) => setMetric(e.target.value)}>{keys.map((k) => <option key={k}>{k}</option>)}</select>}>
        <SeriesLine data={tl.matches} x="date" y={metric} name={metric} />
        <div className="small">{tl.position_changes.length ? <>Changements de poste : {tl.position_changes.map((c: Any) => <span key={c.date} className="pill">{c.date} : {c.from} → {c.to}{c.role_change ? ' (rôle)' : ''}</span>)}</> : 'Aucun changement de poste enregistré.'}</div>
        <div className="muted small">{tl.note}</div>
      </Card>
      <Card title="Régularité et progression" sub="Le joueur est-il constant ? Sa tendance monte-t-elle ou baisse-t-elle sur la période ?">
        {rt?.regularity && <div className="dev-ind"><b>{rt.regularity.index ?? '—'}</b><span>Indice de régularité</span><div className="muted small">{rt.regularity.method ?? rt.regularity.reason}</div></div>}
        {rt?.progression && <div className="dev-ind"><b>{rt.progression.index ?? '—'}</b><span>Indice de progression</span>
          <div className="small">{rt.progression.verdict ?? rt.progression.reason}</div>
          {rt.progression.details?.map((d: Any) => <div key={d.metric} className="small muted">{d.metric} : {fmt(d.before_p90)} → {fmt(d.after_p90)} /90 · d={d.effect_size_d} · p={d.p_value}</div>)}</div>}
      </Card>
      <Card title="Comparer deux périodes (avant / après)" sub="Comparez deux périodes (avant et après une blessure, un changement de coach…)." span={2}>
        <div className="filterbar">
          <span className="small">A</span><input type="date" value={per.a_from} onChange={(e) => setPer({ ...per, a_from: e.target.value })} /><input type="date" value={per.a_to} onChange={(e) => setPer({ ...per, a_to: e.target.value })} />
          <span className="small">B</span><input type="date" value={per.b_from} onChange={(e) => setPer({ ...per, b_from: e.target.value })} /><input type="date" value={per.b_to} onChange={(e) => setPer({ ...per, b_to: e.target.value })} />
          <button className="btn sm" onClick={run} disabled={Object.values(per).some((v) => !v)}>Comparer</button>
        </div>
        {cmp && (cmp.available ? <>
          <div className="small muted">A : {cmp.a.matches} matchs / {fmt(cmp.a.minutes)} min · B : {cmp.b.matches} matchs / {fmt(cmp.b.minutes)} min</div>
          <table className="tbl"><thead><tr><th>Indicateur /90</th><th className="num">A</th><th className="num">B</th><th className="num">Δ %</th><th className="num">p</th><th>Lecture</th></tr></thead>
            <tbody>{cmp.metrics.map((x: Any) => <tr key={x.key}><td>{x.label}</td><td className="num">{fmt(x.a_p90)}</td><td className="num">{fmt(x.b_p90)}</td>
              <td className={`num ${x.verdict === 'variation significative' ? (x.change_pct > 0 ? 'up' : 'down') : ''}`}>{x.change_pct != null ? `${x.change_pct > 0 ? '+' : ''}${fmt(x.change_pct, 0)}` : '—'}</td>
              <td className="num">{fmt(x.p_value)}</td><td className="small">{x.verdict}</td></tr>)}</tbody></table>
          <div className="muted small">{cmp.method} {cmp.caution}</div></> : <Empty>{cmp.reason}</Empty>)}
      </Card>
      <Card title="Par mois et par saison" sub="Moyennes regroupées par mois et par saison.">
        <table className="tbl"><thead><tr><th>Mois</th><th className="num">M</th><th className="num">Min</th><th className="num">xG /90</th><th className="num">Buts /90</th></tr></thead>
          <tbody>{tl.monthly.map((m: Any) => <tr key={m.month}><td>{m.month}</td><td className="num">{m.matches}</td><td className="num">{fmt(m.minutes)}</td><td className="num">{fmt(m.xg_p90)}</td><td className="num">{fmt(m.goals_p90)}</td></tr>)}</tbody></table>
        {tl.seasons.map((s: Any) => <div key={s.season} className="small">Saison {s.season} : {s.matches} matchs, {fmt(s.minutes)} min</div>)}
        <div className="exports">{['csv', 'xlsx', 'pdf'].map((f) => <DownloadButton key={f} className="btn ghost sm" path={`/exports/history/${playerId}?format=${f}`}>Historique {f.toUpperCase()}</DownloadButton>)}</div>
      </Card>
    </div>
  )
}

function Report({ playerId, season }: { playerId: number; season: string }) {
  const [rep, setRep] = useState<Any | null>(null)
  const [ai, setAi] = useState<Any | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { setRep(null); setAi(null); api.get(`/players/${playerId}/report?season=${season}`).then(setRep) }, [playerId, season])
  if (!rep) return <div className="loading">Rédaction du rapport…</div>
  return (
    <div className="grid">
      <Card span={2} title={`Rapport individuel — ${rep.player}`} sub="Rapport complet exportable, chaque phrase indique si c'est un fait, un calcul ou une interprétation." right={<DownloadButton className="btn ghost sm" path={`/exports/player-report/${playerId}?season=${season}`}>PDF</DownloadButton>}>
        <div className="muted small">{rep.writer_label}. Chaque affirmation est typée et accompagnée de sa preuve.</div>
        {Object.entries(rep.sections).map(([sec, items]: Any) => (
          <section key={sec} className="rep-sec"><h4>{sec}</h4>
            <ul className="claims">{items.map((c: Any, i: number) => (
              <li key={i}><span className={`kind ${c.missing ? 'k-miss' : `k-${{ observed: 'obs', calculated: 'calc', interpretation: 'int', hypothesis: 'hyp', prediction: 'pred' }[c.kind as string]}`}`}>{c.missing ? 'Donnée manquante' : c.kind_label}</span>{c.text}
                {c.evidence?.filter((e: Any) => e && (e.value != null || e.clips?.length)).map((e: Any, j: number) => (
                  <span key={j} className="evidence">{e.metric ?? e.stat}{e.value != null && typeof e.value !== 'object' ? ` = ${fmt(e.value)}` : ''}{e.percentile != null ? ` · p${fmt(e.percentile, 0)}` : ''}{e.clips?.length ? ` · ${e.clips.length} séquence(s)` : ''}</span>))}
              </li>))}</ul>
          </section>))}
      </Card>
      <Card title="Rédaction par IA" sub="Réécriture du rapport en langage naturel par Claude (optionnel, nécessite une clé payante).">
        <p className="small">Claude rédige un rapport professionnel à partir des seuls faits ci-contre. Les nombres absents des faits sont signalés. Nécessite votre clé Claude (Analyste IA → Clé Claude).</p>
        <button className="btn" disabled={!hasKey() || busy} onClick={async () => { setBusy(true); setAi(null); try { setAi(await writeReport(rep)) } catch (e) { setAi({ error: friendlyError(e) }) } setBusy(false) }}>{busy ? 'Rédaction…' : 'Générer la version IA'}</button>
        {!hasKey() && <div className="warn small">Ajoutez votre clé dans « Analyste IA → Clé Claude ».</div>}
        {ai?.text && <div className="ai-text"><span className="dc dc-ai_generated">Généré par IA</span> <span className="muted small">{ai.model} · {fmt(ai.usage.costUsd, 3)} $</span>
          {ai.unverified.length > 0 && <div className="warn small">Nombres absents des faits, à vérifier : {ai.unverified.join(', ')}</div>}
          {ai.text.split('\n').map((p: string, i: number) => p.trim() && <p key={i} className="small">{p}</p>)}
          <button className="btn ghost sm" onClick={() => saveBlob(new Blob([ai.text], { type: 'text/plain' }), `rapport_ia_${rep.player.replace(/\s+/g, '_')}.txt`)}>Télécharger (.txt)</button></div>}
        {ai?.error && <div className="error">{ai.error}</div>}
        <h4>Limites</h4><Limits items={rep.limits} />
      </Card>
    </div>
  )
}
