/**
 * SalesChart widget — renders inside the MCP Apps iframe.
 * Receives get_sales_summary structuredContent via app.ontoolresult
 * and draws a plain SVG bar chart (no external chart lib, CSP-safe).
 */
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

type Row = { label: string; revenue: string; order_count: string };
type Payload = { group_by: string; rows: Row[]; total_revenue: string };

const BAR_HEIGHT = 24;
const BAR_GAP = 8;
const LEFT_PAD = 110;
const RIGHT_PAD = 60;
const TOP_PAD = 16;

function SalesChart({ app }: { app: App }) {
  const [data, setData] = useState<Payload | null>(null);

  React.useEffect(() => {
    app.ontoolresult = (params) => {
      try {
        const text = params.content.find((c: { type: string }) => c.type === "text") as { type: string; text: string } | undefined;
        setData(JSON.parse(text?.text ?? "{}"));
      } catch {
        setData(null);
      }
    };
  }, [app]);

  if (!data) return <p style={{ padding: 16, opacity: 0.5 }}>Loading…</p>;
  if (!data.rows?.length) return <p style={{ padding: 16, opacity: 0.5 }}>No data.</p>;

  const values = data.rows.map((r) => parseFloat(r.revenue) || 0);
  const max = Math.max(...values, 1);
  const svgWidth = 480;
  const barAreaWidth = svgWidth - LEFT_PAD - RIGHT_PAD;
  const svgHeight = TOP_PAD + data.rows.length * (BAR_HEIGHT + BAR_GAP) + 8;

  return (
    <div style={{ padding: "12px 16px" }}>
      <p style={{ margin: "0 0 8px", opacity: 0.6, fontSize: 12 }}>
        By {data.group_by} · Total ${parseFloat(data.total_revenue).toFixed(2)}
      </p>
      <svg
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        style={{ width: "100%", maxWidth: svgWidth, display: "block" }}
        aria-label="Sales chart"
      >
        {data.rows.map((row, i) => {
          const val = parseFloat(row.revenue) || 0;
          const barW = Math.max(2, (val / max) * barAreaWidth);
          const y = TOP_PAD + i * (BAR_HEIGHT + BAR_GAP);
          return (
            <g key={i}>
              <text x={LEFT_PAD - 6} y={y + BAR_HEIGHT / 2 + 4} textAnchor="end"
                style={{ fontSize: 11, fill: "currentColor", opacity: 0.7 }}>
                {row.label.length > 14 ? row.label.slice(0, 13) + "…" : row.label}
              </text>
              <rect x={LEFT_PAD} y={y} width={barW} height={BAR_HEIGHT}
                fill="rgb(99,102,241)" rx={3} />
              <text x={LEFT_PAD + barW + 6} y={y + BAR_HEIGHT / 2 + 4}
                style={{ fontSize: 11, fill: "currentColor" }}>
                ${val.toFixed(0)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

(async () => {
  const app = new App({ name: "SalesChart", version: "1.0.0" }, {}, { autoResize: true });
  await app.connect();
  createRoot(document.getElementById("root")!).render(<SalesChart app={app} />);
})();
