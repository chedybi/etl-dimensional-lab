// src/components/StarSchema.jsx
// Schéma en étoile dessiné en SVG : la table de faits au centre, les dimensions autour,
// chaque ligne part de la clé étrangère concernée.

import { DIM_COLORS, FK_COLORS } from "../theme";
import { SCHEMA } from "../etl/load";

const ROW_H = 20;
const HEAD_H = 34;
const BOX_W = 210;
const FACT = { x: 355, y: 60, w: 250 };
const POS = {
  DimAgent: { x: 30, y: 30 },
  DimCategorie: { x: 30, y: 170 },
  DimStatut: { x: 30, y: 310 },
  DimDate: { x: 720, y: 20 },
  DimPriorite: { x: 720, y: 250 },
  DimDemandeur: { x: 720, y: 390 },
};

const FACT_COLUMNS = [
  { name: "TicketKey", tag: "PK" },
  { name: "TicketId", tag: "ID" },
  ...SCHEMA.relations.map((r) => ({ name: r.fk, tag: "FK", color: FK_COLORS[r.fk] })),
  { name: "Hours", tag: "mesure" },
  { name: "Satisfaction", tag: "mesure" },
];

function Box({ name, x, y, w, columns, count, color }) {
  const h = HEAD_H + columns.length * ROW_H;
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx="10" fill="#fff" stroke={color} strokeWidth="2" />
      <path
        d={`M${x} ${y + HEAD_H} V${y + 10} a10 10 0 0 1 10 -10 H${x + w - 10} a10 10 0 0 1 10 10 V${y + HEAD_H} Z`}
        fill={color}
      />
      <text x={x + 12} y={y + 22} fill="#fff" fontWeight="700" fontSize="14">{name}</text>
      <text x={x + w - 12} y={y + 22} fill="#fff" fontSize="11" textAnchor="end" opacity="0.9">
        {count} lignes
      </text>
      {columns.map((c, i) => {
        const top = y + HEAD_H + i * ROW_H;
        return (
          <g key={c.name}>
            {i % 2 === 1 && <rect x={x + 1} y={top} width={w - 2} height={ROW_H} fill={color} opacity="0.07" />}
            <text x={x + 12} y={top + 14} fontSize="12" fill="#1f2937">{c.name}</text>
            <text x={x + w - 12} y={top + 14} fontSize="10" fontWeight="700" textAnchor="end" fill={c.color ?? color}>
              {c.tag}
            </text>
          </g>
        );
      })}
    </g>
  );
}

export default function StarSchema({ star }) {
  const dimColumns = (name) => {
    const first = star.dims[name][0] ?? {};
    return Object.keys(first).map((c, i) => ({ name: c, tag: i === 0 ? "PK" : "" }));
  };

  const lines = SCHEMA.relations.map((rel) => {
    const idx = FACT_COLUMNS.findIndex((c) => c.name === rel.fk);
    const pos = POS[rel.dim];
    const left = pos.x < FACT.x;
    const x1 = left ? FACT.x : FACT.x + FACT.w;
    const x2 = left ? pos.x + BOX_W : pos.x;
    const y1 = FACT.y + HEAD_H + idx * ROW_H + ROW_H / 2;
    const y2 = pos.y + HEAD_H / 2 + (rel.fk === "ResolvedDateKey" ? 12 : 0);
    const mx = (x1 + x2) / 2;
    return {
      rel, left, x1, y1, x2, y2,
      d: `M${x1} ${y1} C${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`,
      color: FK_COLORS[rel.fk],
    };
  });

  return (
    <div className="svg-scroll">
      <svg viewBox="0 0 960 500" width="100%" style={{ minWidth: 760 }} role="img"
           aria-label="Schéma en étoile du modèle dimensionnel">
        {lines.map((l) => (
          <g key={l.rel.fk}>
            <path d={l.d} fill="none" stroke={l.color} strokeWidth="2.5" opacity="0.85" />
            <circle cx={l.x1} cy={l.y1} r="4" fill={l.color} />
            <circle cx={l.x2} cy={l.y2} r="4" fill={l.color} />
            <text x={l.left ? l.x1 - 6 : l.x1 + 6} y={l.y1 - 6} fontSize="12" fontWeight="700"
                  fill={l.color} textAnchor={l.left ? "end" : "start"}>*</text>
            <text x={l.left ? l.x2 + 6 : l.x2 - 6} y={l.y2 - 6} fontSize="12" fontWeight="700"
                  fill={l.color} textAnchor={l.left ? "start" : "end"}>1</text>
          </g>
        ))}

        {Object.entries(POS).map(([name, p]) => (
          <Box key={name} name={name} x={p.x} y={p.y} w={BOX_W}
               columns={dimColumns(name)} count={star.dims[name].length} color={DIM_COLORS[name]} />
        ))}

        <Box name="FactTickets" x={FACT.x} y={FACT.y} w={FACT.w}
             columns={FACT_COLUMNS} count={star.fact.length} color={DIM_COLORS.FactTickets} />
      </svg>
    </div>
  );
}