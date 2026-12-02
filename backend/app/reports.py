"""Report export: JSON, CSV, Excel, PDF. Exports carry metrics, typed claims,
confidence and methodological limits — never just numbers without context."""
from __future__ import annotations

import io
import json
from datetime import datetime

import pandas as pd

SECTION_TITLES_PLAYER = [
    ("identity", "1. Identité"), ("statistical_profile", "2. Profil statistique"), ("offense", "3. Analyse offensive"),
    ("defense", "4. Analyse défensive"), ("technical", "5. Analyse technique"), ("tactical", "6. Analyse tactique"),
    ("physical", "7. Analyse physique"), ("evolution", "8. Évolution"), ("comparison", "9. Comparaisons"),
    ("strengths", "10. Forces"), ("weaknesses", "10. Faiblesses"), ("progression", "11. Axes de progression"),
    ("scouting", "12. Conclusion de scouting"), ("confidence", "13. Indice de confiance"),
]
SECTION_TITLES_CLUB = [
    ("identity", "1. Présentation du club"), ("summary", "2. Bilan statistique"), ("offense", "3. Analyse offensive"),
    ("defense", "4. Analyse défensive"), ("tactical", "5. Analyse tactique"), ("squad", "6. Analyse de l'effectif"),
    ("physical", "7. Analyse physique collective"), ("comparison", "8. Comparaison avec les concurrents"),
    ("strengths", "9. Forces"), ("weaknesses", "9. Faiblesses"), ("trends", "10. Tendances"),
    ("recommendations", "11. Recommandations"), ("confidence", "12. Indice de confiance"),
]


def _metric_rows(report: dict) -> list[dict]:
    rows = []

    def add(section, items):
        for m in items or []:
            if isinstance(m, dict) and "key" in m and "value" in m:
                rows.append({"section": section, "key": m["key"], "label": m.get("label"), "value": m["value"],
                             "percentile": m.get("percentile"), "pool_n": m.get("pool_n")})
    for sec in ("offense", "defense", "technical"):
        add(sec, (report.get(sec) or {}).get("metrics"))
    add("summary", report.get("summary"))
    add("statistical_profile", report.get("statistical_profile"))
    return rows


def _claims(report: dict) -> list[dict]:
    out = []

    def walk(node, path):
        if isinstance(node, dict):
            if "kind" in node and "text" in node and "kind_label" in node:
                out.append({"section": path, "type": node["kind_label"], "text": node["text"]})
                return
            for k, v in node.items():
                walk(v, f"{path}.{k}" if path else k)
        elif isinstance(node, list):
            for v in node:
                walk(v, path)
    walk(report, "")
    return out


def to_json(report: dict) -> bytes:
    return json.dumps(report, ensure_ascii=False, indent=2, default=str).encode()


def to_csv(report: dict) -> bytes:
    return pd.DataFrame(_metric_rows(report)).to_csv(index=False).encode("utf-8-sig")


def to_xlsx(report: dict) -> bytes:
    buf = io.BytesIO()
    ident = report.get("identity", {})
    with pd.ExcelWriter(buf, engine="openpyxl") as xw:
        pd.DataFrame([{k: v for k, v in ident.items() if not isinstance(v, (dict, list))}]).T.rename(columns={0: "valeur"}).to_excel(xw, sheet_name="Identité")
        pd.DataFrame(_metric_rows(report)).to_excel(xw, sheet_name="Métriques", index=False)
        pd.DataFrame(_claims(report)).to_excel(xw, sheet_name="Affirmations typées", index=False)
        conf = report.get("confidence", {})
        pd.DataFrame([{"score": conf.get("score"), "niveau": conf.get("level"), **conf.get("components", {}),
                       "sources": ", ".join(conf.get("sources", [])), "plafonds": "; ".join(conf.get("caps", [])),
                       "méthode": conf.get("method")}]).T.to_excel(xw, sheet_name="Confiance")
        pd.DataFrame({"limite": report.get("limits", [])}).to_excel(xw, sheet_name="Limites", index=False)
        if report.get("type") == "club":
            pd.DataFrame(report.get("league_table", [])).to_excel(xw, sheet_name="Classement", index=False)
            pd.DataFrame((report.get("squad") or {}).get("players", [])).to_excel(xw, sheet_name="Effectif", index=False)
        if (report.get("physical") or {}).get("sessions") and isinstance(report["physical"]["sessions"], list):
            pd.DataFrame(report["physical"]["sessions"]).to_excel(xw, sheet_name="GPS", index=False)
        ev = report.get("evolution") or {}
        if ev.get("matches"):
            pd.DataFrame(ev["matches"]).to_excel(xw, sheet_name="Match par match", index=False)
    return buf.getvalue()


