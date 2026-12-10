// src/etl/load.js
// ÉTAPE L (Load) : construit le modèle en étoile en mémoire.
// - chaque dimension reçoit des clés de substitution (1, 2, 3...)
// - la table de faits référence ces clés (jointures par clé étrangère)

const MONTHS = ["Janvier","Février","Mars","Avril","Mai","Juin","Juillet","Août","Septembre","Octobre","Novembre","Décembre"];
const DAYS = ["Dimanche","Lundi","Mardi","Mercredi","Jeudi","Vendredi","Samedi"];

const STATUS_ORDER = ["Ouvert", "En cours", "Résolu", "Fermé"];
const PRIORITY_ORDER = ["Basse", "Moyenne", "Haute", "Critique"];

/** Clé de la dimension date pour "pas de date" (ticket non résolu / date inconnue). */
export const UNKNOWN_DATE_KEY = -1;

/** Description des relations faits -> dimensions (sert aussi au schéma visuel). */
export const SCHEMA = {
  fact: "FactTickets",
  relations: [
    { fk: "AgentKey", dim: "DimAgent", pk: "AgentKey" },
    { fk: "CategorieKey", dim: "DimCategorie", pk: "CategorieKey" },
    { fk: "StatutKey", dim: "DimStatut", pk: "StatutKey" },
    { fk: "PrioriteKey", dim: "DimPriorite", pk: "PrioriteKey" },
    { fk: "DemandeurKey", dim: "DimDemandeur", pk: "DemandeurKey" },
    { fk: "OpenedDateKey", dim: "DimDate", pk: "DateKey" },
    { fk: "ResolvedDateKey", dim: "DimDate", pk: "DateKey" },
  ],
};

/** Dimension simple : valeurs distinctes -> lignes avec clé de substitution. */
function buildDim(values, keyName, nameName, order = null, extra = () => ({})) {
  const distinct = [...new Set(values.filter((v) => v !== null && v !== undefined))];
  distinct.sort((a, b) =>
    order
      ? order.indexOf(a) - order.indexOf(b)
      : String(a).localeCompare(String(b), "fr")
  );
  const rows = distinct.map((value, i) => ({
    [keyName]: i + 1,
    [nameName]: value,
    ...extra(value, i),
  }));
  const lookup = new Map(rows.map((r) => [r[nameName], r[keyName]]));
  return { rows, lookup };
}

/** Dimension date : une ligne par jour + une ligne "Inconnu" (clé -1). */
function buildDateDim(isoDates) {
  const days = [...new Set(isoDates.filter(Boolean).map((d) => d.slice(0, 10)))].sort();
  const rows = days.map((day) => {
    const [y, m, d] = day.split("-").map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return {
      DateKey: y * 10000 + m * 100 + d, // ex. 20261014
      Date: day,
      Annee: y,
      Trimestre: `T${Math.ceil(m / 3)}`,
      Mois: m,
      NomMois: MONTHS[m - 1],
      Jour: d,
      NomJour: DAYS[weekday],
    };
  });
  rows.unshift({
    DateKey: UNKNOWN_DATE_KEY,
    Date: null,
    Annee: null,
    Trimestre: "—",
    Mois: null,
    NomMois: "Inconnu",
    Jour: null,
    NomJour: "Inconnu",
  });
  return rows;
}

const dateKeyOf = (iso) =>
  iso ? Number(iso.slice(0, 10).replaceAll("-", "")) : UNKNOWN_DATE_KEY;

/** Vérifie que chaque clé étrangère de la table de faits existe dans sa dimension. */
function checkIntegrity(dims, fact) {
  return SCHEMA.relations.map(({ fk, dim, pk }) => {
    const keys = new Set(dims[dim].map((r) => r[pk]));
    const orphans = fact.filter((f) => !keys.has(f[fk])).length;
    return { fk, dim, pk, orphans, ok: orphans === 0 };
  });
}

/**
 * @param {object[]} validRows  lignes valides issues de transformTickets()
 * @returns {{ dims: Record<string, object[]>, fact: object[], integrity: object[] }}
 */
export function loadStar(validRows) {
  const agent = buildDim(validRows.map((r) => r.agent), "AgentKey", "Agent");
  const categorie = buildDim(validRows.map((r) => r.category), "CategorieKey", "Categorie");
  const statut = buildDim(validRows.map((r) => r.status), "StatutKey", "Statut", STATUS_ORDER);
  const priorite = buildDim(
    validRows.map((r) => r.priority),
    "PrioriteKey",
    "Priorite",
    PRIORITY_ORDER,
    (p) => ({ Rang: PRIORITY_ORDER.indexOf(p) + 1 })
  );
  const demandeur = buildDim(validRows.map((r) => r.requester), "DemandeurKey", "Demandeur");
  const dimDate = buildDateDim([
    ...validRows.map((r) => r.openedAt),
    ...validRows.map((r) => r.resolvedAt),
  ]);

  // Table de faits : une ligne par ticket, avec les clés étrangères (jointures)
  const fact = validRows.map((r, i) => ({
    TicketKey: i + 1,
    TicketId: r.id,
    AgentKey: agent.lookup.get(r.agent),
    CategorieKey: categorie.lookup.get(r.category),
    StatutKey: statut.lookup.get(r.status),
    PrioriteKey: priorite.lookup.get(r.priority),
    DemandeurKey: demandeur.lookup.get(r.requester),
    OpenedDateKey: dateKeyOf(r.openedAt),
    ResolvedDateKey: dateKeyOf(r.resolvedAt),
    Hours: r.hours,
    Satisfaction: r.satisfaction,
  }));

  const dims = {
    DimAgent: agent.rows,
    DimCategorie: categorie.rows,
    DimStatut: statut.rows,
    DimPriorite: priorite.rows,
    DimDemandeur: demandeur.rows,
    DimDate: dimDate,
  };

  return { dims, fact, integrity: checkIntegrity(dims, fact) };
}