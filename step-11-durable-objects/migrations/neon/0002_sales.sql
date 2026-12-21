-- Sales database: normalized schema + demo seed data.
-- Demonstrates 1NF, 2NF and 3NF starting from a flat spreadsheet.

-- ── Staging schema: the flat spreadsheet (intentional anomalies) ──────────────
CREATE SCHEMA IF NOT EXISTS staging;

-- One row per order line. Customer details repeat on every row (update anomaly).
-- product_names may hold "Laptop, Printer" in one cell (1NF violation).
-- category depends on the product, not the order (2NF violation).
CREATE TABLE IF NOT EXISTS staging.flat_sales (
  id             SERIAL         PRIMARY KEY,
  org_id         TEXT           NOT NULL,
  order_date     DATE           NOT NULL,
  order_number   TEXT           NOT NULL,
  customer_name  TEXT           NOT NULL,
  customer_email TEXT           NOT NULL,
  customer_city  TEXT           NOT NULL,
  product_names  TEXT           NOT NULL,
  category       TEXT           NOT NULL,
  unit_price     NUMERIC(10,2)  NOT NULL,
  quantity       INTEGER        NOT NULL,
  total          NUMERIC(10,2)  NOT NULL
);

CREATE INDEX IF NOT EXISTS flat_sales_by_org ON staging.flat_sales (org_id);

-- ── 3NF normalized tables ─────────────────────────────────────────────────────

-- 3NF: city belongs to the customer, stored once.
CREATE TABLE IF NOT EXISTS customers (
  id     UUID  PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT  NOT NULL,
  name   TEXT  NOT NULL,
  email  TEXT  NOT NULL,
  city   TEXT  NOT NULL,
  UNIQUE (org_id, email)
);

-- 3NF: category name belongs to the category, not to the product row.
CREATE TABLE IF NOT EXISTS categories (
  id     UUID  PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT  NOT NULL,
  name   TEXT  NOT NULL,
  UNIQUE (org_id, name)
);

-- 2NF: product name and catalog price belong to the product, not the order line.
CREATE TABLE IF NOT EXISTS products (
  id          UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      TEXT          NOT NULL,
  name        TEXT          NOT NULL,
  category_id UUID          NOT NULL REFERENCES categories (id),
  price       NUMERIC(10,2) NOT NULL CHECK (price > 0),
  UNIQUE (org_id, name)
);

-- 1NF: one row per order (no repeating groups).
CREATE TABLE IF NOT EXISTS orders (
  id           UUID  PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       TEXT  NOT NULL,
  customer_id  UUID  NOT NULL REFERENCES customers (id),
  order_date   DATE  NOT NULL,
  order_number TEXT  NOT NULL,
  UNIQUE (org_id, order_number)
);

-- unit_price is kept as a copy on purpose: the sale price must not change
-- when the catalog price changes later.
CREATE TABLE IF NOT EXISTS order_items (
  id         UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     TEXT          NOT NULL,
  order_id   UUID          NOT NULL REFERENCES orders (id),
  product_id UUID          NOT NULL REFERENCES products (id),
  quantity   INTEGER       NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(10,2) NOT NULL CHECK (unit_price > 0)
);

CREATE INDEX IF NOT EXISTS customers_by_org     ON customers  (org_id);
CREATE INDEX IF NOT EXISTS orders_by_org_date   ON orders     (org_id, order_date DESC);
CREATE INDEX IF NOT EXISTS order_items_by_order ON order_items (order_id);

-- ── Demo seed data (org_id = 'demo') ─────────────────────────────────────────

INSERT INTO categories (id, org_id, name) VALUES
  ('a0000000-0000-0000-0000-000000000001', 'demo', 'Electronics'),
  ('a0000000-0000-0000-0000-000000000002', 'demo', 'Stationery'),
  ('a0000000-0000-0000-0000-000000000003', 'demo', 'Furniture')
ON CONFLICT (org_id, name) DO NOTHING;

