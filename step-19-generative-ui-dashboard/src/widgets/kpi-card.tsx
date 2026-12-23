/**
 * KpiCard widget — shows a grid of key-performance tiles.
 * Receives show_kpi_dashboard structuredContent via app.ontoolresult.
 */
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

type KpiTile = { label: string; value: string; note?: string };
type Payload = { period: string; tiles: KpiTile[] };

function KpiCard({ app }: { app: App }) {
  const [data, setData] = useState<Payload | null>(null);

  React.useEffect(() => {
    app.ontoolresult = (params) => {
      try {
        const text = params.content.find((c: { type: string }) => c.type === "text") as
          | { type: string; text: string }
          | undefined;
        setData(JSON.parse(text?.text ?? "{}"));
      } catch {
        setData(null);
      }
    };
  }, [app]);

  if (!data) return <p style={{ padding: 16, opacity: 0.5 }}>Loading…</p>;

  return (
    <div style={{ padding: "12px 16px" }}>
      <p style={{ margin: "0 0 10px", opacity: 0.6, fontSize: 12 }}>{data.period}</p>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))",
          gap: 10,
        }}
      >
        {data.tiles.map((tile, i) => (
          <div
            key={i}
            style={{
              background: "rgba(99,102,241,0.08)",
              borderRadius: 8,
              padding: "10px 12px",
              minWidth: 0,
            }}
          >
            <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 4 }}>{tile.label}</div>
            <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: "-0.5px" }}>{tile.value}</div>
            {tile.note && (
              <div style={{ fontSize: 11, opacity: 0.5, marginTop: 2 }}>{tile.note}</div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

(async () => {
  const app = new App({ name: "KpiCard", version: "1.0.0" }, {}, { autoResize: true });
  await app.connect();
  createRoot(document.getElementById("root")!).render(<KpiCard app={app} />);
})();
