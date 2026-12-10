// scripts/run-etl.js
// Lance E -> T -> L en ligne de commande, écrit les fichiers de sortie
// et applique des garde-fous qualité (code de sortie 1 si l'un d'eux échoue).
//
// Usage : npm run etl
//         npm run etl -- --input autre.xlsx --out sortie --max-reject-rate 0.1

import process from "node:process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";
import { extractFromBuffer } from "../src/etl/extract.js";
import { transformTickets } from "../src/etl/transform.js";
import { loadStar, SCHEMA } from "../src/etl/load.js";

/* ---------- Arguments ---------- */
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const inputPath = path.resolve(opt("--input", "tests/fixtures/tickets_support_sale.xlsx"));
const outDir = path.resolve(opt("--out", "output"));
const maxRejectRate = Number(opt("--max-reject-rate", "0.2"));

/* ---------- Description des tables (types SQL Server) ---------- */
const TABLES = [
  { name: "DimAgent", pk: "AgentKey", cols: { AgentKey: "INT NOT NULL", Agent: "NVARCHAR(100) NOT NULL" } },
  { name: "DimCategorie", pk: "CategorieKey", cols: { CategorieKey: "INT NOT NULL", Categorie: "NVARCHAR(100) NOT NULL" } },
  { name: "DimStatut", pk: "StatutKey", cols: { StatutKey: "INT NOT NULL", Statut: "NVARCHAR(50) NOT NULL" } },
  { name: "DimPriorite", pk: "PrioriteKey", cols: { PrioriteKey: "INT NOT NULL", Priorite: "NVARCHAR(50) NOT NULL", Rang: "TINYINT NOT NULL" } },
  { name: "DimDemandeur", pk: "DemandeurKey", cols: { DemandeurKey: "INT NOT NULL", Demandeur: "NVARCHAR(100) NOT NULL" } },
  {
    name: "DimDate",
    pk: "DateKey",
    cols: {
      DateKey: "INT NOT NULL", Date: "DATE NULL", Annee: "SMALLINT NULL", Trimestre: "NVARCHAR(5) NOT NULL",
      Mois: "TINYINT NULL", NomMois: "NVARCHAR(20) NOT NULL", Jour: "TINYINT NULL", NomJour: "NVARCHAR(20) NOT NULL",
    },
  },
  {
    name: "FactTickets",
    pk: "TicketKey",
    cols: {
      TicketKey: "INT NOT NULL", TicketId: "NVARCHAR(20) NOT NULL", AgentKey: "INT NOT NULL",
      CategorieKey: "INT NOT NULL", StatutKey: "INT NOT NULL", PrioriteKey: "INT NOT NULL",
      DemandeurKey: "INT NOT NULL", OpenedDateKey: "INT NOT NULL", ResolvedDateKey: "INT NOT NULL",
      Hours: "DECIMAL(6,1) NULL", Satisfaction: "TINYINT NULL",
    },
  },
];

const tableRows = (star, name) => (name === SCHEMA.fact ? star.fact : star.dims[name]);

