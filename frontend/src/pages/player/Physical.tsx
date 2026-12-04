import { useEffect, useState } from 'react'
import { api, fmt, type Any } from '../../api'
import { AcwrChart, GroupedBars, SeriesLine, SpeedCurve, Track, ZoneBars } from '../../charts'
import { Card, Claims, Empty, Limits, Stat } from '../../ui'

export function PhysicalPerformance({ p }: { p: Any }) {
  if (!p.available) return <Empty>{p.reason}</Empty>
  const matches = p.sessions.filter((s: Any) => s.type === 'match')
  const avg = p.averages_by_type
  const cmp = ['total_distance_m', 'hsr_distance_m', 'sprints', 'accelerations', 'decelerations'].map((k) => ({
    label: { total_distance_m: 'Distance (×100 m)', hsr_distance_m: 'HSR (×10 m)', sprints: 'Sprints', accelerations: 'Accél.', decelerations: 'Décél.' }[k],
    match: avg.match?.[k] != null ? +(avg.match[k] / (k === 'total_distance_m' ? 100 : k === 'hsr_distance_m' ? 10 : 1)).toFixed(1) : null,
    training: avg.training?.[k] != null ? +(avg.training[k] / (k === 'total_distance_m' ? 100 : k === 'hsr_distance_m' ? 10 : 1)).toFixed(1) : null,
  }))
  return (
    <div className="grid">
      <Card span={3}><div className="stats">
        {avg.match && <Stat label={`Matchs (${avg.match.sessions})`} value={`${fmt(avg.match.total_distance_m, 0)} m`} sub={`HSR ${fmt(avg.match.hsr_distance_m, 0)} m · ${fmt(avg.match.distance_per_min, 0)} m/min`} />}
        {avg.training && <Stat label={`Entraînements (${avg.training.sessions})`} value={`${fmt(avg.training.total_distance_m, 0)} m`} sub={`HSR ${fmt(avg.training.hsr_distance_m, 0)} m`} />}
        <Stat label="Vitesse max. mesurée" value={`${fmt(p.top_speed_kmh, 1)} km/h`} sub={`${p.sessions_count} séances`} />
        <Stat label="Sprints / match" value={fmt(avg.match?.sprints, 1)} sub={`RHIE ${fmt(avg.match?.rhie_bouts, 1)}`} />
        <Stat label="Disponibilité" value={`${p.availability.sessions_last_28d} séances`} sub="sur 28 jours" />
      </div></Card>
      <Card title="1 · Distance parcourue par match" sub="Kilomètres parcourus à chaque match, d'après le GPS."><SeriesLine data={matches} x="date" y="total_distance_m" name="Distance (m)" height={200} /></Card>
      <Card title="2 · Vitesse maximale par match" sub="Pointe de vitesse atteinte à chaque match."><SeriesLine data={matches} x="date" y="max_speed_kmh" name="Vmax (km/h)" height={200} /></Card>
      <Card title="3 · Nombre de sprints" sub="Efforts au-dessus du seuil de sprint, match par match."><SeriesLine data={matches} x="date" y="sprints" name="Sprints" height={200} /></Card>
      <Card title="4 · Accélérations et décélérations par match" sub="Changements de rythme intenses : ils fatiguent autant que la distance." span={2}>
        <GroupedBars data={matches.map((s: Any) => ({ label: s.date?.slice(5), acc: s.accelerations, dec: s.decelerations }))} keys={[{ key: 'acc', name: 'Accélérations' }, { key: 'dec', name: 'Décélérations' }]} />
      </Card>
      <Card title="7 · Entraînement vs compétition" sub="La charge à l'entraînement prépare-t-elle à l'intensité des matchs ?"><GroupedBars data={cmp} keys={[{ key: 'match', name: 'Match (moy.)' }, { key: 'training', name: 'Entraînement (moy.)' }]} /></Card>
      <Card title={`5 · Évolution de la charge — ACWR (${p.load.metric})`} sub="Charge des 7 derniers jours rapportée aux 28 derniers ; entre 0,8 et 1,3 = zone habituelle, au-delà = hausse brutale." span={2}>
        {p.load.available ? <AcwrChart daily={p.load.daily} /> : <Empty>Indisponible</Empty>}<div className="muted small">{p.load.limits}</div>
      </Card>
      <Card title={`Variations inhabituelles (${p.anomalies.length})`} sub="Séances nettement au-dessus ou en dessous des habitudes du joueur.">
        <ul className="alerts">{p.anomalies.slice(-8).reverse().map((a: Any, i: number) => (
          <li key={i}><span className={`badge ${a.direction === 'hausse' ? 's-partial' : 's-failed'}`}>{a.direction}</span> {a.date} · {a.session_label} — {a.message}</li>))}</ul>
        <div className="muted small">{p.disclaimer}</div>
      </Card>
    </div>
  )
}

