// src/etl/extract.js
// ÉTAPE E (Extract) : lire le fichier Excel et renvoyer les lignes BRUTES.
// Règle d'or : aucun nettoyage ici. Les fautes sont conservées pour l'étape T.

import * as XLSX from "xlsx";

const SHEET_NAME = "Tickets";

/**
 * Coeur de l'extraction : fonctionne dans le navigateur ET dans Node.
 * @param {ArrayBuffer|Uint8Array} buffer  contenu du fichier .xlsx
 * @param {string} fileName                nom du fichier (pour les métadonnées)
 * @returns {{ rows: object[], meta: object }}
 */
export function extractFromBuffer(buffer, fileName = "fichier.xlsx") {
  const data = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer;

  // cellDates: les vraies cellules date deviennent des objets Date,
  // les dates écrites en texte restent des chaînes (T s'en occupera).
  const workbook = XLSX.read(data, { type: "array", cellDates: true });

  const sheet = workbook.Sheets[SHEET_NAME];
  if (!sheet) {
    throw new Error(
      `Feuille "${SHEET_NAME}" introuvable. Feuilles disponibles : ${workbook.SheetNames.join(", ")}`
    );
  }

  // Tableau de tableaux : on garde TOUTES les lignes, même vides.
  const matrix = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    raw: true,
    defval: null,
    blankrows: true,
  });

  if (matrix.length === 0) {
    throw new Error(`La feuille "${SHEET_NAME}" est vide.`);
  }

  // Première ligne = en-têtes (on retire seulement les espaces autour des noms).
  const headers = matrix[0].map((h) => (h == null ? "" : String(h).trim()));

  // Numéro de la première ligne Excel de la plage (normalement 1).
  const firstRow = XLSX.utils.decode_range(sheet["!ref"]).s.r + 1;

  const rows = matrix.slice(1).map((cells, i) => {
    const obj = { _row: firstRow + 1 + i }; // numéro de ligne dans Excel
    headers.forEach((h, j) => {
      if (h) obj[h] = cells[j] ?? null;
    });
    return obj;
  });

  return {
    rows,
    meta: {
      fileName,
      sheetName: SHEET_NAME,
      headers: headers.filter(Boolean),
      rowCount: rows.length,
    },
  };
}

/**
 * Version navigateur : lit un File choisi par l'utilisateur.
 * @param {File} file
 */
export async function extractTickets(file) {
  if (!file) {
    throw new Error("Aucun fichier fourni à extractTickets().");
  }
  return extractFromBuffer(await file.arrayBuffer(), file.name);
}