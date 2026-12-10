// src/etl/transform.js
// ÉTAPE T (Transform) : nettoyer, valider, séparer valides / rejetées / ignorées.
// Les règles viennent de rules.js ; ici on ne met que le moteur.

import {
  COLUMNS,
  IGNORE_IF_ID,
  STATUS_MAP,
  CATEGORY_MAP,
  PRIORITY_MAP,
  AGENT_MAP,
  DATE_CONFIG,
  LIMITS,
  MISSING_REQUESTER,
  NEGATIVE_HOURS_POLICY,
  ID_PATTERN,
  normalizeKey,
} from "./rules.js";

/* ---------- Utilitaires texte ---------- */

function cleanText(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, " ").trim();
  return s === "" ? null : s;
}

function titleCase(s) {
  return s
    .toLowerCase()
    .replace(/(^|[\s'-])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase());
}

function mapValue(raw, map, label, errors) {
  const text = cleanText(raw);
  if (text === null) {
    errors.push(`${label} manquant`);
    return null;
  }
  const out = map[normalizeKey(text)];
  if (!out) {
    errors.push(`${label} inconnu : "${text}"`);
    return null;
  }
  return out;
}

/* ---------- Dates ---------- */

const pad = (n) => String(n).padStart(2, "0");

/** Construit "AAAA-MM-JJTHH:mm" si la date existe vraiment, sinon null. */
function toIso(y, mo, d, hh = 0, mi = 0) {
  const date = new Date(y, mo - 1, d, hh, mi);
  const ok =
    date.getFullYear() === y &&
    date.getMonth() === mo - 1 &&
    date.getDate() === d &&
    hh <= 23 &&
    mi <= 59;
  return ok ? `${y}-${pad(mo)}-${pad(d)}T${pad(hh)}:${pad(mi)}` : null;
}

/** order = "DMY" ou "MDY" : dit si le 1er nombre est le jour ou le mois. */
function dayMonth(order, a, b) {
  return order === "DMY" ? { day: a, month: b } : { day: b, month: a };
}

function dateResult(iso, source) {
  return iso ? { iso } : { error: `date invalide : "${source}"` };
}

/** Renvoie { iso }, { empty: true } ou { error }. */
export function parseDate(value) {
  if (value === null || value === undefined) return { empty: true };

  // Vraie cellule date d'Excel
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return { error: "date illisible" };
    return {
      iso: toIso(
        value.getFullYear(),
        value.getMonth() + 1,
        value.getDate(),
        value.getHours(),
        value.getMinutes()
      ),
    };
  }

  const s = String(value).trim();
  if (s === "") return { empty: true };

  let m;

  // AAAA-MM-JJ [HH:mm] (année en premier : non ambigu)
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/);
  if (m) {
    return dateResult(toIso(+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0)), s);
  }

  // JJ/MM/AAAA ou MM/JJ/AAAA, avec ou sans heure (ordre défini dans rules.js)
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/);
  if (m) {
    const order =
      m[4] !== undefined ? DATE_CONFIG.slashWithTime : DATE_CONFIG.slashWithoutTime;
    const { day, month } = dayMonth(order, +m[1], +m[2]);
    return dateResult(toIso(+m[3], month, day, +(m[4] ?? 0), +(m[5] ?? 0)), s);
  }

  // JJ-MM-AA ou JJ-MM-AAAA, avec ou sans heure
  m = s.match(/^(\d{1,2})-(\d{1,2})-(\d{2}|\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/);
  if (m) {
    const year = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    const { day, month } = dayMonth(DATE_CONFIG.dashShortYear, +m[1], +m[2]);
    return dateResult(toIso(year, month, day, +(m[4] ?? 0), +(m[5] ?? 0)), s);
  }

  return { error: `format de date non reconnu : "${s}"` };
}

/* ---------- Nombres ---------- */

function parseHours(raw) {
  if (raw === null || raw === undefined) return { empty: true };
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? { value: raw } : { error: "temps illisible" };
  }
  const s = String(raw)
    .trim()
    .toLowerCase()
    .replace(/\s*h$/, "")
    .replace(",", ".");
  if (s === "") return { empty: true };
  if (!/^-?\d+(\.\d+)?$/.test(s)) return { error: `temps illisible : "${raw}"` };
  return { value: Number(s) };
}

function parseSatisfaction(raw) {
  const s = cleanText(raw);
  if (s === null) return { value: null };
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    if (n >= LIMITS.satisfaction.min && n <= LIMITS.satisfaction.max) {
      return { value: n };
    }
  }
  return { value: null, warning: `Satisfaction invalide ("${s}") remplacée par vide` };
}

/* ---------- Moteur ---------- */

/**
 * @param {object[]} rawRows  lignes brutes issues de extractTickets()
 * @returns {{ valid, rejected, ignored, stats }}
 */