INSERT INTO customers (id, org_id, name, email, city) VALUES
  ('b0000000-0000-0000-0000-000000000001', 'demo', 'Karachi Foods',    'orders@kfoods.pk',      'Karachi'),
  ('b0000000-0000-0000-0000-000000000002', 'demo', 'Lahore Traders',   'info@lahoretraders.pk', 'Lahore'),
  ('b0000000-0000-0000-0000-000000000003', 'demo', 'Islamabad Mart',   'buy@imart.pk',          'Islamabad'),
  ('b0000000-0000-0000-0000-000000000004', 'demo', 'Faisalabad Goods', 'fsd@fgoods.pk',         'Faisalabad'),
  ('b0000000-0000-0000-0000-000000000005', 'demo', 'Multan Supplies',  'info@multansupp.pk',    'Multan')
ON CONFLICT (org_id, email) DO NOTHING;

INSERT INTO products (id, org_id, name, category_id, price) VALUES
  ('c0000000-0000-0000-0000-000000000001', 'demo', 'Laptop',        'a0000000-0000-0000-0000-000000000001', 85000.00),
  ('c0000000-0000-0000-0000-000000000002', 'demo', 'Printer',       'a0000000-0000-0000-0000-000000000001', 25000.00),
  ('c0000000-0000-0000-0000-000000000003', 'demo', 'Notebook Pack', 'a0000000-0000-0000-0000-000000000002',   500.00),
  ('c0000000-0000-0000-0000-000000000004', 'demo', 'Pen Set',       'a0000000-0000-0000-0000-000000000002',   300.00),
  ('c0000000-0000-0000-0000-000000000005', 'demo', 'Office Chair',  'a0000000-0000-0000-0000-000000000003', 12000.00),
  ('c0000000-0000-0000-0000-000000000006', 'demo', 'Standing Desk', 'a0000000-0000-0000-0000-000000000003', 45000.00)
ON CONFLICT (org_id, name) DO NOTHING;

-- One order per month of 2025 for variety across the demo dataset.
INSERT INTO orders (id, org_id, customer_id, order_date, order_number) VALUES
  ('d0000000-0000-0000-0000-000000000001', 'demo', 'b0000000-0000-0000-0000-000000000001', '2025-01-15', 'ORD-2025-001'),
  ('d0000000-0000-0000-0000-000000000002', 'demo', 'b0000000-0000-0000-0000-000000000002', '2025-02-10', 'ORD-2025-002'),
  ('d0000000-0000-0000-0000-000000000003', 'demo', 'b0000000-0000-0000-0000-000000000003', '2025-03-05', 'ORD-2025-003'),
  ('d0000000-0000-0000-0000-000000000004', 'demo', 'b0000000-0000-0000-0000-000000000001', '2025-04-20', 'ORD-2025-004'),
  ('d0000000-0000-0000-0000-000000000005', 'demo', 'b0000000-0000-0000-0000-000000000004', '2025-05-08', 'ORD-2025-005'),
  ('d0000000-0000-0000-0000-000000000006', 'demo', 'b0000000-0000-0000-0000-000000000005', '2025-06-15', 'ORD-2025-006'),
  ('d0000000-0000-0000-0000-000000000007', 'demo', 'b0000000-0000-0000-0000-000000000002', '2025-07-22', 'ORD-2025-007'),
  ('d0000000-0000-0000-0000-000000000008', 'demo', 'b0000000-0000-0000-0000-000000000001', '2025-08-11', 'ORD-2025-008'),
  ('d0000000-0000-0000-0000-000000000009', 'demo', 'b0000000-0000-0000-0000-000000000003', '2025-09-03', 'ORD-2025-009'),
  ('d0000000-0000-0000-0000-000000000010', 'demo', 'b0000000-0000-0000-0000-000000000004', '2025-10-18', 'ORD-2025-010'),
  ('d0000000-0000-0000-0000-000000000011', 'demo', 'b0000000-0000-0000-0000-000000000005', '2025-11-25', 'ORD-2025-011'),
  ('d0000000-0000-0000-0000-000000000012', 'demo', 'b0000000-0000-0000-0000-000000000001', '2025-12-05', 'ORD-2025-012')
ON CONFLICT (org_id, order_number) DO NOTHING;

