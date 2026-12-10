// src/etl/rules.js
// Règles de nettoyage (configuration). Aucune logique ici, seulement des données.

/** Normalise un texte pour comparer : minuscules, sans accents, sans ponctuation. */
export function normalizeKey(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")   // retire les accents
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")       // ponctuation -> espace
    .trim();
}

/** Lignes à ignorer avant tout traitement. */
export const IGNORE_IF_ID = ["", "total"]; // clé normalisée de "ID Ticket"

/** Colonnes attendues et leur rôle. */
export const COLUMNS = {
  id: "ID Ticket",
  opened: "Date ouverture",
  resolved: "Date résolution",
  requester: "Demandeur",
  agent: "Agent",
  category: "Catégorie",
  status: "Statut",
  priority: "Priorité",
  hours: "Temps résolution (h)",
  satisfaction: "Satisfaction",
};

/** Valeurs standard : clé normalisée -> libellé final. */
export const STATUS_MAP = {
  "ouvert": "Ouvert",
  "en cours": "En cours",
  "resolu": "Résolu",
  "resolue": "Résolu",
  "ferme": "Fermé",
  "fermee": "Fermé",
};

export const CATEGORY_MAP = {
  "reseau": "Réseau",
  "materiel": "Matériel",
  "logiciel": "Logiciel",
  "messagerie": "Messagerie",
  "acces mot de passe": "Accès / Mots de passe",
  "acces mots de passe": "Accès / Mots de passe",
};

export const PRIORITY_MAP = {
  "basse": "Basse",
  "moyenne": "Moyenne",
  "haute": "Haute",
  "critique": "Critique",
};

/** Agents connus : clé normalisée -> nom final. */
export const AGENT_MAP = {
  "sami ben ali": "Sami Ben Ali",
  "rania trabelsi": "Rania Trabelsi",
  "karim jlassi": "Karim Jlassi",
  "mariem gharbi": "Mariem Gharbi",
  "youssef hamdi": "Youssef Hamdi",
};

/**
 * Dates écrites en texte. Pour chaque format, on précise l'ordre jour/mois.
 * À VÉRIFIER sur tes données : une date comme 10/14/2026 ne peut être que MM/JJ
 * (il n'existe pas de 14e mois), ce qui aide à trancher les formats ambigus.
 */
export const DATE_CONFIG = {
  slashWithTime: "DMY",    // ex. 11/10/2026 09:01
  slashWithoutTime: "MDY", // ex. 10/14/2026
  dashShortYear: "DMY",    // ex. 15-09-26 (année sur 2 chiffres -> 20xx)
};

/** Bornes de validité. */
export const LIMITS = {
  hours: { min: 0, max: 1000 },
  satisfaction: { min: 1, max: 5 },
};

/** Valeur de remplacement pour un demandeur manquant (null = laisser vide). */
export const MISSING_REQUESTER = "Inconnu";

/** Temps négatif : "reject" (ligne rejetée) ou "null" (valeur vide + avertissement). */
export const NEGATIVE_HOURS_POLICY = "reject";

/** Format attendu d'un ID de ticket. */
export const ID_PATTERN = /^T-\d+$/;