/* ---------- CSV (séparateur ; et virgule décimale pour Excel en français) ---------- */
function csvCell(v) {
  if (v === null || v === undefined) return "";
  const s = typeof v === "number" ? String(v).replace(".", ",") : String(v);
  return /[;"\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
function toCsv(rows) {
  if (rows.length === 0) return "";
  const keys = Object.keys(rows[0]);
  const lines = [keys.join(";"), ...rows.map((r) => keys.map((k) => csvCell(r[k])).join(";"))];
  return "\uFEFF" + lines.join("\r\n") + "\r\n"; // BOM pour que Excel lise l'UTF-8
}

/* ---------- Script SQL Server ---------- */
const q = (id) => `[${id}]`;
function sqlValue(v) {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return String(v);
  return `N'${String(v).replaceAll("'", "''")}'`;
}

function generateSql(star) {
  const out = [
    "-- Script généré par scripts/run-etl.js",
    "-- À exécuter dans SSMS, dans la base de ton choix.",
    "",
  ];

  for (const t of [...TABLES].reverse()) out.push(`DROP TABLE IF EXISTS dbo.${q(t.name)};`);
  out.push("GO", "");

  for (const t of TABLES) {
    const defs = Object.entries(t.cols).map(([c, type]) => `  ${q(c)} ${type}`);
    defs.push(`  CONSTRAINT ${q("PK_" + t.name)} PRIMARY KEY (${q(t.pk)})`);
    if (t.name === SCHEMA.fact) {
      for (const r of SCHEMA.relations) {
        defs.push(
          `  CONSTRAINT ${q(`FK_${t.name}_${r.fk}`)} FOREIGN KEY (${q(r.fk)}) REFERENCES dbo.${q(r.dim)}(${q(r.pk)})`
        );
      }
    }
    out.push(`CREATE TABLE dbo.${q(t.name)} (`, defs.join(",\n"), ");", "GO", "");
  }

  for (const t of TABLES) {
    const rows = tableRows(star, t.name);
    const cols = Object.keys(t.cols);
    for (let i = 0; i < rows.length; i += 500) {
      const values = rows
        .slice(i, i + 500)
        .map((r) => `(${cols.map((c) => sqlValue(r[c])).join(", ")})`);
      out.push(
        `INSERT INTO dbo.${q(t.name)} (${cols.map(q).join(", ")}) VALUES`,
        values.join(",\n") + ";"
      );
    }
    out.push("GO", "");
  }
  return out.join("\n");
}

/* ---------- Exécution ---------- */
const t0 = performance.now();

const { rows: rawRows, meta } = extractFromBuffer(readFileSync(inputPath), path.basename(inputPath));
const transformed = transformTickets(rawRows);
const star = loadStar(transformed.valid);

const { stats } = transformed;
const dataRows = stats.input - stats.ignored;
const rejectRate = dataRows > 0 ? stats.rejected / dataRows : 0;
const orphans = star.integrity.reduce((sum, i) => sum + i.orphans, 0);

// Regroupe les motifs de rejet par type (sans les chiffres propres à chaque ligne)
const kindOf = (reason) =>
  reason.replace(/\s*:.*$/, "").replace(/\s*\(.*\)\s*$/, "").replace(/\d+/g, "N").trim();
const rejectionsByType = {};
for (const r of transformed.rejected) {
  for (const reason of r.reasons) {
    const k = kindOf(reason);
    rejectionsByType[k] = (rejectionsByType[k] ?? 0) + 1;
  }
}

const guardrails = [
  { name: "Taux de rejet", passed: rejectRate <= maxRejectRate, actual: Number(rejectRate.toFixed(3)), threshold: `<= ${maxRejectRate}` },
  { name: "Intégrité référentielle", passed: orphans === 0, actual: orphans, threshold: "0 orphelin" },
  { name: "Au moins une ligne valide", passed: stats.valid > 0, actual: stats.valid, threshold: ">= 1" },
];
const allPassed = guardrails.every((g) => g.passed);

const report = {
  generatedAt: new Date().toISOString(),
  source: meta.fileName,
  durationMs: Math.round(performance.now() - t0),
  counts: {
    input: stats.input,
    ignored: stats.ignored,
    dataRows,
    valid: stats.valid,
    rejected: stats.rejected,
    validWithWarnings: stats.validWithWarnings,
  },
  rejectRate: Number(rejectRate.toFixed(3)),
  rejectionsByType,
  tables: Object.fromEntries(TABLES.map((t) => [t.name, tableRows(star, t.name).length])),
  integrity: star.integrity,
  guardrails,
  passed: allPassed,
};

/* ---------- Écriture des fichiers ---------- */
mkdirSync(outDir, { recursive: true });

for (const t of TABLES) {
  writeFileSync(path.join(outDir, `${t.name}.csv`), toCsv(tableRows(star, t.name)), "utf8");
}

const rejectedRows = transformed.rejected.map((r) => ({
  Ligne: r._row,
  ID: r.id,
  Raisons: r.reasons.join(" | "),
}));
writeFileSync(path.join(outDir, "rejets.csv"), toCsv(rejectedRows), "utf8");

const wb = XLSX.utils.book_new();
for (const t of TABLES) {
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(tableRows(star, t.name)), t.name);
}
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rejectedRows), "Rejets");
writeFileSync(
  path.join(outDir, "tickets_modele_dimensionnel.xlsx"),
  XLSX.write(wb, { type: "buffer", bookType: "xlsx" })
);

writeFileSync(path.join(outDir, "load.sql"), generateSql(star), "utf8");
writeFileSync(path.join(outDir, "quality-report.json"), JSON.stringify(report, null, 2), "utf8");

/* ---------- Résumé dans le terminal ---------- */
console.log(`\nSource : ${meta.fileName}`);
console.log(`Lignes : ${stats.input} lues, ${stats.valid} valides, ${stats.rejected} rejetées, ${stats.ignored} ignorées`);
console.log("\nRejets par type :");
console.table(rejectionsByType);
console.log("Tables produites :");
console.table(report.tables);
console.log("Garde-fous :");
console.table(guardrails.map((g) => ({ garde_fou: g.name, résultat: g.passed ? "OK" : "ÉCHEC", obtenu: g.actual, seuil: g.threshold })));
console.log(`Fichiers écrits dans : ${outDir}\n`);

if (!allPassed) {
  console.error("❌ Garde-fous non respectés : le pipeline est en échec.");
  process.exitCode = 1;
} else {
  console.log("✅ Tous les garde-fous sont respectés.");
}