INSERT INTO order_items (id, org_id, order_id, product_id, quantity, unit_price) VALUES
  ('e0000000-0000-0000-0000-000000000001', 'demo', 'd0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001',  2, 85000.00),
  ('e0000000-0000-0000-0000-000000000002', 'demo', 'd0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000005',  5, 12000.00),
  ('e0000000-0000-0000-0000-000000000003', 'demo', 'd0000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000002',  1, 25000.00),
  ('e0000000-0000-0000-0000-000000000004', 'demo', 'd0000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000003', 20,   500.00),
  ('e0000000-0000-0000-0000-000000000005', 'demo', 'd0000000-0000-0000-0000-000000000003', 'c0000000-0000-0000-0000-000000000006',  2, 45000.00),
  ('e0000000-0000-0000-0000-000000000006', 'demo', 'd0000000-0000-0000-0000-000000000003', 'c0000000-0000-0000-0000-000000000005',  3, 12000.00),
  ('e0000000-0000-0000-0000-000000000007', 'demo', 'd0000000-0000-0000-0000-000000000004', 'c0000000-0000-0000-0000-000000000001',  1, 85000.00),
  ('e0000000-0000-0000-0000-000000000008', 'demo', 'd0000000-0000-0000-0000-000000000004', 'c0000000-0000-0000-0000-000000000004', 10,   300.00),
  ('e0000000-0000-0000-0000-000000000009', 'demo', 'd0000000-0000-0000-0000-000000000005', 'c0000000-0000-0000-0000-000000000002',  2, 25000.00),
  ('e0000000-0000-0000-0000-000000000010', 'demo', 'd0000000-0000-0000-0000-000000000005', 'c0000000-0000-0000-0000-000000000003', 50,   500.00),
  ('e0000000-0000-0000-0000-000000000011', 'demo', 'd0000000-0000-0000-0000-000000000006', 'c0000000-0000-0000-0000-000000000005', 10, 12000.00),
  ('e0000000-0000-0000-0000-000000000012', 'demo', 'd0000000-0000-0000-0000-000000000007', 'c0000000-0000-0000-0000-000000000001',  3, 85000.00),
  ('e0000000-0000-0000-0000-000000000013', 'demo', 'd0000000-0000-0000-0000-000000000007', 'c0000000-0000-0000-0000-000000000002',  1, 25000.00),
  ('e0000000-0000-0000-0000-000000000014', 'demo', 'd0000000-0000-0000-0000-000000000008', 'c0000000-0000-0000-0000-000000000006',  1, 45000.00),
  ('e0000000-0000-0000-0000-000000000015', 'demo', 'd0000000-0000-0000-0000-000000000009', 'c0000000-0000-0000-0000-000000000003',100,   500.00),
  ('e0000000-0000-0000-0000-000000000016', 'demo', 'd0000000-0000-0000-0000-000000000009', 'c0000000-0000-0000-0000-000000000004', 50,   300.00),
  ('e0000000-0000-0000-0000-000000000017', 'demo', 'd0000000-0000-0000-0000-000000000010', 'c0000000-0000-0000-0000-000000000001',  1, 85000.00),
  ('e0000000-0000-0000-0000-000000000018', 'demo', 'd0000000-0000-0000-0000-000000000010', 'c0000000-0000-0000-0000-000000000005',  2, 12000.00),
  ('e0000000-0000-0000-0000-000000000019', 'demo', 'd0000000-0000-0000-0000-000000000011', 'c0000000-0000-0000-0000-000000000002',  3, 25000.00),
  ('e0000000-0000-0000-0000-000000000020', 'demo', 'd0000000-0000-0000-0000-000000000011', 'c0000000-0000-0000-0000-000000000006',  2, 45000.00),
  ('e0000000-0000-0000-0000-000000000021', 'demo', 'd0000000-0000-0000-0000-000000000012', 'c0000000-0000-0000-0000-000000000001',  2, 85000.00),
  ('e0000000-0000-0000-0000-000000000022', 'demo', 'd0000000-0000-0000-0000-000000000012', 'c0000000-0000-0000-0000-000000000003', 30,   500.00)
ON CONFLICT (id) DO NOTHING;

-- Flat sales rows for the demo org.
-- Row 1: product_names = 'Laptop, Office Chair' — multiple values in one cell (1NF violation).
-- Rows 1 and 2 share the same order/customer but show customer_city as 'Karachi' vs 'Khi' — update anomaly.
INSERT INTO staging.flat_sales
  (org_id, order_date, order_number, customer_name, customer_email, customer_city, product_names, category, unit_price, quantity, total)
