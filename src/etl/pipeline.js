// src/etl/pipeline.js
// Enchaîne E -> T -> L : les composants React n'appellent que runEtl().

import { extractTickets } from "./extract";
import { transformTickets } from "./transform";
import { loadStar } from "./load";

export async function runEtl(file) {
  const t0 = performance.now();

  const { rows: raw, meta } = await extractTickets(file);
  const transformed = transformTickets(raw);
  const star = loadStar(transformed.valid);

  return {
    meta,
    raw,
    ...transformed, // valid, rejected, ignored, stats
    star,
    durationMs: Math.round(performance.now() - t0),
  };
}