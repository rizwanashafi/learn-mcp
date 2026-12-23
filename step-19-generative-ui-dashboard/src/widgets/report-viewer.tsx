/**
 * ReportViewer widget — shows a completed sales report result.
 * Receives get_report_result structuredContent via app.ontoolresult.
 */
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

type ReportRow = { [key: string]: string | number };
type Section = { title: string; rows: ReportRow[] };
type Payload = {
  reportId: string;
  dateFrom: string;
  dateTo: string;
  status: string;
  sections: Section[];
};

function ReportViewer({ app }: { app: App }) {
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
  if (data.status !== "complete") {
    return (
      <div style={{ padding: 16 }}>
        <p style={{ opacity: 0.6, fontSize: 13 }}>
          Report {data.reportId} — status: <strong>{data.status}</strong>
        </p>
        <p style={{ opacity: 0.5, fontSize: 12 }}>
          {data.status === "queued" || data.status === "running"
            ? "Still running — try again in a moment."
            : "Report did not complete."}
        </p>
      </div>
    );
  }

  return (
    <div style={{ padding: "12px 16px" }}>
      <p style={{ margin: "0 0 10px", opacity: 0.6, fontSize: 12 }}>
        {data.dateFrom} → {data.dateTo}
      </p>
      {data.sections.map((section, si) => (
        <div key={si} style={{ marginBottom: 16 }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>{section.title}</div>
          {section.rows.length === 0 ? (
            <p style={{ opacity: 0.5, fontSize: 12 }}>No data.</p>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead>
                <tr>
                  {Object.keys(section.rows[0]!).map((k) => (
                    <th
                      key={k}
                      style={{
                        textAlign: "left",
                        padding: "4px 8px",
                        borderBottom: "1px solid rgba(128,128,128,0.2)",
                        opacity: 0.6,
                        fontWeight: 600,
                      }}
                    >
                      {k}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {section.rows.slice(0, 10).map((row, ri) => (
                  <tr key={ri}>
                    {Object.values(row).map((v, vi) => (
                      <td
                        key={vi}
                        style={{ padding: "4px 8px", borderBottom: "1px solid rgba(128,128,128,0.08)" }}
                      >
                        {String(v)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}
    </div>
  );
}

(async () => {
  const app = new App({ name: "ReportViewer", version: "1.0.0" }, {}, { autoResize: true });
  await app.connect();
  createRoot(document.getElementById("root")!).render(<ReportViewer app={app} />);
})();
