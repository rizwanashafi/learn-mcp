/**
 * OrdersTable widget — renders inside the MCP Apps iframe.
 * Receives list_orders structuredContent via app.ontoolresult.
 * Clicking a row injects an order-detail request into the conversation.
 */
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

type Order = {
  id: string;
  order_number: string;
  order_date: string;
  customer: string;
  total: string;
  item_count: number;
};

type Payload = {
  orders: Order[];
  nextCursor?: string;
  summary: string;
};

function OrdersTable({ app }: { app: App }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [summary, setSummary] = useState("Loading…");

  React.useEffect(() => {
    app.ontoolresult = (params) => {
      try {
        const text = params.content.find((c: { type: string }) => c.type === "text") as { type: string; text: string } | undefined;
        const data: Payload = JSON.parse(text?.text ?? "{}");
        setOrders(data.orders ?? []);
        setSummary(data.summary ?? "");
      } catch {
        setSummary("Could not parse orders.");
      }
    };
  }, [app]);

  return (
    <div style={{ padding: "12px 16px" }}>
      <p style={{ margin: "0 0 8px", opacity: 0.6, fontSize: 12 }}>{summary}</p>
      {orders.length === 0 ? (
        <p style={{ opacity: 0.5 }}>No orders on this page.</p>
      ) : (
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: "left", borderBottom: "1px solid currentColor", opacity: 0.5 }}>
              <th style={{ padding: "4px 8px 4px 0" }}>#</th>
              <th style={{ padding: "4px 8px" }}>Date</th>
              <th style={{ padding: "4px 8px" }}>Customer</th>
              <th style={{ padding: "4px 8px" }}>Items</th>
              <th style={{ padding: "4px 8px 4px 0", textAlign: "right" }}>Total</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr
                key={o.id}
                style={{ cursor: "pointer", borderBottom: "1px solid rgba(128,128,128,0.2)" }}
                onClick={() =>
                  app.sendMessage({
                    role: "user",
                    content: [{ type: "text", text: `Show details for order ${o.order_number}` }],
                  })
                }
              >
                <td style={{ padding: "6px 8px 6px 0", fontWeight: 500 }}>{o.order_number}</td>
                <td style={{ padding: "6px 8px", opacity: 0.7 }}>{o.order_date}</td>
                <td style={{ padding: "6px 8px" }}>{o.customer}</td>
                <td style={{ padding: "6px 8px", opacity: 0.7, textAlign: "center" }}>{o.item_count}</td>
                <td style={{ padding: "6px 0 6px 8px", textAlign: "right", fontWeight: 500 }}>
                  ${o.total}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

(async () => {
  const app = new App({ name: "OrdersTable", version: "1.0.0" }, {}, { autoResize: true });
  await app.connect();
  createRoot(document.getElementById("root")!).render(<OrdersTable app={app} />);
})();
