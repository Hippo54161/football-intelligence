import { useEffect, useState } from 'react'
import { api, fmt, type Any } from '../api'
import { GroupedBars, PassNetwork, SeriesLine } from '../charts'
import { Card, Claims, Confidence, Empty, Exports, Limits, MetricTable, Stat } from '../ui'

export default function ClubPage({ clubId, setClubId, openPlayer }: { clubId: number | null; setClubId: (id: number) => void; openPlayer: (id: number) => void }) {
  const [clubs, setClubs] = useState<Any[]>([])
  const [seasons, setSeasons] = useState<string[]>([])
  const [season, setSeason] = useState<string>('')
  const [r, setR] = useState<Any | null>(null)
  const [err, setErr] = useState('')
  const [fusion, setFusion] = useState<Any | null>(null)

  useEffect(() => { api.get('/clubs').then(setClubs); api.get('/seasons').then(setSeasons) }, [])
  useEffect(() => {
    if (!clubId) return
    setR(null); setErr('')
    api.get(`/clubs/${clubId}/analysis${season ? `?season=${season}` : ''}`).then(setR).catch((e) => setErr(String(e)))
    api.get(`/fusion/club/${clubId}`).then(setFusion)
  }, [clubId, season])

  return (
    <div>
      <div className="toolbar">
        <select value={clubId ?? ''} onChange={(e) => setClubId(+e.target.value)}>
          <option value="" disabled>Choisir un club…</option>
          {clubs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select value={season} onChange={(e) => setSeason(e.target.value)}>
          <option value="">Saison la plus récente</option>{seasons.map((s) => <option key={s}>{s}</option>)}
        </select>
        {r && <Exports kind="club" id={r.identity.id} season={r.season} />}
      </div>
      {!clubId && <Empty>Sélectionnez un club pour lancer l'analyse collective.</Empty>}
      {err && <div className="error">{err}</div>}
      {clubId && !r && !err && <div className="loading">Analyse en cours…</div>}
      {clubId && <VideoAnalyses clubId={clubId} />}
      {r && <ClubReport r={r} fusion={fusion} openPlayer={openPlayer} clubs={clubs} />}
    </div>
  )
}

function ClubReport({ r, fusion, openPlayer, clubs }: { r: Any; fusion: Any; openPlayer: (id: number) => void; clubs: Any[] }) {
  const id = r.identity
  const rec = id.record
  return (
    <div className="grid">
      <Card title={`${id.name} — ${r.season}`} sub="Bilan de la saison : résultats, buts et indicateurs clés calculés sur les matchs importés." span={2}>
        <div className="stats">
          {id.table_partial
            ? <Stat label="Championnat (matchs importés)" value={`${id.points} pts`}
                sub={`en ${id.table_played} match(s) de ${id.table_competition ?? 'championnat'} · pas le classement officiel : tous les matchs de la poule ne sont pas importés`} />
            : <Stat label="Classement" value={id.rank ? `${id.rank}e / ${id.teams_in_table}` : '—'} sub={`${id.points} pts${id.table_competition ? ` · ${id.table_competition}` : ''}`} />}
          <Stat label="Bilan" value={`${rec.won}V ${rec.drawn}N ${rec.lost}D`} sub={`${rec.gf} buts pour, ${rec.ga} contre`} />
          <Stat label="Domicile" value={`${id.home.points} pts`} sub={`${id.home.won}V ${id.home.drawn}N ${id.home.lost}D`} />
          <Stat label="Extérieur" value={`${id.away.points} pts`} sub={`${id.away.won}V ${id.away.drawn}N ${id.away.lost}D`} />
          <Stat label="Entraîneur" value={<span className="small">{id.coach ?? '—'}</span>} sub={id.league} />
        </div>
      </Card>
      <Card title="Indice de confiance" sub="Fiabilité de cette analyse selon la quantité et la qualité des données disponibles."><Confidence c={r.confidence} /></Card>

      <Card title="Analyse offensive" sub="Comment l'équipe crée et convertit ses occasions, par match." span={1.5}><MetricTable rows={r.offense.metrics} showMean /><Claims items={r.offense.claims} /></Card>
      <Card title="Analyse défensive" sub="Ce que l'équipe concède et comment elle récupère le ballon." span={1.5}><MetricTable rows={r.defense.metrics} showMean /><Claims items={r.defense.claims} /></Card>

      <Card title={`Matchs de la saison (${r.trends.matches.length})`} span={3}
        sub="Chaque match : phase, résultat, occasions créées et concédées (xG), possession et tirs. « Ouvrir » affiche le match dans le Match Center.">
        <div style={{ overflowX: 'auto' }}>
          <table className="tbl club-matches">
            <thead><tr><th>Date</th><th>Phase</th><th>Adversaire</th><th>Résultat</th><th className="num">xG pour</th><th className="num">xG contre</th>
              <th>Occasions</th><th className="num">Possession</th><th className="num">Tirs</th><th /></tr></thead>
            <tbody>{[...r.trends.matches].reverse().map((m: Any) => {
              const res = m.gf > m.ga ? 'V' : m.gf < m.ga ? 'D' : 'N'
              const tot = (m.xgf ?? 0) + (m.xga ?? 0) || 1
              return (
                <tr key={m.match_id}>
                  <td>{m.date}</td><td className="small">{m.stage ?? '—'}</td>
                  <td>{String(m.venue).toLowerCase() === 'home' ? 'vs' : '@'} <b>{m.opponent ?? '?'}</b></td>
                  <td><span className={`res res-${res}`}>{res}</span> <b>{m.gf}–{m.ga}</b></td>
                  <td className="num">{m.xgf != null ? fmt(m.xgf, 2) : '—'}</td><td className="num">{m.xga != null ? fmt(m.xga, 2) : '—'}</td>
                  <td>{m.xgf != null && m.xga != null
                    ? <div className="cmp-bar" title={`xG ${fmt(m.xgf, 2)} – ${fmt(m.xga, 2)}`} style={{ minWidth: 90 }}><i style={{ width: `${(m.xgf / tot) * 100}%`, background: 'var(--cat-1)' }} /><i style={{ width: `${(m.xga / tot) * 100}%`, background: 'var(--cat-2)' }} /></div>
                    : <span className="muted small">—</span>}</td>
                  <td className="num">{m.possession != null ? `${fmt(m.possession, 0)} %` : '—'}</td><td className="num">{m.shots ?? '—'}</td>
                  <td>{m.has_events && <button className="btn ghost sm" onClick={() => { localStorage.setItem('fi:open-match', String(m.match_id)); location.hash = '#match' }}>Ouvrir</button>}</td>
                </tr>)
            })}</tbody>
          </table>
        </div>
        <div className="legend-row small"><span><i className="sw" style={{ background: 'var(--cat-1)' }} />xG pour</span><span><i className="sw" style={{ background: 'var(--cat-2)' }} />xG contre</span>
          <span className="muted">V = victoire, N = nul, D = défaite (temps réglementaire et prolongation ; tirs au but non comptés)</span></div>
      </Card>
      <Card title="Forme : points par match (moyenne glissante sur 5 matchs)" sub="Points pris en moyenne sur les 5 derniers matchs ; une courbe qui monte = équipe en forme." span={2}>
        <SeriesLine data={r.trends.matches} x="date" y="points_roll5" name="Points / match (5 derniers)" refY={1.4} />
        <Claims items={r.trends.claims} />
      </Card>
      <Card title="Forces et faiblesses" sub="Indicateurs où l'équipe se situe nettement au-dessus ou en dessous de ses concurrents.">
        <h4 className="good-t">Forces (≥ p75)</h4>
        {r.strengths.length ? r.strengths.map((m: Any) => <div key={m.key} className="small">▲ {m.label} — p{fmt(m.percentile, 0)}</div>) : <div className="muted small">Aucun indicateur ≥ p75</div>}
        <h4 className="bad-t">Faiblesses (≤ p25)</h4>
        {r.weaknesses.length ? r.weaknesses.map((m: Any) => <div key={m.key} className="small">▼ {m.label} — p{fmt(m.percentile, 0)}</div>) : <div className="muted small">Aucun indicateur ≤ p25</div>}
      </Card>

      <Card title="Analyse tactique" sub="Style de jeu déduit des données : possession, verticalité, hauteur du bloc, pressing.">
        {r.tactical.formations.map((f: Any) => <div key={f.formation} className="small">Système {f.formation} : {f.matches} match(s)</div>)}
        <Claims items={r.tactical.claims} />
        <Limits items={r.tactical.unavailable} />
      </Card>
      <Card title="Réseau de passes (données d'événements)" sub="Position moyenne des joueurs ; plus le trait est épais, plus ils se font de passes." span={2}>
        {r.tactical.pass_network.available ? <><PassNetwork net={r.tactical.pass_network} /><div className="muted small">{r.tactical.pass_network.method}</div></>
          : <Empty>{r.tactical.pass_network.reason}</Empty>}
      </Card>

      <Card title="Effectif" sub="Joueurs utilisés : temps de jeu, postes et contributions principales." span={3}>
        <Squad s={r.squad} openPlayer={openPlayer} />
      </Card>

      <Card title="Physique collectif (GPS)" sub="Distance, intensité et sprints de l'équipe, issus des fichiers GPS importés." span={2}>
        {r.physical.available ? <Physical p={r.physical} /> : <Empty>{r.physical.reason}</Empty>}
      </Card>
      <Card title="Comparaison avec les concurrents" sub="L'équipe face aux autres clubs de la même compétition, indicateur par indicateur.">
        <table className="tbl"><thead><tr><th>Indicateur</th><th className="num">Club</th><th className="num">Ligue</th><th className="num">Top 3</th></tr></thead>
          <tbody>{r.comparison.metrics.map((m: Any) => <tr key={m.key}><td>{m.label}</td><td className="num">{fmt(m.club)}</td><td className="num muted">{fmt(m.league_mean)}</td><td className="num muted">{fmt(m.top3_mean)}</td></tr>)}</tbody></table>
      </Card>

      <Card title="Classement du championnat (calculé à partir des matchs importés)" sub="Classement recalculé uniquement avec les matchs présents dans l'application." span={2}>
        <table className="tbl"><thead><tr><th>#</th><th>Club</th><th className="num">J</th><th className="num">V</th><th className="num">N</th><th className="num">D</th><th className="num">Diff</th><th className="num">Pts</th></tr></thead>
          <tbody>{r.league_table.map((t: Any) => <tr key={t.club_id} className={t.club_id === id.id ? 'hl' : ''}><td>{t.rank}</td><td>{t.club}</td><td className="num">{t.played}</td><td className="num">{t.won}</td><td className="num">{t.drawn}</td><td className="num">{t.lost}</td><td className="num">{t.gd}</td><td className="num"><b>{t.pts}</b></td></tr>)}</tbody></table>
      </Card>
      <Card title="Recommandations" sub="Pistes d'amélioration tirées des forces et faiblesses ; ce sont des interprétations, pas des faits.">
        <Claims items={r.recommendations} />
        <Predict clubId={id.id} clubs={clubs} />
      </Card>

      <Card title="Fusion : style de jeu × intensité physique" sub="Croise les données de match et le GPS pour relier le style de jeu à l'effort physique." span={2}>
        {fusion?.correlations?.length ? <Claims items={fusion.correlations.map((c: Any) => c.claim)} /> : <Empty>Corrélations non calculées.</Empty>}
        <Limits items={fusion?.limits} />
      </Card>
      <Card title="Limites méthodologiques" sub="Ce que les données ne permettent pas de conclure."><Limits items={r.limits} /></Card>
    </div>
  )
}

function Squad({ s, openPlayer }: { s: Any; openPlayer: (id: number) => void }) {
  if (!s.players?.length) return <Empty>{s.note ?? 'Aucune statistique individuelle.'}</Empty>
  const tag = (pid: number) => [
    s.key_players.includes(pid) && <span key="k" className="tag t1">Indispensable</span>,
    s.top_performers.includes(pid) && <span key="t" className="tag t2">Top performance</span>,
    s.progressing.includes(pid) && <span key="p" className="tag t3">En progression</span>,
    s.declining?.includes(pid) && <span key="d" className="tag t4">En baisse</span>,
    s.struggling.includes(pid) && <span key="s" className="tag t4">En difficulté</span>,
  ]
  return (
    <>
      <div className="stats">{Object.entries(s.depth).map(([g, d]: Any) => (
        <Stat key={g} label={`Profondeur ${g}`} value={`${d.regulars} réguliers`} sub={`${d.players} joueurs · percentile moyen ${fmt(d.avg_percentile, 0)}`} />
      ))}</div>
      <table className="tbl">
        <thead><tr><th>Joueur</th><th>Poste</th><th className="num">Âge</th><th className="num">Minutes</th><th className="num">% temps</th><th className="num">Buts</th><th className="num">PD</th><th className="num">xG+xA /90</th><th>Percentile profil</th><th /></tr></thead>
        <tbody>{s.players.map((p: Any) => (
          <tr key={p.player_id} className="click" onClick={() => openPlayer(p.player_id)}>
            <td><b>{p.name}</b></td><td>{p.position}</td><td className="num">{fmt(p.age)}</td><td className="num">{fmt(p.minutes)}</td>
            <td className="num">{fmt(p.minutes_share, 0)}</td><td className="num">{fmt(p.goals)}</td><td className="num">{fmt(p.assists)}</td>
            <td className="num">{fmt(p.xg_xa_p90)}</td><td>{p.profile_percentile !== null ? `p${fmt(p.profile_percentile, 0)}` : '—'}</td><td>{tag(p.player_id)}</td>
          </tr>
        ))}</tbody>
      </table>
      <div className="muted small">{s.method} Cliquez sur un joueur pour ouvrir son dossier individuel.</div>
    </>
  )
}

function Physical({ p }: { p: Any }) {
  const rows = Object.entries(p.match_by_position).map(([g, v]: Any) => ({ label: g, total: v.total_distance_m, hsr: v.hsr_distance_m }))
  return (
    <>
      <div className="stats">
        {Object.entries(p.by_type).map(([t, v]: Any) => <Stat key={t} label={t === 'match' ? 'Matchs' : t === 'training' ? 'Entraînements' : t} value={`${fmt(v.total_distance_m, 0)} m`} sub={`${v.sessions} séances · HSR ${fmt(v.hsr_distance_m, 0)} m`} />)}
        {p.starters && <Stat label="Titulaires (≥ 60 min)" value={`${fmt(p.starters.total_distance_m, 0)} m`} sub={`${p.starters.sessions} séances`} />}
        {p.substitutes && <Stat label="Remplaçants" value={`${fmt(p.substitutes.total_distance_m, 0)} m`} sub={`${p.substitutes.sessions} séances`} />}
      </div>
      {rows.length > 0 && <><h4>Distance moyenne par poste en match</h4><GroupedBars data={rows} keys={[{ key: 'total', name: 'Distance totale (m)' }]} />
        <GroupedBars data={rows} keys={[{ key: 'hsr', name: 'Haute intensité (m)' }]} /></>}
      <div className="muted small">{p.note}</div>
    </>
  )
}

function Predict({ clubId, clubs }: { clubId: number; clubs: Any[] }) {
  const [opp, setOpp] = useState<number | ''>('')
  const [p, setP] = useState<Any | null>(null)
  const [err, setErr] = useState('')
  const run = () => api.get(`/predict?home=${clubId}&away=${opp}`).then(setP).catch((e) => setErr(String(e)))
  return (
    <div className="predict">
      <h4>Probabilités de résultat (domicile)</h4>
      <div className="form-row">
        <select value={opp} onChange={(e) => setOpp(+e.target.value)}><option value="">Adversaire…</option>
          {clubs.filter((c) => c.id !== clubId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <button className="btn sm" disabled={!opp} onClick={run}>Estimer</button>
      </div>
      {err && <div className="error">{err}</div>}
      {p && <>
        <div className="probs">
          <div><b>{fmt(p.probabilities.home_win, 0)} %</b><span>Victoire</span><em>{p.interval_90.home_win.join('–')} %</em></div>
          <div><b>{fmt(p.probabilities.draw, 0)} %</b><span>Nul</span><em>{p.interval_90.draw.join('–')} %</em></div>
          <div><b>{fmt(p.probabilities.away_win, 0)} %</b><span>Défaite</span><em>{p.interval_90.away_win.join('–')} %</em></div>
        </div>
        <div className="small">Scores les plus probables : {p.top_scores.slice(0, 4).map((s: Any) => `${s.score} (${fmt(s.probability, 1)} %)`).join(' · ')}</div>
        <div className="muted small">{p.method} {p.data_used}. Hypothèses : {p.assumptions.join(' ; ')}. {p.limits}</div>
      </>}
    </div>
  )
}

function VideoAnalyses({ clubId }: { clubId: number }) {
  const [list, setList] = useState<Any[] | null>(null)
  useEffect(() => { setList(null); api.get(`/clubs/${clubId}/video-analyses`).then(setList).catch(() => setList([])) }, [clubId])
  if (!list?.length) return null
  return (
    <>
      {list.map((a) => {
        const rows: [string, string, string][] = [
          ['Possession estimée (joueur le plus proche du ballon)', a.possession_us != null ? `${a.possession_us} %` : '—', a.possession_them != null ? `${a.possession_them} %` : '—'],
          ['Joueurs visibles par image (moyenne)', fmt(a.us.visible_per_frame, 1), fmt(a.them.visible_per_frame, 1)],
          ['Pistes de joueurs (≥ 3 détections)', String(a.us.tracks ?? '—'), String(a.them.tracks ?? '—')],
          ['Temps de suivi cumulé', `${a.us.player_seconds ?? '—'} s`, `${a.them.player_seconds ?? '—'} s`],
          ['Durée moyenne d\'une piste', `${fmt(a.us.mean_track_s, 1)} s`, `${fmt(a.them.mean_track_s, 1)} s`],
          ['Piste la plus longue', `${a.us.longest_track_s ?? '—'} s`, `${a.them.longest_track_s ?? '—'} s`],
        ]
        return (
          <Card key={a.video_id} title={`Analyse vidéo automatique — ${a.venue === 'home' ? 'vs' : '@'} ${a.opponent}, ${a.date}`} sub="Résultats de la détection automatique sur la vidéo : positions, possession estimée et zones d'activité." span={3}>
            <p className="small muted">{a.competition} · {a.frames} images analysées ({a.fps}/s) · ballon détecté sur {a.ball_detections} images · source : détection vidéo automatique (vidéo « {a.video} »).</p>
            <div className="heat-row">
              <div style={{ overflowX: 'auto' }}>
                <table className="tbl">
                  <thead><tr><th>Indicateur (estimation)</th><th><i className="sw" style={{ background: a.us.color }} />Nous</th><th><i className="sw" style={{ background: a.them.color }} />{a.opponent}</th></tr></thead>
                  <tbody>{rows.map(([l, u, t]) => <tr key={l}><td>{l}</td><td>{u}</td><td>{t}</td></tr>)}</tbody>
                </table>
              </div>
              {!!a.timeline?.length && (
                <div style={{ overflowX: 'auto' }}>
                  <table className="tbl">
                    <thead><tr><th>Tranche (temps vidéo)</th><th>Possession nous / eux</th><th>Joueurs visibles nous / eux</th><th>Ballon vu</th></tr></thead>
                    <tbody>{a.timeline.map((b: Any) => (
                      <tr key={b.label}><td>{b.label}</td><td>{b.possession_us != null ? `${b.possession_us} % / ${b.possession_them} %` : '—'}</td>
                        <td>{fmt(b.visible_us, 1)} / {fmt(b.visible_them, 1)}</td><td>{b.ball} %</td></tr>))}</tbody>
                  </table>
                </div>)}
            </div>
            <Limits items={[
              `Possession estimée sur ${a.possession_frames} images où le ballon est détecté près d'un joueur, distances mesurées dans l'image : ordre de grandeur, pas une statistique officielle.`,
              'Pistes : un joueur peut être découpé en plusieurs pistes (caméra mobile, occlusions) ; elles ne sont pas rattachées à des joueurs nommés.',
              a.calibrated ? 'Caméra calibrée : positions en mètres disponibles dans la vidéo.' : 'Caméra non calibrée : pas de positions sur le terrain, de distances ni de vitesses.',
            ]} />
          </Card>
        )
      })}
    </>
  )
}
