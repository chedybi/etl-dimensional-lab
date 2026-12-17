#!/usr/bin/env python3
"""
ETL Lab - Tickets support (version Python, un seul fichier)

Fait tout le pipeline :
  E  Extract   lit la feuille "Tickets" du fichier Excel sale (lignes brutes)
  T  Transform nettoie, valide, sépare lignes valides / rejetées / ignorées
  L  Load      construit le modèle en étoile (clés de substitution + jointures)
puis écrit :
  - un NOUVEAU fichier Excel propre (une feuille par table + rejets + résumé),
    aussi copié dans le dossier Téléchargements et ouvrable automatiquement
  - le schéma en étoile coloré (PNG), affiché dans une fenêtre
  - un rapport de qualité (JSON) avec garde-fous (code de sortie 1 si échec)

Usage :
  python etl_tickets.py
  python etl_tickets.py --input "C:\\chemin\\tickets_support_sale.xlsx"
  python etl_tickets.py --open                 (ouvre aussi le fichier Excel)
  python etl_tickets.py --download-dir "D:\\Mes fichiers"
  python etl_tickets.py --no-download          (pas de copie dans Téléchargements)
  python etl_tickets.py --no-show --max-reject-rate 0.1

Le code est découpé en fonctions (extract, transform, load_star, main) pour
pouvoir être testé avec pytest : "import etl_tickets" ne lance rien.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import unicodedata
from collections import Counter
from datetime import date, datetime
from pathlib import Path

import pandas as pd
from openpyxl import load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

SCRIPT_DIR = Path(__file__).resolve().parent

# ============================================================================
# RÈGLES (configuration) : équivalent de rules.js
# ============================================================================

SHEET_NAME = "Tickets"

COLUMNS = {
    "id": "ID Ticket",
    "opened": "Date ouverture",
    "resolved": "Date résolution",
    "requester": "Demandeur",
    "agent": "Agent",
    "category": "Catégorie",
    "status": "Statut",
    "priority": "Priorité",
    "hours": "Temps résolution (h)",
    "satisfaction": "Satisfaction",
}

IGNORE_IF_ID = {"total"}  # clé normalisée de "ID Ticket"
ID_PATTERN = re.compile(r"^T-\d+$")

# Valeurs standard : clé normalisée -> libellé final
STATUS_MAP = {
    "ouvert": "Ouvert",
    "en cours": "En cours",
    "resolu": "Résolu",
    "resolue": "Résolu",
    "ferme": "Fermé",
    "fermee": "Fermé",
}
CATEGORY_MAP = {
    "reseau": "Réseau",
    "materiel": "Matériel",
    "logiciel": "Logiciel",
    "messagerie": "Messagerie",
    "acces mot de passe": "Accès / Mots de passe",
    "acces mots de passe": "Accès / Mots de passe",
}
PRIORITY_MAP = {
    "basse": "Basse",
    "moyenne": "Moyenne",
    "haute": "Haute",
    "critique": "Critique",
}
AGENT_MAP = {
    "sami ben ali": "Sami Ben Ali",
    "rania trabelsi": "Rania Trabelsi",
    "karim jlassi": "Karim Jlassi",
    "mariem gharbi": "Mariem Gharbi",
    "youssef hamdi": "Youssef Hamdi",
}
STATUS_ORDER = ["Ouvert", "En cours", "Résolu", "Fermé"]
PRIORITY_ORDER = ["Basse", "Moyenne", "Haute", "Critique"]

# Dates écrites en texte : ordre jour/mois de chaque format ambigu
DATE_CONFIG = {
    "slash_with_time": "DMY",     # ex. 11/10/2026 09:01
    "slash_without_time": "MDY",  # ex. 10/14/2026
    "dash_short_year": "DMY",     # ex. 15-09-26 (année sur 2 chiffres -> 20xx)
}

LIMITS = {"hours": (0, 1000), "satisfaction": (1, 5)}
MISSING_REQUESTER = "Inconnu"
NEGATIVE_HOURS_POLICY = "reject"  # "reject" ou "null"

UNKNOWN_DATE_KEY = -1
MONTHS_FR = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet",
             "Août", "Septembre", "Octobre", "Novembre", "Décembre"]
DAYS_FR = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"]

# Modèle en étoile : relations faits -> dimensions
FACT = "FactTickets"
RELATIONS = [
    ("AgentKey", "DimAgent", "AgentKey"),
    ("CategorieKey", "DimCategorie", "CategorieKey"),
    ("StatutKey", "DimStatut", "StatutKey"),
    ("OpenedDateKey", "DimDate", "DateKey"),
    ("ResolvedDateKey", "DimDate", "DateKey"),
    ("PrioriteKey", "DimPriorite", "PrioriteKey"),
    ("DemandeurKey", "DimDemandeur", "DemandeurKey"),
]

# Une couleur par table (schéma, en-têtes Excel)
TABLE_COLORS = {
    "FactTickets": "#6366f1",
    "DimAgent": "#0ea5e9",
    "DimCategorie": "#10b981",
    "DimStatut": "#f59e0b",
    "DimPriorite": "#ef4444",
    "DimDemandeur": "#8b5cf6",
    "DimDate": "#ec4899",
}
FK_COLORS = {fk: TABLE_COLORS[dim] for fk, dim, _ in RELATIONS}


# ============================================================================
# UTILITAIRES TEXTE
# ============================================================================

def normalize_key(value) -> str:
    """Minuscules, sans accents, ponctuation -> espace (pour comparer)."""
    text = unicodedata.normalize("NFD", "" if value is None else str(value))
    text = "".join(c for c in text if unicodedata.category(c) != "Mn")
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def clean_text(value):
    """Texte sans espaces parasites ; None si vide."""
    if value is None:
        return None
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    text = re.sub(r"\s+", " ", str(value)).strip()
    return text or None


def title_case(text: str) -> str:
    return re.sub(
        r"(^|[\s'-])([^\W\d_])",
        lambda m: m.group(1) + m.group(2).upper(),
        text.lower(),
    )


def map_value(raw, mapping: dict, label: str, errors: list):
    text = clean_text(raw)
    if text is None:
        errors.append(f"{label} manquant")
        return None
    out = mapping.get(normalize_key(text))
    if out is None:
        errors.append(f'{label} inconnu : "{text}"')
    return out


# ============================================================================
# DATES ET NOMBRES
# ============================================================================

def to_iso(y: int, mo: int, d: int, hh: int = 0, mi: int = 0):
    """'AAAA-MM-JJTHH:mm' si la date existe vraiment, sinon None."""
    try:
        datetime(y, mo, d, hh, mi)
    except ValueError:
        return None
    return f"{y:04d}-{mo:02d}-{d:02d}T{hh:02d}:{mi:02d}"


def day_month(order: str, a: int, b: int):
    """order 'DMY' : a=jour, b=mois ; 'MDY' : a=mois, b=jour."""
    return (a, b) if order == "DMY" else (b, a)


def _date_result(iso, source):
    return {"iso": iso} if iso else {"error": f'date invalide : "{source}"'}


def parse_date(value) -> dict:
    """Renvoie {'iso': ...}, {'empty': True} ou {'error': ...}."""
    if value is None:
        return {"empty": True}

    if isinstance(value, datetime):
        return {"iso": to_iso(value.year, value.month, value.day, value.hour, value.minute)}
    if isinstance(value, date):
        return {"iso": to_iso(value.year, value.month, value.day)}

    s = str(value).strip()
    if s == "":
        return {"empty": True}

    # AAAA-MM-JJ [HH:mm] (année en premier : non ambigu)
    m = re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?", s)
    if m:
        y, mo, d, hh, mi = int(m[1]), int(m[2]), int(m[3]), int(m[4] or 0), int(m[5] or 0)
        return _date_result(to_iso(y, mo, d, hh, mi), s)

    # JJ/MM/AAAA ou MM/JJ/AAAA, avec ou sans heure
    m = re.fullmatch(r"(\d{1,2})/(\d{1,2})/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?", s)
    if m:
        order = DATE_CONFIG["slash_with_time"] if m[4] is not None else DATE_CONFIG["slash_without_time"]
        day, month = day_month(order, int(m[1]), int(m[2]))
        return _date_result(to_iso(int(m[3]), month, day, int(m[4] or 0), int(m[5] or 0)), s)

    # JJ-MM-AA ou JJ-MM-AAAA, avec ou sans heure
    m = re.fullmatch(r"(\d{1,2})-(\d{1,2})-(\d{2}|\d{4})(?:\s+(\d{1,2}):(\d{2}))?", s)
    if m:
        year = 2000 + int(m[3]) if len(m[3]) == 2 else int(m[3])
        day, month = day_month(DATE_CONFIG["dash_short_year"], int(m[1]), int(m[2]))
        return _date_result(to_iso(year, month, day, int(m[4] or 0), int(m[5] or 0)), s)

    return {"error": f'format de date non reconnu : "{s}"'}


def parse_hours(raw) -> dict:
    if raw is None:
        return {"empty": True}
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return {"value": float(raw)}
    s = str(raw).strip().lower()
    s = re.sub(r"\s*h$", "", s).replace(",", ".")
    if s == "":
        return {"empty": True}
    if not re.fullmatch(r"-?\d+(\.\d+)?", s):
        return {"error": f'temps illisible : "{raw}"'}
    return {"value": float(s)}


def parse_satisfaction(raw):
    """Renvoie (valeur ou None, avertissement ou None)."""
    s = clean_text(raw)
    if s is None:
        return None, None
    if re.fullmatch(r"\d+", s):
        n = int(s)
        if LIMITS["satisfaction"][0] <= n <= LIMITS["satisfaction"][1]:
            return n, None
    return None, f'Satisfaction invalide ("{s}") remplacée par vide'


# ============================================================================
# E : EXTRACT
# ============================================================================

def extract(path: Path):
    """Lit la feuille Tickets : lignes BRUTES (aucun nettoyage), avec _row."""
    wb = load_workbook(path, data_only=True)
    if SHEET_NAME not in wb.sheetnames:
        raise ValueError(
            f'Feuille "{SHEET_NAME}" introuvable. Feuilles disponibles : {", ".join(wb.sheetnames)}'
        )
    ws = wb[SHEET_NAME]
    rows_iter = ws.iter_rows(values_only=True)
    header = next(rows_iter, None)
    if header is None:
        raise ValueError(f'La feuille "{SHEET_NAME}" est vide.')

    headers = ["" if h is None else str(h).strip() for h in header]
    first_data_row = ws.min_row + 1

    rows = []
    for row_no, cells in enumerate(rows_iter, start=first_data_row):
        row = {"_row": row_no}
        for h, v in zip(headers, cells):
            if h:
                row[h] = v
        rows.append(row)

    meta = {
        "fileName": path.name,
        "sheetName": SHEET_NAME,
        "headers": [h for h in headers if h],
        "rowCount": len(rows),
    }
    return rows, meta


# ============================================================================
# T : TRANSFORM
# ============================================================================

def transform(raw_rows: list[dict]) -> dict:
    """Nettoie et valide. Renvoie valid, rejected, ignored et stats."""
    valid, rejected, ignored = [], [], []
    seen_by_id: dict[str, tuple[int, tuple]] = {}

    for raw in raw_rows:
        row_no = raw["_row"]

        # 1) Lignes à ignorer
        cells = [clean_text(raw.get(c)) for c in COLUMNS.values()]
        if all(v is None for v in cells):
            ignored.append({"_row": row_no, "reason": "Ligne vide", "raw": raw})
            continue
        id_key = normalize_key(raw.get(COLUMNS["id"]))
        if id_key != "" and id_key in IGNORE_IF_ID:
            ignored.append({"_row": row_no, "reason": "Ligne parasite (total)", "raw": raw})
            continue

        errors: list[str] = []
        warnings: list[str] = []

        # 2) ID
        id_text = clean_text(raw.get(COLUMNS["id"]))
        ticket_id = id_text.upper() if id_text else None
        if not ticket_id:
            errors.append("ID manquant")
        elif not ID_PATTERN.match(ticket_id):
            errors.append(f'ID invalide : "{ticket_id}"')

        # 3) Demandeur
        requester = clean_text(raw.get(COLUMNS["requester"]))
        if requester is None:
            requester = MISSING_REQUESTER
            warnings.append("Demandeur manquant")
        else:
            requester = title_case(requester)

        # 4) Libellés (tables de correspondance)
        agent = map_value(raw.get(COLUMNS["agent"]), AGENT_MAP, "Agent", errors)
        category = map_value(raw.get(COLUMNS["category"]), CATEGORY_MAP, "Catégorie", errors)
        status = map_value(raw.get(COLUMNS["status"]), STATUS_MAP, "Statut", errors)
        priority = map_value(raw.get(COLUMNS["priority"]), PRIORITY_MAP, "Priorité", errors)

        # 5) Dates
        opened_at = None
        opened = parse_date(raw.get(COLUMNS["opened"]))
        if opened.get("empty"):
            errors.append("Date d'ouverture manquante")
        elif "error" in opened:
            errors.append(f"Ouverture : {opened['error']}")
        else:
            opened_at = opened["iso"]

        resolved_at = None
        resolved = parse_date(raw.get(COLUMNS["resolved"]))
        if resolved.get("empty"):
            warnings.append("Date de résolution manquante")
        elif "error" in resolved:
            errors.append(f"Résolution : {resolved['error']}")
        else:
            resolved_at = resolved["iso"]

        # Comparaison au JOUR près : une date écrite sans heure vaut 00:00
        if opened_at and resolved_at and resolved_at[:10] < opened_at[:10]:
            errors.append("Date de résolution antérieure à l'ouverture")

        # 6) Temps de résolution
        hours = None
        h = parse_hours(raw.get(COLUMNS["hours"]))
        low, high = LIMITS["hours"]
        if h.get("empty"):
            warnings.append("Temps de résolution manquant")
        elif "error" in h:
            errors.append(h["error"])
        elif h["value"] < low:
            if NEGATIVE_HOURS_POLICY == "reject":
                errors.append(f"Temps négatif : {h['value']:g}")
            else:
                warnings.append(f"Temps négatif ({h['value']:g}) remplacé par vide")
        elif h["value"] > high:
            errors.append(f"Temps trop grand : {h['value']:g}")
        else:
            hours = h["value"]

        # 7) Satisfaction
        satisfaction, sat_warning = parse_satisfaction(raw.get(COLUMNS["satisfaction"]))
        if sat_warning:
            warnings.append(sat_warning)

        # 8) Rejet si au moins une erreur
        if errors:
            rejected.append({
                "_row": row_no, "id": ticket_id or "(sans ID)", "reasons": errors, "raw": raw,
            })
            continue

        # 9) Doublons (sur les lignes déjà valides)
        signature = (ticket_id, opened_at, resolved_at, requester, agent, category,
                     status, priority, hours, satisfaction)
        first = seen_by_id.get(ticket_id)
        if first:
            first_row, first_signature = first
            reason = (
                f"Doublon exact de la ligne {first_row}"
                if first_signature == signature
                else f"ID déjà présent avec un contenu différent (ligne {first_row} conservée)"
            )
            rejected.append({"_row": row_no, "id": ticket_id, "reasons": [reason], "raw": raw})
            continue
        seen_by_id[ticket_id] = (row_no, signature)

        valid.append({
            "_row": row_no, "id": ticket_id, "openedAt": opened_at, "resolvedAt": resolved_at,
            "requester": requester, "agent": agent, "category": category, "status": status,
            "priority": priority, "hours": hours, "satisfaction": satisfaction,
            "warnings": warnings,
        })

    return {
        "valid": valid,
        "rejected": rejected,
        "ignored": ignored,
        "stats": {
            "input": len(raw_rows),
            "valid": len(valid),
            "rejected": len(rejected),
            "ignored": len(ignored),
            "validWithWarnings": sum(1 for r in valid if r["warnings"]),
        },
    }


# ============================================================================
# L : LOAD (modèle en étoile)
# ============================================================================

def build_dim(values, key_name: str, name_name: str, order=None, extra=None):
    """Valeurs distinctes -> lignes avec clé de substitution 1, 2, 3..."""
    distinct = {v for v in values if v is not None}
    if order:
        ordered = sorted(distinct, key=lambda v: order.index(v) if v in order else len(order))
    else:
        ordered = sorted(distinct, key=normalize_key)
    rows = []
    for i, value in enumerate(ordered, start=1):
        row = {key_name: i, name_name: value}
        if extra:
            row.update(extra(value))
        rows.append(row)
    lookup = {r[name_name]: r[key_name] for r in rows}
    return rows, lookup


def build_date_dim(iso_dates) -> list[dict]:
    """Une ligne par jour + une ligne 'Inconnu' (clé -1)."""
    days = sorted({d[:10] for d in iso_dates if d})
    rows = [{
        "DateKey": UNKNOWN_DATE_KEY, "Date": None, "Annee": None, "Trimestre": "—",
        "Mois": None, "NomMois": "Inconnu", "Jour": None, "NomJour": "Inconnu",
    }]
    for day in days:
        y, m, d = (int(x) for x in day.split("-"))
        rows.append({
            "DateKey": y * 10000 + m * 100 + d,
            "Date": day,
            "Annee": y,
            "Trimestre": f"T{(m - 1) // 3 + 1}",
            "Mois": m,
            "NomMois": MONTHS_FR[m - 1],
            "Jour": d,
            "NomJour": DAYS_FR[datetime(y, m, d).weekday()],
        })
    return rows


def date_key_of(iso):
    return int(iso[:10].replace("-", "")) if iso else UNKNOWN_DATE_KEY


def check_integrity(dims: dict, fact: list[dict]) -> list[dict]:
    result = []
    for fk, dim, pk in RELATIONS:
        keys = {r[pk] for r in dims[dim]}
        orphans = sum(1 for f in fact if f[fk] not in keys)
        result.append({"fk": fk, "dim": dim, "pk": pk, "orphans": orphans, "ok": orphans == 0})
    return result


def load_star(valid_rows: list[dict]) -> dict:
    agent, agent_k = build_dim([r["agent"] for r in valid_rows], "AgentKey", "Agent")
    categorie, categorie_k = build_dim([r["category"] for r in valid_rows], "CategorieKey", "Categorie")
    statut, statut_k = build_dim([r["status"] for r in valid_rows], "StatutKey", "Statut", STATUS_ORDER)
    priorite, priorite_k = build_dim(
        [r["priority"] for r in valid_rows], "PrioriteKey", "Priorite", PRIORITY_ORDER,
        extra=lambda p: {"Rang": PRIORITY_ORDER.index(p) + 1},
    )
    demandeur, demandeur_k = build_dim([r["requester"] for r in valid_rows], "DemandeurKey", "Demandeur")
    dim_date = build_date_dim([r["openedAt"] for r in valid_rows] + [r["resolvedAt"] for r in valid_rows])

    # Table de faits : une ligne par ticket, avec les clés étrangères (jointures)
    fact = [{
        "TicketKey": i,
        "TicketId": r["id"],
        "AgentKey": agent_k[r["agent"]],
        "CategorieKey": categorie_k[r["category"]],
        "StatutKey": statut_k[r["status"]],
        "OpenedDateKey": date_key_of(r["openedAt"]),
        "ResolvedDateKey": date_key_of(r["resolvedAt"]),
        "PrioriteKey": priorite_k[r["priority"]],
        "DemandeurKey": demandeur_k[r["requester"]],
        "Hours": r["hours"],
        "Satisfaction": r["satisfaction"],
    } for i, r in enumerate(valid_rows, start=1)]

    dims = {
        "DimAgent": agent, "DimCategorie": categorie, "DimStatut": statut,
        "DimPriorite": priorite, "DimDemandeur": demandeur, "DimDate": dim_date,
    }
    return {"dims": dims, "fact": fact, "integrity": check_integrity(dims, fact)}


def table_rows(star: dict, name: str) -> list[dict]:
    return star["fact"] if name == FACT else star["dims"][name]


# ============================================================================
# QUALITÉ : rapport et garde-fous
# ============================================================================

def reject_kind(reason: str) -> str:
    """Type de rejet, sans les détails propres à chaque ligne."""
    kind = re.sub(r"\s*:.*$", "", reason)
    kind = re.sub(r"\s*\(.*\)\s*$", "", kind)
    return re.sub(r"\d+", "N", kind).strip()


def build_report(meta, transformed, star, max_reject_rate: float, duration_ms: int) -> dict:
    stats = transformed["stats"]
    data_rows = stats["input"] - stats["ignored"]
    reject_rate = stats["rejected"] / data_rows if data_rows else 0.0
    orphans = sum(i["orphans"] for i in star["integrity"])

    by_type = Counter(reject_kind(reason) for r in transformed["rejected"] for reason in r["reasons"])

    guardrails = [
        {"name": "Taux de rejet", "passed": reject_rate <= max_reject_rate,
         "actual": round(reject_rate, 3), "threshold": f"<= {max_reject_rate}"},
        {"name": "Intégrité référentielle", "passed": orphans == 0,
         "actual": orphans, "threshold": "0 orphelin"},
        {"name": "Au moins une ligne valide", "passed": stats["valid"] > 0,
         "actual": stats["valid"], "threshold": ">= 1"},
    ]
    return {
        "generatedAt": datetime.now().isoformat(timespec="seconds"),
        "source": meta["fileName"],
        "durationMs": duration_ms,
        "counts": {**stats, "dataRows": data_rows},
        "rejectRate": round(reject_rate, 3),
        "rejectionsByType": dict(by_type),
        "tables": {t: len(table_rows(star, t)) for t in [*star["dims"], FACT]},
        "integrity": star["integrity"],
        "guardrails": guardrails,
        "passed": all(g["passed"] for g in guardrails),
    }


# ============================================================================
# SORTIE 1 : NOUVEAU FICHIER EXCEL PROPRE
# ============================================================================

def _style_sheet(ws, color_hex: str) -> None:
    fill = PatternFill("solid", fgColor=color_hex.lstrip("#"))
    for cell in ws[1]:
        cell.fill = fill
        cell.font = Font(name="Arial", bold=True, color="FFFFFF")
        cell.alignment = Alignment(vertical="center")
    for row in ws.iter_rows(min_row=2):
        for cell in row:
            cell.font = Font(name="Arial")
    ws.freeze_panes = "A2"
    for idx, column in enumerate(ws.columns, start=1):
        longest = max((len(str(c.value)) for c in column if c.value is not None), default=8)
        ws.column_dimensions[get_column_letter(idx)].width = min(max(longest + 3, 10), 60)


def write_excel(path: Path, star: dict, transformed: dict, report: dict) -> None:
    summary = [
        ("Source", report["source"]),
        ("Exécuté le", report["generatedAt"]),
        ("Lignes lues", report["counts"]["input"]),
        ("Lignes ignorées", report["counts"]["ignored"]),
        ("Lignes valides", report["counts"]["valid"]),
        ("Lignes rejetées", report["counts"]["rejected"]),
        ("Valides avec avertissement", report["counts"]["validWithWarnings"]),
        ("Taux de rejet", report["rejectRate"]),
    ]
    for g in report["guardrails"]:
        summary.append((f"Garde-fou : {g['name']}",
                        f"{'OK' if g['passed'] else 'ÉCHEC'} (obtenu {g['actual']}, seuil {g['threshold']})"))
    summary_df = pd.DataFrame(summary, columns=["Indicateur", "Valeur"])

    rejects_df = pd.DataFrame(
        [{"Ligne": r["_row"], "ID": r["id"], "Raisons": " | ".join(r["reasons"])}
         for r in transformed["rejected"]],
        columns=["Ligne", "ID", "Raisons"],
    )
    warnings_df = pd.DataFrame(
        [{"Ligne": r["_row"], "ID": r["id"], "Avertissements": " | ".join(r["warnings"])}
         for r in transformed["valid"] if r["warnings"]],
        columns=["Ligne", "ID", "Avertissements"],
    )

    sheets: list[tuple[str, pd.DataFrame, str]] = [("Résumé", summary_df, "#4f46e5")]
    for name in [*star["dims"], FACT]:
        df = pd.DataFrame(table_rows(star, name))
        if name == "DimDate":
            df["Date"] = pd.to_datetime(df["Date"]).dt.date
        sheets.append((name, df.convert_dtypes(), TABLE_COLORS[name]))
    sheets.append(("Rejets", rejects_df, "#dc2626"))
    sheets.append(("Avertissements", warnings_df, "#d97706"))

    path.parent.mkdir(parents=True, exist_ok=True)
    with pd.ExcelWriter(path, engine="openpyxl") as writer:
        for sheet_name, df, _ in sheets:
            df.to_excel(writer, sheet_name=sheet_name, index=False)
        for sheet_name, _, color in sheets:
            _style_sheet(writer.book[sheet_name], color)


# ============================================================================
# SORTIE 2 : SCHÉMA EN ÉTOILE COLORÉ
# ============================================================================

ROW_H, HEAD_H, BOX_W = 20, 34, 210
FACT_BOX = {"x": 355, "y": 60, "w": 250}
POSITIONS = {
    "DimAgent": (30, 30), "DimCategorie": (30, 170), "DimStatut": (30, 310),
    "DimDate": (720, 20), "DimPriorite": (720, 250), "DimDemandeur": (720, 390),
}


def draw_star_schema(star: dict, out_path: Path, show: bool = True) -> None:
    import matplotlib
    if not show:
        matplotlib.use("Agg")  # pas de fenêtre (CI, serveur)
    import matplotlib.pyplot as plt
    from matplotlib.patches import FancyBboxPatch, PathPatch, Rectangle
    from matplotlib.path import Path as MplPath

    fact_columns = (
        [{"name": "TicketKey", "tag": "PK"}, {"name": "TicketId", "tag": "ID"}]
        + [{"name": fk, "tag": "FK", "color": FK_COLORS[fk]} for fk, _, _ in RELATIONS]
        + [{"name": "Hours", "tag": "mesure"}, {"name": "Satisfaction", "tag": "mesure"}]
    )

    fig, ax = plt.subplots(figsize=(14, 7.6))
    fig.patch.set_facecolor("#f1f5f9")
    ax.set_xlim(0, 960)
    ax.set_ylim(500, 0)  # y vers le bas, comme à l'écran
    ax.axis("off")
    fig.suptitle(
        f"Modèle en étoile : {FACT} ({len(star['fact'])} lignes), 6 dimensions",
        fontsize=14, fontweight="bold", color="#1e293b", y=0.97,
    )

    def draw_box(name, x, y, w, columns, count, color):
        h = HEAD_H + len(columns) * ROW_H
        ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle="round,pad=0,rounding_size=8",
                                    fc="white", ec=color, lw=2, zorder=3))
        ax.add_patch(FancyBboxPatch((x, y), w, HEAD_H, boxstyle="round,pad=0,rounding_size=8",
                                    fc=color, ec=color, lw=2, zorder=4))
        ax.add_patch(Rectangle((x, y + HEAD_H - 10), w, 10, fc=color, ec=color, lw=0, zorder=4))
        ax.text(x + 12, y + HEAD_H / 2, name, color="white", fontsize=10.5,
                fontweight="bold", va="center", zorder=5)
        ax.text(x + w - 12, y + HEAD_H / 2, f"{count} lignes", color="white", fontsize=7.5,
                ha="right", va="center", zorder=5)
        for i, col in enumerate(columns):
            top = y + HEAD_H + i * ROW_H
            if i % 2 == 1:
                ax.add_patch(Rectangle((x + 1, top), w - 2, ROW_H, fc=color, alpha=0.08, lw=0, zorder=3.5))
            ax.text(x + 12, top + ROW_H / 2, col["name"], fontsize=8.5, color="#1f2937",
                    va="center", zorder=5)
            if col.get("tag"):
                ax.text(x + w - 12, top + ROW_H / 2, col["tag"], fontsize=7, fontweight="bold",
                        color=col.get("color", color), ha="right", va="center", zorder=5)

    # Liens : de la clé étrangère de la table de faits vers la dimension
    for fk, dim, _pk in RELATIONS:
        idx = next(i for i, c in enumerate(fact_columns) if c["name"] == fk)
        dx, dy = POSITIONS[dim]
        left = dx < FACT_BOX["x"]
        x1 = FACT_BOX["x"] if left else FACT_BOX["x"] + FACT_BOX["w"]
        x2 = dx + BOX_W if left else dx
        y1 = FACT_BOX["y"] + HEAD_H + idx * ROW_H + ROW_H / 2
        y2 = dy + HEAD_H / 2 + (12 if fk == "ResolvedDateKey" else 0)
        mx = (x1 + x2) / 2
        color = FK_COLORS[fk]
        path = MplPath([(x1, y1), (mx, y1), (mx, y2), (x2, y2)],
                       [MplPath.MOVETO, MplPath.CURVE4, MplPath.CURVE4, MplPath.CURVE4])
        ax.add_patch(PathPatch(path, fc="none", ec=color, lw=2.2, alpha=0.9, zorder=2))
        ax.plot([x1, x2], [y1, y2], "o", color=color, ms=4, zorder=6)
        ax.text(x1 + (-6 if left else 6), y1 - 6, "*", color=color, fontsize=10, fontweight="bold",
                ha="right" if left else "left", zorder=6)
        ax.text(x2 + (6 if left else -6), y2 - 6, "1", color=color, fontsize=10, fontweight="bold",
                ha="left" if left else "right", zorder=6)

    for name, (x, y) in POSITIONS.items():
        first = star["dims"][name][0]
        columns = [{"name": k, "tag": "PK" if i == 0 else ""} for i, k in enumerate(first)]
        draw_box(name, x, y, BOX_W, columns, len(star["dims"][name]), TABLE_COLORS[name])
    draw_box(FACT, FACT_BOX["x"], FACT_BOX["y"], FACT_BOX["w"], fact_columns,
             len(star["fact"]), TABLE_COLORS[FACT])

    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path, dpi=150, facecolor=fig.get_facecolor(), bbox_inches="tight")
    if show:
        plt.show()
    else:
        plt.close(fig)


# ============================================================================
# LIVRAISON DU FICHIER EXCEL (copie dans Téléchargements, ouverture)
# ============================================================================

def default_download_dir():
    """Dossier Téléchargements de l'utilisateur, s'il existe."""
    folder = Path.home() / "Downloads"
    return folder if folder.is_dir() else None


def deliver_excel(excel_path: Path, download_dir: Path) -> Path:
    """Copie le fichier Excel dans download_dir et renvoie le chemin de la copie."""
    download_dir.mkdir(parents=True, exist_ok=True)
    target = download_dir / excel_path.name
    shutil.copy2(excel_path, target)
    return target


def open_file(path: Path) -> None:
    """Ouvre un fichier avec l'application par défaut du système."""
    if sys.platform.startswith("win"):
        os.startfile(path)  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.run(["open", str(path)], check=False)
    else:
        subprocess.run(["xdg-open", str(path)], check=False)


