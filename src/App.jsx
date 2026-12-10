import { useState } from "react";
import { runEtl } from "./etl/pipeline";
import DataTable from "./components/DataTable";
import StarSchema from "./components/StarSchema";
import { DIM_COLORS, FK_COLORS } from "./theme";
import "./App.css";

const TABS = [
  { id: "star", label: "⭐ Modèle en étoile" },
  { id: "dims", label: "🧩 Dimensions" },
  { id: "fact", label: "📊 Table de faits" },
  { id: "rejects", label: "🚫 Rejets & avertissements" },
  { id: "raw", label: "📄 Données brutes" },
];

export default function App() {
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [drag, setDrag] = useState(false);
  const [tab, setTab] = useState("star");
  const [dim, setDim] = useState("DimAgent");

  async function handleFile(file) {
    if (!file) return;
    setLoading(true);
    setError("");
    try {
      setResult(await runEtl(file));
      setTab("star");
    } catch (err) {
      console.error(err);
      setError(err.message);
      setResult(null);
    } finally {
      setLoading(false);
    }
  }

  const colorsFor = (rows, color) =>
    rows?.[0] ? Object.fromEntries(Object.keys(rows[0]).map((k) => [k, color])) : {};

  const s = result?.stats;

  return (
    <div className="app">
      <header className="hero">
        <div className="hero-inner">
          <h1>ETL Lab · Tickets support</h1>
          <p>Extraire → Transformer → Charger : d'un Excel sale à un modèle dimensionnel propre.</p>
        </div>
      </header>

      <main className="container">
        {/* Dépôt du fichier */}
        <section className="card">
          <label
            className={`dropzone ${drag ? "drag" : ""}`}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); handleFile(e.dataTransfer.files[0]); }}
          >
            <input
              type="file"
              accept=".xlsx"
              onChange={(e) => {
                const f = e.target.files[0];
                e.target.value = "";
                handleFile(f);
              }}
            />
            <strong>{loading ? "Traitement en cours…" : "Dépose ton fichier .xlsx ici ou clique pour le choisir"}</strong>
            <small>
              {result ? `Dernier fichier : ${result.meta.fileName} · traité en ${result.durationMs} ms` : "Exemple : tickets_support_sale.xlsx"}
            </small>
          </label>
          {error && <div className="error" style={{ marginTop: 14 }}>⚠️ {error}</div>}
        </section>

        {!result && !loading && (
          <section className="card empty">Charge un fichier pour lancer l'ETL.</section>
        )}

        {result && (
          <>
            {/* Chiffres clés */}
            <section className="stats">
              <div className="stat c-blue"><div className="v">{s.input}</div><div className="l">📥 Lignes lues</div></div>
              <div className="stat c-green"><div className="v">{s.valid}</div><div className="l">✅ Valides</div></div>
              <div className="stat c-red"><div className="v">{s.rejected}</div><div className="l">⛔ Rejetées</div></div>
              <div className="stat c-gray"><div className="v">{s.ignored}</div><div className="l">🧹 Ignorées</div></div>
              <div className="stat c-amber"><div className="v">{s.validWithWarnings}</div><div className="l">⚠️ Valides avec avertissement</div></div>
            </section>

            {/* Pipeline E -> T -> L */}
            <section className="pipeline">
              <div className="step e">
                <h3>E · Extract</h3>
                <p>{result.raw.length} lignes brutes lues dans la feuille « {result.meta.sheetName} »</p>
              </div>
              <div className="arrow">➜</div>
              <div className="step t">
                <h3>T · Transform</h3>
                <p>{s.valid} valides · {s.rejected} rejetées · {s.ignored} ignorées</p>
              </div>
              <div className="arrow">➜</div>
              <div className="step l">
                <h3>L · Load</h3>
                <p>{Object.keys(result.star.dims).length} dimensions · {result.star.fact.length} faits</p>
              </div>
            </section>

            {/* Onglets */}
            <section className="card">
              <nav className="tabs">
                {TABS.map((t) => (
                  <button key={t.id} className={`tab ${tab === t.id ? "active" : ""}`} onClick={() => setTab(t.id)}>
                    {t.label}
                  </button>
                ))}
              </nav>

              <div className="tab-body">
                {tab === "star" && (
                  <>
                    <StarSchema star={result.star} />
                    <h3 className="section-title">Intégrité référentielle (jointures faits → dimensions)</h3>
                    <div className="integrity">
                      {result.star.integrity.map((i) => (
                        <div key={i.fk} className={`pill ${i.ok ? "ok" : "ko"}`}
                             style={{ borderLeftColor: FK_COLORS[i.fk] }}>
                          <strong>{i.fk}</strong> → {i.dim}.{i.pk}
                          <span>{i.ok ? "✓ aucun orphelin" : `✗ ${i.orphans} orphelin(s)`}</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {tab === "dims" && (
                  <>
                    <div className="chips">
                      {Object.keys(result.star.dims).map((name) => (
                        <button key={name} className={`chip ${dim === name ? "active" : ""}`}
                                style={{ borderColor: DIM_COLORS[name], background: dim === name ? DIM_COLORS[name] : "#fff", color: dim === name ? "#fff" : DIM_COLORS[name] }}
                                onClick={() => setDim(name)}>
                          {name} ({result.star.dims[name].length})
                        </button>
                      ))}
                    </div>
                    <DataTable rows={result.star.dims[dim]} columnColors={colorsFor(result.star.dims[dim], DIM_COLORS[dim])} />
                  </>
                )}

                {tab === "fact" && (
                  <DataTable rows={result.star.fact} columnColors={FK_COLORS} />
                )}

                {tab === "rejects" && (
                  <>
                    <h3 className="section-title">⛔ Lignes rejetées</h3>
                    <DataTable rows={result.rejected.map((r) => ({ Ligne: r._row, ID: r.id, Raisons: r.reasons.join(" · ") }))} />
                    <h3 className="section-title" style={{ marginTop: 24 }}>🧹 Lignes ignorées</h3>
                    <DataTable rows={result.ignored.map((r) => ({ Ligne: r._row, Raison: r.reason }))} />
                    <h3 className="section-title" style={{ marginTop: 24 }}>⚠️ Valides avec avertissements</h3>
                    <DataTable rows={result.valid.filter((r) => r.warnings.length).map((r) => ({ Ligne: r._row, ID: r.id, Avertissements: r.warnings.join(" · ") }))} />
                  </>
                )}

                {tab === "raw" && <DataTable rows={result.raw} />}
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}