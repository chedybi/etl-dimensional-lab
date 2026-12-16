# ETL Lab · Tickets support

[![ETL pipeline](https://github.com/chedybi/etl-dimensional-lab/actions/workflows/etl.yml/badge.svg)](https://github.com/chedybi/etl-dimensional-lab/actions/workflows/etl.yml)

Pipeline ETL qui transforme un fichier Excel volontairement « sale » (tickets de support **fictifs**) en un **modèle dimensionnel propre** : extraction, nettoyage et validation, puis chargement en schéma en étoile. Le projet existe sous deux formes : une **interface React** pour explorer le résultat, et un **script en ligne de commande** exécuté automatiquement par GitHub Actions.

![Accueil](docs/Accueil.png)
![Schéma en étoile](docs/schéma-Etoile.png)
![Integrite Referentielle](docs/Integrite.png)

## Le pipeline

| Étape | Fichier | Rôle |
|---|---|---|
| **E**xtract | `src/etl/extract.js` | Lit la feuille « Tickets » et renvoie les lignes brutes, sans rien corriger |
| **T**ransform | `src/etl/transform.js` + `rules.js` | Nettoie, valide, sépare lignes valides / rejetées / ignorées |
| **L**oad | `src/etl/load.js` | Construit le modèle en étoile avec clés de substitution et jointures |

Sur le fichier de test : **61 lignes lues → 51 valides, 8 rejetées, 2 ignorées**.

## Problèmes de qualité traités

- dates en formats mixtes (`JJ/MM/AAAA`, `MM/JJ/AAAA`, `JJ-MM-AA`, `AAAA-MM-JJ`), avec ou sans heure ;
- espaces parasites, casse incohérente, libellés mal écrits (statuts, catégories, priorités) ;
- nombres écrits en texte, avec virgule décimale ou suffixe « h » ;
- temps négatifs (lignes rejetées avec motif), valeurs manquantes ;
- doublons exacts, ID répété avec un contenu différent ;
- ligne vide et ligne « TOTAL » parasite.

## Modèle en étoile

`FactTickets` (une ligne par ticket, mesures `Hours` et `Satisfaction`) relié à `DimAgent`, `DimCategorie`, `DimStatut`, `DimPriorite`, `DimDemandeur` et `DimDate` (utilisée pour les dates d'ouverture et de résolution, avec un membre « Inconnu »). Le contrôle d'intégrité référentielle vérifie qu'aucune clé n'est orpheline.

## Lancer le projet

Prérequis : Node 20 ou plus (testé avec Node 22).

```bash
npm install
npm run dev     # interface React
npm test        # 13 tests (Vitest)
npm run etl     # pipeline en ligne de commande
```

Options du script : `--input fichier.xlsx`, `--out dossier`, `--max-reject-rate 0.2`.

## DataOps

- **Tests automatiques** sur un jeu de données de référence (`tests/fixtures`).
- **Garde-fous qualité** : le pipeline échoue si le taux de rejet dépasse le seuil ou si une clé est orpheline.
- **Intégration continue** (GitHub Actions) : tests et pipeline à chaque push.
- **Artefacts** : CSV, classeur Excel, script `load.sql` pour SQL Server et rapport `quality-report.json`.

## Données

Toutes les données sont fictives et générées pour l'exercice.