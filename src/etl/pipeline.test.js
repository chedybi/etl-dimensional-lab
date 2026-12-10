import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { extractFromBuffer } from "./extract";
import { transformTickets, parseDate } from "./transform";
import { loadStar, UNKNOWN_DATE_KEY } from "./load";

const FILE = new URL("../../tests/fixtures/tickets_support_sale.xlsx", import.meta.url);

function runPipeline() {
  const { rows, meta } = extractFromBuffer(readFileSync(FILE), "tickets_support_sale.xlsx");
  const transformed = transformTickets(rows);
  const star = loadStar(transformed.valid);
  return { rows, meta, ...transformed, star };
}

describe("Extract", () => {
  it("lit 61 lignes brutes, la dernière étant la ligne TOTAL", () => {
    const { rows, meta } = runPipeline();
    expect(meta.rowCount).toBe(61);
    expect(rows.at(-1)["ID Ticket"]).toBe("TOTAL");
    expect(rows.at(-1)._row).toBe(62);
  });
});

describe("Transform", () => {
  it("sépare 51 valides, 8 rejetées et 2 ignorées", () => {
    const { stats } = runPipeline();
    expect(stats).toMatchObject({ input: 61, valid: 51, rejected: 8, ignored: 2 });
  });

  it("rejette 4 temps négatifs, 3 doublons exacts et 1 ID en conflit", () => {
    const { rejected } = runPipeline();
    const reasons = rejected.flatMap((r) => r.reasons);
    expect(reasons.filter((r) => r.startsWith("Temps négatif")).length).toBe(4);
    expect(reasons.filter((r) => r.startsWith("Doublon exact")).length).toBe(3);
    expect(reasons.filter((r) => r.startsWith("ID déjà présent")).length).toBe(1);
  });

  it("ignore la ligne vide et la ligne TOTAL", () => {
    const { ignored } = runPipeline();
    expect(ignored.map((r) => r.reason)).toEqual(["Ligne vide", "Ligne parasite (total)"]);
  });
});

describe("parseDate", () => {
  it("JJ/MM/AAAA avec heure", () => {
    expect(parseDate("11/10/2026 09:01").iso).toBe("2026-10-11T09:01");
  });
  it("MM/JJ/AAAA sans heure", () => {
    expect(parseDate("10/14/2026").iso).toBe("2026-10-14T00:00");
  });
  it("JJ-MM-AA", () => {
    expect(parseDate("15-09-26").iso).toBe("2026-09-15T00:00");
  });
  it("AAAA-MM-JJ avec heure", () => {
    expect(parseDate("2026-09-15 09:00").iso).toBe("2026-09-15T09:00");
  });
  it("date impossible : erreur", () => {
    expect(parseDate("31/02/2026 10:00").error).toBeDefined();
  });
  it("valeur vide", () => {
    expect(parseDate(null).empty).toBe(true);
  });
});

describe("Load", () => {
  it("construit 51 faits, sans clé orpheline", () => {
    const { star } = runPipeline();
    expect(star.fact.length).toBe(51);
    expect(star.integrity.every((i) => i.ok)).toBe(true);
  });

  it("garde un ID de ticket unique dans la table de faits", () => {
    const { star } = runPipeline();
    const ids = star.fact.map((f) => f.TicketId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("prévoit une ligne « Inconnu » dans la dimension date", () => {
    const { star } = runPipeline();
    expect(star.dims.DimDate.some((d) => d.DateKey === UNKNOWN_DATE_KEY)).toBe(true);
  });
});