# ============================================================================
# PROGRAMME PRINCIPAL
# ============================================================================

def find_default_input() -> Path:
    candidates = [
        SCRIPT_DIR.parent / "tests" / "fixtures" / "tickets_support_sale.xlsx",
        SCRIPT_DIR / "tickets_support_sale.xlsx",
        Path(r"C:\Chedy\GI Extra\Data-Ops\tickets_support_sale.xlsx"),
    ]
    for path in candidates:
        if path.exists():
            return path
    raise SystemExit(
        "Fichier Excel introuvable. Indique-le avec --input \"chemin\\tickets_support_sale.xlsx\""
    )


def main(argv=None) -> int:
    try:  # accents et symboles dans le terminal Windows
        sys.stdout.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass

    parser = argparse.ArgumentParser(description="ETL tickets support (Python)")
    parser.add_argument("--input", type=Path, help="fichier Excel source (feuille 'Tickets')")
    parser.add_argument("--out", type=Path, default=SCRIPT_DIR / "output_python",
                        help="dossier de sortie (défaut : output_python à côté du script)")
    parser.add_argument("--max-reject-rate", type=float, default=0.2,
                        help="taux de rejet maximal toléré (défaut : 0.2)")
    parser.add_argument("--no-show", action="store_true",
                        help="ne pas ouvrir la fenêtre du schéma (utile en intégration continue)")
    parser.add_argument("--download-dir", type=Path,
                        help="dossier où copier le fichier Excel (défaut : Téléchargements)")
    parser.add_argument("--no-download", action="store_true",
                        help="ne pas copier le fichier Excel dans Téléchargements")
    parser.add_argument("--open", action="store_true", dest="open_excel",
                        help="ouvrir le fichier Excel produit à la fin du traitement")
    args = parser.parse_args(argv)

    input_path = args.input or find_default_input()
    started = datetime.now()

    raw_rows, meta = extract(input_path)
    transformed = transform(raw_rows)
    star = load_star(transformed["valid"])

    duration_ms = int((datetime.now() - started).total_seconds() * 1000)
    report = build_report(meta, transformed, star, args.max_reject_rate, duration_ms)

    args.out.mkdir(parents=True, exist_ok=True)
    excel_path = args.out / "tickets_modele_dimensionnel_python.xlsx"
    png_path = args.out / "schema_etoile.png"
    try:
        write_excel(excel_path, star, transformed, report)
    except PermissionError:
        raise SystemExit(
            f"Impossible d'écrire {excel_path.name} : ferme-le dans Excel, puis relance le script."
        )

    delivered = None
    download_dir = None if args.no_download else (args.download_dir or default_download_dir())
    if download_dir is not None:
        try:
            delivered = deliver_excel(excel_path, download_dir)
        except PermissionError:
            print(f"Copie impossible dans {download_dir} : le fichier est peut-être ouvert dans Excel.",
                  file=sys.stderr)
    (args.out / "quality-report.json").write_text(
        json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    # Résumé dans le terminal
    stats = transformed["stats"]
    print(f"\nSource : {meta['fileName']}")
    print(f"Lignes : {stats['input']} lues, {stats['valid']} valides, "
          f"{stats['rejected']} rejetées, {stats['ignored']} ignorées")
    print("\nRejets par type :")
    for kind, n in report["rejectionsByType"].items():
        print(f"  {n} x {kind}")
    print("\nTables produites :")
    for table, n in report["tables"].items():
        print(f"  {table:<14} {n:>3} lignes")
    print("\nGarde-fous :")
    for g in report["guardrails"]:
        print(f"  [{'OK   ' if g['passed'] else 'ÉCHEC'}] {g['name']:<26} obtenu {g['actual']}  (seuil {g['threshold']})")
    print(f"\nFichiers écrits dans : {args.out}")
    print(f"  - {excel_path.name}\n  - {png_path.name}\n  - quality-report.json")
    if delivered:
        print(f"\n📥 Fichier Excel propre téléchargé : {delivered}")
    elif not args.no_download:
        print("\n(Aucun dossier Téléchargements détecté : utilise --download-dir \"dossier\".)")
    print()

    if args.open_excel:
        try:
            open_file(delivered or excel_path)
        except OSError as exc:
            print(f"Ouverture automatique impossible : {exc}", file=sys.stderr)

    draw_star_schema(star, png_path, show=not args.no_show)

    if report["passed"]:
        print("✅ Tous les garde-fous sont respectés.")
        return 0
    print("❌ Garde-fous non respectés : le pipeline est en échec.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