export function transformTickets(rawRows) {
  const valid = [];
  const rejected = [];
  const ignored = [];
  const seenById = new Map(); // id -> { row, signature }

  for (const raw of rawRows) {
    const rowNo = raw._row;

    // 1) Lignes à ignorer
    const cells = Object.values(COLUMNS).map((c) => cleanText(raw[c]));
    if (cells.every((v) => v === null)) {
      ignored.push({ _row: rowNo, reason: "Ligne vide", raw });
      continue;
    }
    const idKey = normalizeKey(raw[COLUMNS.id]);
    if (idKey !== "" && IGNORE_IF_ID.includes(idKey)) {
      ignored.push({ _row: rowNo, reason: "Ligne parasite (total)", raw });
      continue;
    }

    const errors = [];
    const warnings = [];

    // 2) ID
    const id = cleanText(raw[COLUMNS.id])?.toUpperCase() ?? null;
    if (!id) errors.push("ID manquant");
    else if (!ID_PATTERN.test(id)) errors.push(`ID invalide : "${id}"`);

    // 3) Demandeur
    let requester = cleanText(raw[COLUMNS.requester]);
    if (requester === null) {
      requester = MISSING_REQUESTER;
      warnings.push("Demandeur manquant");
    } else {
      requester = titleCase(requester);
    }

    // 4) Libellés (tables de correspondance)
    const agent = mapValue(raw[COLUMNS.agent], AGENT_MAP, "Agent", errors);
    const category = mapValue(raw[COLUMNS.category], CATEGORY_MAP, "Catégorie", errors);
    const status = mapValue(raw[COLUMNS.status], STATUS_MAP, "Statut", errors);
    const priority = mapValue(raw[COLUMNS.priority], PRIORITY_MAP, "Priorité", errors);

    // 5) Dates
    let openedAt = null;
    const opened = parseDate(raw[COLUMNS.opened]);
    if (opened.empty) errors.push("Date d'ouverture manquante");
    else if (opened.error) errors.push(`Ouverture : ${opened.error}`);
    else openedAt = opened.iso;

    let resolvedAt = null;
    const resolved = parseDate(raw[COLUMNS.resolved]);
    if (resolved.empty) warnings.push("Date de résolution manquante");
    else if (resolved.error) errors.push(`Résolution : ${resolved.error}`);
    else resolvedAt = resolved.iso;

    // Comparaison au JOUR près : une date écrite sans heure vaut 00:00
    if (openedAt && resolvedAt && resolvedAt.slice(0, 10) < openedAt.slice(0, 10)) {
      errors.push("Date de résolution antérieure à l'ouverture");
    }

    // 6) Temps de résolution
    let hours = null;
    const h = parseHours(raw[COLUMNS.hours]);
    if (h.empty) {
      warnings.push("Temps de résolution manquant");
    } else if (h.error) {
      errors.push(h.error);
    } else if (h.value < LIMITS.hours.min) {
      if (NEGATIVE_HOURS_POLICY === "reject") {
        errors.push(`Temps négatif : ${h.value}`);
      } else {
        warnings.push(`Temps négatif (${h.value}) remplacé par vide`);
      }
    } else if (h.value > LIMITS.hours.max) {
      errors.push(`Temps trop grand : ${h.value}`);
    } else {
      hours = h.value;
    }

    // 7) Satisfaction
    const sat = parseSatisfaction(raw[COLUMNS.satisfaction]);
    if (sat.warning) warnings.push(sat.warning);
    const satisfaction = sat.value;

    // 8) Rejet si au moins une erreur
    if (errors.length > 0) {
      rejected.push({ _row: rowNo, id: id ?? "(sans ID)", reasons: errors, raw });
      continue;
    }

    // 9) Doublons (sur les lignes déjà valides)
    const signature = JSON.stringify([
      id, openedAt, resolvedAt, requester, agent, category,
      status, priority, hours, satisfaction,
    ]);
    const first = seenById.get(id);
    if (first) {
      const reason =
        first.signature === signature
          ? `Doublon exact de la ligne ${first.row}`
          : `ID déjà présent avec un contenu différent (ligne ${first.row} conservée)`;
      rejected.push({ _row: rowNo, id, reasons: [reason], raw });
      continue;
    }
    seenById.set(id, { row: rowNo, signature });

    valid.push({
      _row: rowNo,
      id,
      openedAt,
      resolvedAt,
      requester,
      agent,
      category,
      status,
      priority,
      hours,
      satisfaction,
      warnings,
    });
  }

  return {
    valid,
    rejected,
    ignored,
    stats: {
      input: rawRows.length,
      valid: valid.length,
      rejected: rejected.length,
      ignored: ignored.length,
      validWithWarnings: valid.filter((r) => r.warnings.length > 0).length,
    },
  };
}