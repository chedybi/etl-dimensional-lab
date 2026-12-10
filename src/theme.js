// src/theme.js : une couleur par table, réutilisée partout (schéma, onglets, tableaux).

export const DIM_COLORS = {
  FactTickets: "#6366f1",
  DimAgent: "#0ea5e9",
  DimCategorie: "#10b981",
  DimStatut: "#f59e0b",
  DimPriorite: "#ef4444",
  DimDemandeur: "#8b5cf6",
  DimDate: "#ec4899",
};

export const FK_COLORS = {
  AgentKey: DIM_COLORS.DimAgent,
  CategorieKey: DIM_COLORS.DimCategorie,
  StatutKey: DIM_COLORS.DimStatut,
  PrioriteKey: DIM_COLORS.DimPriorite,
  DemandeurKey: DIM_COLORS.DimDemandeur,
  OpenedDateKey: DIM_COLORS.DimDate,
  ResolvedDateKey: DIM_COLORS.DimDate,
};