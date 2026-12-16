# Step 05 Notes

**Live /mcp URL:** `https://learn-mcp-step-05.rizwanashafi.workers.dev/mcp`

---

## 1NF → 2NF → 3NF Walkthrough

### The flat spreadsheet (`staging.flat_sales`)

The raw data arrives as one row per order line. It has two obvious problems:

1. **Multiple values in one cell** — `product_names` holds `"Laptop, Office Chair"`. A cell should hold exactly one value. This breaks **First Normal Form (1NF)**.
2. **Repeated customer details** — `customer_name`, `customer_email` and `customer_city` are copied onto every line for that customer. When Karachi Foods moves, you have to update dozens of rows. Miss one and the data has two different cities for the same customer. This is an **update anomaly**.

### Step 1 — First Normal Form (1NF)

**Rule:** each cell holds one value; no repeating groups.

**Problem:** `product_names = 'Laptop, Office Chair'` puts two products in one cell.

**Fix:** split into one row per order line, each with a single product. Now every cell holds one fact. The table becomes `order_items (order_id, product_id, quantity, unit_price)`.

### Step 2 — Second Normal Form (2NF)

**Rule:** in a table with a composite key, every non-key column must depend on the *whole* key, not just part of it.

**Problem:** `order_items` has a composite key `(order_id, product_id)`. If we store `product_name` and `category` here, they depend only on `product_id` — half the key. That's a partial dependency.

**Fix:** move product details into their own `products` table, keyed by `product_id`. Now `order_items` stores only `(order_id, product_id, quantity, unit_price)`. Every column depends on the full key.

### Step 3 — Third Normal Form (3NF)

**Rule:** no non-key column should depend on another non-key column.

**Problem:** in `products`, `category_name` depends on `category_id`, not on `product_id`. That's a transitive dependency.

**Fix:** extract categories into their own `categories` table. `products` now stores only `category_id`, and the category name lives exactly once in `categories`.

### The copy we keep on purpose

`order_items.unit_price` stores the price at the time of sale, not a pointer to `products.price`. This technically breaks 3NF, but it's deliberate: the sale price must not change when the catalog price changes later. Keeping this copy is a justified exception.

### Final schema (3NF)

```
customers     — id, org_id, name, email, city
categories    — id, org_id, name
products      — id, org_id, name, category_id (FK→categories), price
orders        — id, org_id, customer_id (FK→customers), order_date, order_number
order_items   — id, org_id, order_id (FK→orders), product_id (FK→products),
                quantity, unit_price  ← kept on purpose
```

---

## ER Diagram

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--|{ order_items : contains
    order_items }|--|| products : refers_to
    products }|--|| categories : belongs_to

    customers {
        uuid id PK
        text org_id
        text name
        text email
        text city
    }

    categories {
        uuid id PK
        text org_id
        text name
    }

    products {
        uuid id PK
        text org_id
        text name
        uuid category_id FK
        numeric price
    }

    orders {
        uuid id PK
        text org_id
        uuid customer_id FK
        date order_date
        text order_number
    }

    order_items {
        uuid id PK
        text org_id
        uuid order_id FK
        uuid product_id FK
        integer quantity
        numeric unit_price
    }
```

---

## Tools built in this step

| Tool | What it does |
|---|---|
| `describe_schema` | Shows all five sales tables with columns, PK flags and FK links |
| `answer_business_question` | Runs one of 10 fixed, reviewed SQL queries scoped to the signed-in company |
| `compare_designs` | Runs monthly-revenue on flat vs normalised tables and shows update anomalies |
| `list_notes`, `get_note`, `create_note`, `delete_note` | Notes from earlier steps, now stored in Neon instead of KV |
| `list_tables`, `describe_table` | Generic schema introspection |

---

## Reflection

**What I learned:** I learned why normal forms exist by watching the same data break in the flat table. The update anomaly — Karachi Foods appearing with two different cities — made the problem concrete. Seeing `describe_schema` show the foreign-key links between tables helped me understand how the joins work.

**What was hard and how I got past it:** The Neon HTTP driver returns `TIMESTAMPTZ` columns as JavaScript `Date` objects, not strings. This caused Zod validation to fail with "expected string, received Date". The fix was to call `.toISOString()` in the row-to-object mapper. I also had to split migrations into `d1/` and `neon/` subdirectories so Wrangler's D1 migration command wouldn't try to run Postgres SQL against SQLite.

**What I will learn next on my own:** I want to understand Hyperdrive (step 06) — specifically how connection pooling works and why the serverless HTTP driver is recommended without it, while Hyperdrive unlocks the full postgres protocol.