def to_pdf(report: dict) -> bytes:
    from reportlab.graphics.charts.barcharts import HorizontalBarChart
    from reportlab.graphics.shapes import Drawing
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.lib.units import cm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=1.6 * cm, rightMargin=1.6 * cm, topMargin=1.5 * cm, bottomMargin=1.5 * cm)
    ss = getSampleStyleSheet()
    body = ss["BodyText"]
    body.fontSize = 9
    h1, h2 = ss["Title"], ss["Heading2"]
    ident = report.get("identity", {})
    kind = report.get("type")
    title = f"{'CLUB' if kind == 'club' else 'PLAYER'} INTELLIGENCE — {ident.get('name', '')}"
    el = [Paragraph(title, h1),
          Paragraph(f"Saison {report.get('season') or '—'} · généré le {datetime.now():%d/%m/%Y %H:%M}", body)]
    conf = report.get("confidence", {})
    el.append(Paragraph(f"<b>Indice de confiance : {conf.get('score')}/100 ({conf.get('level')})</b> — sources : "
                        f"{', '.join(conf.get('sources', []))}", body))
    for c in conf.get("caps", []):
        el.append(Paragraph(f"⚠ {c}", body))
    el.append(Spacer(1, 8))

    def table(rows, header):
        t = Table([header] + rows, repeatRows=1, hAlign="LEFT")
        t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1f2a37")),
                               ("TEXTCOLOR", (0, 0), (-1, 0), colors.white), ("FONTSIZE", (0, 0), (-1, -1), 8),
                               ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#c7ccd4")),
                               ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f3f5f8")])]))
        return t

    def fmt(v):
        if v is None:
            return "—"
        return f"{v:.2f}" if isinstance(v, float) else str(v)

    titles = SECTION_TITLES_CLUB if kind == "club" else SECTION_TITLES_PLAYER
    for key, label in titles:
        node = report.get(key)
        if node is None:
            continue
        el.append(Paragraph(label, h2))
        if key == "identity":
            rows = [[k, fmt(v)] for k, v in node.items() if not isinstance(v, (dict, list)) and v is not None]
            el.append(table(rows, ["Champ", "Valeur"]))
            continue
        if key == "confidence":
            rows = [[k, fmt(v)] for k, v in node.get("components", {}).items()]
            el.append(table(rows, ["Composante", "Score /100"]))
            el.append(Paragraph(node.get("method", ""), body))
            continue
        metrics = node if isinstance(node, list) and node and isinstance(node[0], dict) and "value" in node[0] else \
            (node.get("metrics") if isinstance(node, dict) else None)
        if metrics and isinstance(metrics, list) and metrics and "value" in metrics[0]:
            el.append(table([[m.get("label"), fmt(m.get("value")), fmt(m.get("percentile")),
                              fmt(m.get("league_mean", m.get("pool_n")))] for m in metrics[:30]],
                            ["Indicateur", "Valeur", "Percentile", "Moy. ligue / n"]))
            if key == "comparison" or (kind == "player" and key == "statistical_profile"):
                pass
        if isinstance(node, dict) and node.get("available") is False:
            el.append(Paragraph(f"<i>{node.get('reason', 'Indisponible')}</i>", body))
        if isinstance(node, dict) and node.get("note"):
            el.append(Paragraph(f"<i>{node['note']}</i>", body))
        if key == "comparison" and isinstance(node, dict) and node.get("radar"):
            radar = [m for m in node["radar"] if m.get("percentile") is not None]
            if radar:
                d = Drawing(460, 16 * len(radar) + 30)
                bc = HorizontalBarChart()
                bc.x, bc.y, bc.height, bc.width = 150, 10, 16 * len(radar), 290
                bc.data = [[m["percentile"] for m in radar]]
                bc.categoryAxis.categoryNames = [m["label"][:32] for m in radar]
                bc.categoryAxis.labels.fontSize = 7
                bc.valueAxis.valueMin, bc.valueAxis.valueMax, bc.valueAxis.valueStep = 0, 100, 20
                bc.bars[0].fillColor = colors.HexColor("#2f6fdb")
                d.add(bc)
                el.append(Paragraph("Percentiles sur le profil de poste", body))
                el.append(d)
            sims = node.get("similar_players") or []
            if sims:
                el.append(table([[s["name"], s.get("club") or "—", fmt(s.get("age")), fmt(s["similarity"])] for s in sims],
                                ["Profil similaire", "Club", "Âge", "Similarité %"]))
        if key == "squad" and isinstance(node, dict) and node.get("players"):
            el.append(table([[p["name"], p.get("position") or "—", fmt(p.get("minutes")), fmt(p.get("minutes_share")),
                              fmt(p.get("profile_percentile"))] for p in node["players"][:25]],
                            ["Joueur", "Poste", "Minutes", "% temps", "Percentile profil"]))
        claims = []
        if isinstance(node, list) and node and isinstance(node[0], dict) and "kind_label" in node[0]:
            claims = node
        elif isinstance(node, dict):
            claims = node.get("claims", [])
        for c in claims:
            el.append(Paragraph(f"<b>[{c['kind_label']}]</b> {c['text']}", body))
        if isinstance(node, list) and node and isinstance(node[0], dict) and "percentile" in node[0] and key in ("strengths", "weaknesses"):
            for m in node:
                el.append(Paragraph(f"• {m['label']} — percentile {fmt(m['percentile'])}", body))
    el.append(Paragraph("Limites méthodologiques", h2))
    for lim in report.get("limits", []):
        el.append(Paragraph(f"• {lim}", body))
    el.append(Paragraph("Légende : Fait observé = donnée importée ; Résultat calculé = calcul déterministe ; "
                        "Interprétation = lecture analytique ; Hypothèse = non vérifiée ; Prédiction = probabiliste.", body))
    doc.build(el)
    return buf.getvalue()


