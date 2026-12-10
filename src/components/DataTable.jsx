// src/components/DataTable.jsx

function formatCell(v) {
  if (v === null || v === undefined || v === "") return <span className="null">—</span>;
  if (v instanceof Date) return v.toLocaleString("fr-FR");
  if (Array.isArray(v)) return v.length ? v.join(" | ") : <span className="null">—</span>;
  return String(v);
}

export default function DataTable({ rows, columnColors = {}, maxRows = 200 }) {
  if (!rows || rows.length === 0) {
    return <div className="empty">Aucune ligne à afficher.</div>;
  }
  const columns = Object.keys(rows[0]);
  const shown = rows.slice(0, maxRows);

  return (
    <>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c} style={{ borderTopColor: columnColors[c] ?? "transparent" }}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row, i) => (
              <tr key={i}>
                {columns.map((c) => (
                  <td key={c} className={typeof row[c] === "number" ? "num" : ""}>
                    {formatCell(row[c])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="table-note">
        {rows.length} ligne{rows.length > 1 ? "s" : ""}
        {rows.length > maxRows ? ` (${maxRows} premières affichées)` : ""}
      </p>
    </>
  );
}