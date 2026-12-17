"""Tests de la version Python du pipeline ETL (pytest).

Jeu de données de référence : tests/fixtures/tickets_support_sale.xlsx (à la
racine du dépôt), le même que celui de la version JavaScript. Les chiffres
attendus sont donc identiques : 61 lues, 51 valides, 8 rejetées, 2 ignorées.
"""

from pathlib import Path

import pytest
from openpyxl import load_workbook

import etl_tickets as etl

FIXTURE = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "tickets_support_sale.xlsx"


@pytest.fixture(scope="module")
def result():
    """Exécute E -> T -> L une seule fois pour tous les tests du fichier."""
    rows, meta = etl.extract(FIXTURE)
    transformed = etl.transform(rows)
    star = etl.load_star(transformed["valid"])
    return {"rows": rows, "meta": meta, **transformed, "star": star}


# ---------------------------------------------------------------- Extract

def test_extract_lit_61_lignes_dont_la_ligne_total(result):
    assert result["meta"]["rowCount"] == 61
    last = result["rows"][-1]
    assert last["ID Ticket"] == "TOTAL"
    assert last["_row"] == 62


# -------------------------------------------------------------- Transform

def test_transform_51_valides_8_rejetees_2_ignorees(result):
    stats = result["stats"]
    assert (stats["input"], stats["valid"], stats["rejected"], stats["ignored"]) == (61, 51, 8, 2)


def test_transform_types_de_rejets(result):
    reasons = [reason for r in result["rejected"] for reason in r["reasons"]]
    assert sum(r.startswith("Temps négatif") for r in reasons) == 4
    assert sum(r.startswith("Doublon exact") for r in reasons) == 3
    assert sum(r.startswith("ID déjà présent") for r in reasons) == 1


def test_transform_lignes_ignorees(result):
    assert [r["reason"] for r in result["ignored"]] == ["Ligne vide", "Ligne parasite (total)"]


# ------------------------------------------------------- Dates et nombres

def test_parse_date_jj_mm_aaaa_avec_heure():
    assert etl.parse_date("11/10/2026 09:01")["iso"] == "2026-10-11T09:01"


def test_parse_date_mm_jj_aaaa_sans_heure():
    assert etl.parse_date("10/14/2026")["iso"] == "2026-10-14T00:00"


def test_parse_date_jj_mm_aa():
    assert etl.parse_date("15-09-26")["iso"] == "2026-09-15T00:00"


def test_parse_date_aaaa_mm_jj_avec_heure():
    assert etl.parse_date("2026-09-15 09:00")["iso"] == "2026-09-15T09:00"


def test_parse_date_impossible():
    assert "error" in etl.parse_date("31/02/2026 10:00")


def test_parse_date_vide():
    assert etl.parse_date(None) == {"empty": True}


def test_parse_hours_virgule_et_suffixe_h():
    assert etl.parse_hours("35,0 h")["value"] == 35.0
    assert etl.parse_hours("12.5")["value"] == 12.5


# ------------------------------------------------------------------- Load

def test_load_51_faits_sans_cle_orpheline(result):
    star = result["star"]
    assert len(star["fact"]) == 51
    assert all(i["ok"] for i in star["integrity"])


def test_load_id_ticket_unique(result):
    ids = [f["TicketId"] for f in result["star"]["fact"]]
    assert len(set(ids)) == len(ids)


def test_load_membre_inconnu_dans_la_dimension_date(result):
    dim_date = result["star"]["dims"]["DimDate"]
    assert any(d["DateKey"] == etl.UNKNOWN_DATE_KEY for d in dim_date)


def test_load_tailles_des_dimensions(result):
    sizes = {name: len(rows) for name, rows in result["star"]["dims"].items()}
    assert sizes == {
        "DimAgent": 5, "DimCategorie": 5, "DimStatut": 4,
        "DimPriorite": 4, "DimDemandeur": 9, "DimDate": 48,
    }


# ------------------------------------------- Script complet (DataOps)

def test_script_ecrit_excel_schema_et_rapport(tmp_path):
    code = etl.main(["--input", str(FIXTURE), "--out", str(tmp_path), "--no-show", "--no-download"])
    assert code == 0

    excel = tmp_path / "tickets_modele_dimensionnel_python.xlsx"
    assert excel.exists()
    assert (tmp_path / "schema_etoile.png").exists()
    assert (tmp_path / "quality-report.json").exists()

    sheets = load_workbook(excel).sheetnames
    assert sheets == ["Résumé", "DimAgent", "DimCategorie", "DimStatut", "DimPriorite",
                      "DimDemandeur", "DimDate", "FactTickets", "Rejets", "Avertissements"]


def test_garde_fou_echoue_si_le_taux_de_rejet_depasse_le_seuil(tmp_path):
    code = etl.main(["--input", str(FIXTURE), "--out", str(tmp_path), "--no-show",
                     "--no-download", "--max-reject-rate", "0.1"])
    assert code == 1
