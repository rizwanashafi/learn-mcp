/**
 * OrderForm widget — renders inside the MCP Apps iframe.
 * Pre-populates with the product list from the create_order tool input.
 * Sends a natural-language order request so Claude calls create_order.
 */
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

type Product = { id: string; sku: string; name: string; price: string };
type LineItem = { product_id: string; quantity: number };

function OrderForm({ app }: { app: App }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [customer, setCustomer] = useState("");
  const [lines, setLines] = useState<LineItem[]>([{ product_id: "", quantity: 1 }]);
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState("");

  React.useEffect(() => {
    app.ontoolresult = (params) => {
      try {
        const text = params.content.find((c: { type: string }) => c.type === "text") as { type: string; text: string } | undefined;
        const data = JSON.parse(text?.text ?? "{}");
        if (Array.isArray(data.products)) setProducts(data.products as Product[]);
      } catch {
        // non-fatal
      }
    };
  }, [app]);

  function addLine() {
    setLines((prev: LineItem[]) => [...prev, { product_id: "", quantity: 1 }]);
  }

  function removeLine(i: number) {
    setLines((prev: LineItem[]) => prev.filter((_: LineItem, idx: number) => idx !== i));
  }

  function updateLine(i: number, field: keyof LineItem, value: string | number) {
    setLines((prev: LineItem[]) =>
      prev.map((l: LineItem, idx: number) => idx === i ? { ...l, [field]: value } : l)
    );
  }

  async function submit() {
    if (!customer.trim()) { setStatus("Customer name required."); return; }
    const validLines = lines.filter((l: LineItem) => l.product_id && l.quantity > 0);
    if (!validLines.length) { setStatus("Add at least one product."); return; }
    setSubmitting(true);
    setStatus("");
    const itemList = validLines
      .map((l: LineItem) => {
        const p = products.find((p: Product) => p.id === l.product_id);
        return `${l.quantity}× ${p?.name ?? l.product_id}`;
      })
      .join(", ");
    app.sendMessage({
      role: "user",
      content: [{
        type: "text",
        text: `Create an order for customer "${customer}" with these items: ${itemList}`,
      }],
    });
    setStatus("Order request sent — Claude will confirm.");
    setSubmitting(false);
  }

  const inputStyle: React.CSSProperties = {
    padding: "6px 8px", border: "1px solid rgba(128,128,128,0.4)", borderRadius: 4,
    background: "transparent", color: "inherit", fontSize: 13, width: "100%",
  };

  return (
    <div style={{ padding: "12px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
      <div>
        <label style={{ fontSize: 12, opacity: 0.6, display: "block", marginBottom: 4 }}>Customer name</label>
        <input
          value={customer}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setCustomer(e.target.value)}
          placeholder="e.g. Acme Hardware"
          style={inputStyle}
        />
      </div>

      <div>
        <label style={{ fontSize: 12, opacity: 0.6, display: "block", marginBottom: 4 }}>Items</label>
        {lines.map((line: LineItem, i: number) => (
          <div key={i} style={{ display: "flex", gap: 8, marginBottom: 6, alignItems: "center" }}>
            <select
              value={line.product_id}
              onChange={(e: React.ChangeEvent<HTMLSelectElement>) => updateLine(i, "product_id", e.target.value)}
              style={{ ...inputStyle, flex: 1 }}
            >
              <option value="">— pick product —</option>
              {products.map((p: Product) => (
                <option key={p.id} value={p.id}>{p.name} (${p.price})</option>
              ))}
            </select>
            <input
              type="number"
              min={1}
              max={999}
              value={line.quantity}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => updateLine(i, "quantity", parseInt(e.target.value) || 1)}
              style={{ ...inputStyle, width: 64 }}
            />
            {lines.length > 1 && (
              <button
                onClick={() => removeLine(i)}
                style={{ background: "none", border: "none", cursor: "pointer", opacity: 0.5, fontSize: 16 }}
              >×</button>
            )}
          </div>
        ))}
        <button
          onClick={addLine}
          style={{ fontSize: 12, opacity: 0.6, background: "none", border: "none", cursor: "pointer", padding: 0 }}
        >+ add item</button>
      </div>

      {status && <p style={{ fontSize: 12, margin: 0, opacity: 0.7 }}>{status}</p>}

      <button
        onClick={submit}
        disabled={submitting}
        style={{
          padding: "8px 16px", borderRadius: 6, border: "none",
          background: "rgb(99,102,241)", color: "#fff", fontWeight: 600,
          cursor: submitting ? "not-allowed" : "pointer", fontSize: 13,
        }}
      >
        {submitting ? "Sending…" : "Place order"}
      </button>
    </div>
  );
}

(async () => {
  const app = new App({ name: "OrderForm", version: "1.0.0" }, {}, { autoResize: true });
  await app.connect();
  createRoot(document.getElementById("root")!).render(<OrderForm app={app} />);
})();