export function GpsTracking({ p, playerId, clubId }: { p: Any; playerId: number; clubId: number | null }) {
  const ts = p.available ? p.sessions.filter((s: Any) => s.data_kind === 'timeseries') : []
  const [sid, setSid] = useState<number | null>(ts.length ? ts[ts.length - 1].id : null)
  const [sess, setSess] = useState<Any | null>(null)
  useEffect(() => { if (sid) api.get(`/gps/sessions/${sid}`).then(setSess) }, [sid])
  return (
    <div className="grid">
      {!ts.length && <Card span={3}><Empty>Aucune série temporelle GPS (seulement des résumés fabricant) : pas de courbe de vitesse ni de trajectoire.</Empty></Card>}
      {ts.length > 0 && <>
        <Card span={3}><div className="toolbar" style={{ margin: 0 }}>
          <span className="small">Séance :</span>
          <select value={sid ?? ''} onChange={(e) => setSid(+e.target.value)}>{ts.map((s: Any) => <option key={s.id} value={s.id}>{s.date} · {s.type} · {s.vendor}</option>)}</select>
          {sess && <span className="muted small">{fmt(sess.sample_rate_hz)} Hz · {sess.available_variables.join(', ')}</span>}
        </div></Card>
        {sess && <>
          <Card title="Courbe de vitesse" sub="Vitesse du joueur seconde par seconde pendant la séance." span={2}><SpeedCurve display={sess.display} /></Card>
          <Card title="Trajectoire GPS" sub="Tracé des déplacements pendant la séance."><Track display={sess.display} /><div className="muted small">{sess.metrics.notes?.join(' · ')}</div></Card>
          <Card title="6 · Répartition de l'intensité (zones de vitesse)" sub="Part de la distance parcourue dans chaque zone de vitesse, de la marche au sprint.">{sess.metrics.speed_zones ? <ZoneBars zones={sess.metrics.speed_zones} /> : <Empty>—</Empty>}</Card>
          <Card title={`Distance par période (${sess.metrics.period_basis ?? ''})`}>
            <GroupedBars data={(sess.metrics.periods ?? []).map((x: Any) => ({ label: x.label, d: x.distance_m }))} keys={[{ key: 'd', name: 'Distance (m)' }]} />
          </Card>
          <Card title="Indicateurs de la séance" sub="Chiffres clés de la séance sélectionnée."><div className="small">
            {fmt(sess.metrics.total_distance_m, 0)} m · {fmt(sess.metrics.distance_per_min, 0)} m/min · Vmax {fmt(sess.metrics.max_speed_kmh, 1)} km/h · moy. {fmt(sess.metrics.avg_speed_kmh, 1)} km/h<br />
            {fmt(sess.metrics.sprints)} sprints ({fmt(sess.metrics.sprint_distance_m, 0)} m) · HSR {fmt(sess.metrics.hsr_distance_m, 0)} m · {fmt(sess.metrics.accelerations)} acc. / {fmt(sess.metrics.decelerations)} déc. · RHIE {fmt(sess.metrics.rhie_bouts)}<br />
            PlayerLoad {fmt(sess.metrics.player_load)} {sess.metrics.player_load_note ? `(${sess.metrics.player_load_note})` : `· ${fmt(sess.metrics.player_load_per_min)} /min`}<br />
            {sess.metrics.heart_rate ? <>FC moy. {fmt(sess.metrics.heart_rate.mean_bpm, 0)} · max {fmt(sess.metrics.heart_rate.max_measured_bpm, 0)} bpm <span className="muted">{sess.metrics.heart_rate.hrv_note}</span></> : 'Pas de fréquence cardiaque dans ce fichier.'}
            <div className="muted">Seuils : sprint ≥ {sess.thresholds?.sprint_kmh} km/h, HSR ≥ {sess.thresholds?.hsr_kmh} km/h, acc ≥ {sess.thresholds?.acc_ms2} m/s².</div>
          </div></Card>
        </>}
      </>}
      <Fusion playerId={playerId} clubId={clubId} />
    </div>
  )
}

function Fusion({ playerId, clubId }: { playerId: number; clubId: number | null }) {
  const [matches, setMatches] = useState<Any[]>([])
  const [mid, setMid] = useState<number | ''>('')
  const [f, setF] = useState<Any | null>(null)
  useEffect(() => { if (clubId) api.get(`/matches?club_id=${clubId}`).then(setMatches) }, [clubId])
  useEffect(() => { if (mid) api.get(`/fusion/player?player_id=${playerId}&match_id=${mid}`).then(setF) }, [mid, playerId])
  return (
    <Card title="Synchronisation GPS × événements × vidéo (par match)" sub="Relie l'effort physique aux actions de match et aux séquences vidéo, sur la même chronologie." span={3}>
      <select value={mid} onChange={(e) => setMid(+e.target.value)}><option value="">Choisir un match…</option>
        {matches.map((m) => <option key={m.id} value={m.id}>{m.date} · {m.home} {m.score ?? ''} {m.away}</option>)}</select>
      {f && <div className="grid inner" style={{ marginTop: 12 }}>
        <div><h4>Sources</h4><div className="small">Stats {f.sources.statistics ? '✓' : '✗'} · GPS {f.sources.gps ? '✓' : '✗'} · {f.sources.events} événements · {f.sources.videos} vidéo(s)</div>
          {f.combined?.minutes !== undefined && <div className="small">{fmt(f.combined.total_distance_m, 0)} m · HSR {fmt(f.combined.hsr_distance_m, 0)} m · xG+xA {fmt(f.combined.xg_xa)} · xG+xA / km HSR <b>{fmt(f.combined.xg_xa_per_hsr_km)}</b></div>}
          <Claims items={f.claims} /></div>
        <div><h4>Synchronisation : {f.synchronization.status}</h4>{f.synchronization.message && <div className="warn small">{f.synchronization.message}</div>}
          {f.synchronization.by_type && <table className="tbl"><thead><tr><th>Action</th><th className="num">n</th><th className="num">% après sprint</th><th className="num">Vitesse</th></tr></thead>
            <tbody>{f.synchronization.by_type.map((t: Any) => <tr key={t.type}><td>{t.type}</td><td className="num">{t.events}</td><td className="num">{fmt(t.after_sprint_pct, 0)}</td><td className="num">{fmt(t.mean_speed_kmh, 1)}</td></tr>)}</tbody></table>}</div>
        <div><h4>Limites</h4><Limits items={f.limits} /></div>
      </div>}
    </Card>
  )
}