EXPORTERS = {
    "json": (to_json, "application/json"),
    "csv": (to_csv, "text/csv"),
    "xlsx": (to_xlsx, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    "pdf": (to_pdf, "application/pdf"),
}


# ---------------------------------------------------------------------------- generic exports
def _pdf_doc(title: str, subtitle: str):
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.lib.units import cm
    from reportlab.platypus import Paragraph, SimpleDocTemplate

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=1.4 * cm, rightMargin=1.4 * cm, topMargin=1.3 * cm,
                            bottomMargin=1.3 * cm, title=title)
    ss = getSampleStyleSheet()
    ss["BodyText"].fontSize = 9
    return buf, doc, ss, [Paragraph(title, ss["Title"]), Paragraph(f"{subtitle} · généré le {datetime.now():%d/%m/%Y %H:%M}", ss["BodyText"])]


def _tbl(header, rows):
    from reportlab.lib import colors
    from reportlab.platypus import Table, TableStyle
    t = Table([header] + [["—" if v is None else (f"{v:.2f}" if isinstance(v, float) else str(v)) for v in r] for r in rows],
              repeatRows=1, hAlign="LEFT")
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1f2a37")), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                           ("FONTSIZE", (0, 0), (-1, -1), 7.5), ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#c7ccd4")),
                           ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f3f5f8")])]))
    return t


def written_report_pdf(rep: dict) -> bytes:
    from reportlab.platypus import Paragraph, Spacer
    buf, doc, ss, el = _pdf_doc(f"Rapport joueur — {rep['player']}", f"Saison {rep['season']} · {rep['writer_label']}")
    for section, items in rep["sections"].items():
        el.append(Paragraph(section, ss["Heading2"]))
        for c in items:
            ev = "; ".join(f"{e.get('metric') or e.get('stat')}={e.get('value', '')}"
                           + (f" (p{e['percentile']:.0f})" if e.get("percentile") is not None else "")
                           + (f" · séquences vidéo {e['clips']}" if e.get("clips") else "") for e in c.get("evidence", []) if e)
            tag = "Donnée manquante" if c.get("missing") else c["kind_label"]
            el.append(Paragraph(f"<b>[{tag}]</b> {c['text']}" + (f" <font color='#666666'>— preuve : {ev}</font>" if ev else ""),
                                ss["BodyText"]))
        el.append(Spacer(1, 4))
    if rep.get("ai_text"):
        el.append(Paragraph("Version rédigée par IA (à vérifier)", ss["Heading2"]))
        for para in rep["ai_text"].split("\n"):
            if para.strip():
                el.append(Paragraph(para, ss["BodyText"]))
    el.append(Paragraph("Limites", ss["Heading2"]))
    for lim in rep.get("limits", []):
        el.append(Paragraph(f"• {lim}", ss["BodyText"]))
    doc.build(el)
    return buf.getvalue()


def table_export(title: str, subtitle: str, header: list[str], rows: list[list], notes: list[str], fmt: str) -> bytes:
    if fmt == "csv":
        return pd.DataFrame(rows, columns=header).to_csv(index=False).encode("utf-8-sig")
    if fmt == "xlsx":
        b = io.BytesIO()
        with pd.ExcelWriter(b, engine="openpyxl") as xw:
            pd.DataFrame(rows, columns=header).to_excel(xw, sheet_name="Données", index=False)
            pd.DataFrame({"note": notes}).to_excel(xw, sheet_name="Notes", index=False)
        return b.getvalue()
    from reportlab.platypus import Paragraph, Spacer
    buf, doc, ss, el = _pdf_doc(title, subtitle)
    el += [Spacer(1, 6), _tbl(header, rows), Spacer(1, 6)]
    for n in notes:
        el.append(Paragraph(f"• {n}", ss["BodyText"]))
    doc.build(el)
    return buf.getvalue()
