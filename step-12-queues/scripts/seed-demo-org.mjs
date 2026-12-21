/**
 * Seed demo products, customers and a tenant record for the test org
 * created via sign-up (mcp-test@example.com).
 *
 * Usage:
 *   DATABASE_URL="<owner connection string>" node scripts/seed-demo-org.mjs
 */
import postgres from "postgres";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) { console.error("DATABASE_URL not set"); process.exit(1); }

const ORG_ID = "3mK9G3nM73fywEObSuuznxTBiJ93s4Qy";   // created by mcp-test@example.com

const sql = postgres(DATABASE_URL, { max: 1, ssl: "require" });

try {
  // 1. Register the tenant (shared tier)
  await sql`
    INSERT INTO tenants (org_id, tier)
    VALUES (${ORG_ID}, 'shared')
    ON CONFLICT (org_id) DO NOTHING
  `;
  console.log("✓ Tenant registered");

  // 2. Category
  const [cat] = await sql`
    INSERT INTO categories (name)
    VALUES ('Electronics')
    ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
    RETURNING id
  `;
  console.log("✓ Category:", cat.id);

  // 3. Products
  const products = [
    { sku: "LAPTOP-001",  name: "Laptop Pro 15",     price: "1299.99", category_id: cat.id },
    { sku: "MOUSE-001",   name: "Wireless Mouse",    price:   "29.99", category_id: cat.id },
    { sku: "KB-001",      name: "Mechanical Keyboard",price:  "89.99", category_id: cat.id },
    { sku: "MONITOR-001", name: "4K Monitor 27\"",   price:  "499.99", category_id: cat.id },
    { sku: "HEADSET-001", name: "Noise Cancelling Headset", price: "199.99", category_id: cat.id },
  ];

  const insertedProducts = [];
  for (const p of products) {
    const [row] = await sql`
      INSERT INTO products (org_id, sku, name, unit_price, category_id)
      VALUES (${ORG_ID}, ${p.sku}, ${p.name}, ${p.price}, ${p.category_id})
      ON CONFLICT (org_id, sku) DO UPDATE SET name = EXCLUDED.name
      RETURNING id, name, unit_price
    `;
    insertedProducts.push(row);
    console.log(`  ✓ Product: ${row.name} ($${row.unit_price}) — id: ${row.id}`);
  }

  // 4. Customers
  const customers = [
    { name: "Acme Corp",    email: "orders@acme.com",      city: "Karachi" },
    { name: "Beta Ltd",     email: "purchase@beta.com",    city: "Lahore"  },
    { name: "Gamma Retail", email: "buying@gamma.com",     city: "Islamabad" },
  ];

  for (const c of customers) {
    const [row] = await sql`
      INSERT INTO customers (org_id, name, email, city)
      VALUES (${ORG_ID}, ${c.name}, ${c.email}, ${c.city})
      ON CONFLICT (org_id, email) DO NOTHING
      RETURNING id, name
    `;
    if (row) console.log(`  ✓ Customer: ${row.name} — id: ${row.id}`);
  }

  console.log("\n✅ Seed complete. Use these IDs when testing tools in Claude Desktop:");
  console.log("   org_id:      ", ORG_ID);
  console.log("   products:    run find_products tool to see all product IDs");
  console.log("   customers:   run list_customers tool to see all customer IDs");

} catch (err) {
  console.error("❌ Seed failed:", err.message);
} finally {
  await sql.end();
}