VALUES
  ('demo','2025-01-15','ORD-2025-001','Karachi Foods','orders@kfoods.pk','Karachi','Laptop, Office Chair','Electronics',85000.00,2,170000.00),
  ('demo','2025-01-15','ORD-2025-001','Karachi Foods','orders@kfoods.pk','Khi',    'Office Chair',         'Furniture',  12000.00,5, 60000.00),
  ('demo','2025-02-10','ORD-2025-002','Lahore Traders','info@lahoretraders.pk','Lahore','Printer',         'Electronics',25000.00,1, 25000.00),
  ('demo','2025-02-10','ORD-2025-002','Lahore Traders','info@lahoretraders.pk','Lahore','Notebook Pack',   'Stationery',   500.00,20, 10000.00),
  ('demo','2025-03-05','ORD-2025-003','Islamabad Mart','buy@imart.pk','Islamabad','Standing Desk',         'Furniture',  45000.00,2, 90000.00),
  ('demo','2025-03-05','ORD-2025-003','Islamabad Mart','buy@imart.pk','Islamabad','Office Chair',          'Furniture',  12000.00,3, 36000.00),
  ('demo','2025-04-20','ORD-2025-004','Karachi Foods','orders@kfoods.pk','Karachi','Laptop',               'Electronics',85000.00,1, 85000.00),
  ('demo','2025-04-20','ORD-2025-004','Karachi Foods','orders@kfoods.pk','Karachi','Pen Set',              'Stationery',   300.00,10,  3000.00),
  ('demo','2025-05-08','ORD-2025-005','Faisalabad Goods','fsd@fgoods.pk','Faisalabad','Printer',          'Electronics',25000.00,2, 50000.00),
  ('demo','2025-05-08','ORD-2025-005','Faisalabad Goods','fsd@fgoods.pk','Faisalabad','Notebook Pack',    'Stationery',   500.00,50, 25000.00),
  ('demo','2025-06-15','ORD-2025-006','Multan Supplies','info@multansupp.pk','Multan','Office Chair',     'Furniture',  12000.00,10,120000.00),
  ('demo','2025-07-22','ORD-2025-007','Lahore Traders','info@lahoretraders.pk','Lahore','Laptop',         'Electronics',85000.00,3,255000.00),
  ('demo','2025-07-22','ORD-2025-007','Lahore Traders','info@lahoretraders.pk','Lahore','Printer',        'Electronics',25000.00,1, 25000.00),
  ('demo','2025-08-11','ORD-2025-008','Karachi Foods','orders@kfoods.pk','Karachi','Standing Desk',       'Furniture',  45000.00,1, 45000.00),
  ('demo','2025-09-03','ORD-2025-009','Islamabad Mart','buy@imart.pk','Islamabad','Notebook Pack',        'Stationery',   500.00,100,50000.00),
  ('demo','2025-09-03','ORD-2025-009','Islamabad Mart','buy@imart.pk','Islamabad','Pen Set',              'Stationery',   300.00,50, 15000.00),
  ('demo','2025-10-18','ORD-2025-010','Faisalabad Goods','fsd@fgoods.pk','Faisalabad','Laptop',          'Electronics',85000.00,1, 85000.00),
  ('demo','2025-10-18','ORD-2025-010','Faisalabad Goods','fsd@fgoods.pk','Faisalabad','Office Chair',    'Furniture',  12000.00,2, 24000.00),
  ('demo','2025-11-25','ORD-2025-011','Multan Supplies','info@multansupp.pk','Multan','Printer',          'Electronics',25000.00,3, 75000.00),
  ('demo','2025-11-25','ORD-2025-011','Multan Supplies','info@multansupp.pk','Multan','Standing Desk',    'Furniture',  45000.00,2, 90000.00),
  ('demo','2025-12-05','ORD-2025-012','Karachi Foods','orders@kfoods.pk','Karachi','Laptop',              'Electronics',85000.00,2,170000.00),
  ('demo','2025-12-05','ORD-2025-012','Karachi Foods','orders@kfoods.pk','Karachi','Notebook Pack',       'Stationery',   500.00,30, 15000.00);
