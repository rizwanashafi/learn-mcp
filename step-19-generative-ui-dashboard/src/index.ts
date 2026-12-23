// ZodLazy is marked /*@__PURE__*/ in Zod 4 — esbuild tree-shakes it from the
// Workers bundle, breaking z.lazy() inside preloadSchemas() (shimsWorkerd.mjs).
// This named import keeps the assignment alive in the bundle. code 10021.
import { z, ZodLazy as _ZodLazy } from "zod";
import { McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { getCodec, confirmGate } from "./confirm";
import { env } from "cloudflare:workers";
import { handleAuthRoutes } from "./routes";
import { type TenantContext, tenantKey, tenantObjectName } from "./tenant";
import type { UserState } from "./user-state";
import { verifyRequest } from "./auth-middleware";
import { connectionFor, resolveTier, tierCacheKey } from "./tenant-router";
import { forTenant } from "./db";
import { embedOne } from "./embed";
import { RESOURCE_MIME_TYPE, RESOURCE_URI_META_KEY } from "@modelcontextprotocol/ext-apps";
import { html as ordersTableHtml } from "./widgets/generated/orders-table";
import { html as salesChartHtml } from "./widgets/generated/sales-chart";
import { html as orderFormHtml } from "./widgets/generated/order-form";
import { html as kpiCardHtml } from "./widgets/generated/kpi-card";
import { html as reportViewerHtml } from "./widgets/generated/report-viewer";
import type { SalesReportParams } from "./sales-report-workflow";

// ── Tasks extension helpers ───────────────────────────────────────────────────

type WorkflowStatus = "queued" | "running" | "complete" | "errored" | "terminated" | "waitingForPause" | "paused";
type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

/** Map a Cloudflare Workflow status + DB status to an MCP task status. */
function workflowToTaskStatus(wfStatus: WorkflowStatus | null, dbStatus: string): TaskStatus {
  if (wfStatus === "complete" || dbStatus === "complete") return "completed";
  if (wfStatus === "errored"  || dbStatus === "failed")   return "failed";
  if (wfStatus === "terminated" || dbStatus === "cancelled") return "cancelled";
  if (dbStatus === "awaiting_confirmation") return "input_required";
  return "working";
}

type EnvWithSalesReport = Env & { SALES_REPORT?: Workflow };

// ── Shared helpers ────────────────────────────────────────────────────────────

const fail = (text: string) => ({
  isError: true,
  content: [{ type: "text" as const, text }],
});

const reply = <T extends Record<string, unknown>>(
  text: string,
  data: T,
  extra?: Record<string, unknown>,
) => ({
  content: [{ type: "text" as const, text }],
  structuredContent: data,
  ...extra,
});

function encodeCursor(offset: number): string { return btoa(String(offset)); }
function decodeCursor(cursor: string): number {
  try { return Math.max(0, parseInt(atob(cursor), 10)); }
  catch { return 0; }
}

// ── Notes types ───────────────────────────────────────────────────────────────

const tagEnum = z.enum(["call", "meeting", "follow_up", "other"]);
const summary = z.object({ title: z.string(), tag: tagEnum, createdAt: z.string() });
type Summary = z.infer<typeof summary>;
const noteSchema = summary.extend({ id: z.string().uuid(), body: z.string() });
type Note = z.infer<typeof noteSchema>;
const noteId = z.string().uuid().describe("Note ID, exactly as returned by list_notes or create_note");

type NoteRow = { id: string; user_id: string; org_id: string; title: string; body: string; tag: string; created_at: string | Date };

function rowToNote(row: NoteRow): Note {
  const createdAt = row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at;
  return { id: row.id, title: row.title, tag: row.tag as Summary["tag"], body: row.body, createdAt };
}

// "not found" is the same message whether the row is missing or belongs to
// another company: different messages would reveal which IDs exist (book 19.10).
const notFound = (id: string, kind = "note") =>
  fail(`No ${kind} has the ID ${id}. Use list_${kind}s to find the right ID.`);

// ── MCP server (one per request, context baked into closure) ─────────────────

function createServer(ctx: TenantContext) {
  const { userId, orgId, role } = ctx;
  const server = new McpServer(
    { name: "learn-mcp-step-19", version: "0.1.0" },
    // Wire the HMAC codec so _meta.requestState is decoded before tool handlers run.
    // We pass a wrapper so codec creation is deferred until the first echoed requestState,
    // not at server-construction time (keeps startup fast and avoids init-time env errors).
    // ctx.mcpReq.requestState<ConfirmPayload>() returns the verified payload on retry.
    { requestState: { verify: (state, ctx) => getCodec().verify(state, ctx) } },
  );
  // Lazily open the Neon connection — only DO-only tools (view_draft, clear_draft,
  // add_to_draft first leg) must not pay for a Postgres connection they don't need.
  let _conn: ReturnType<typeof connectionFor> | undefined;
  const conn = () => (_conn ??= connectionFor(ctx, env));

  // ── Notes tools ────────────────────────────────────────────────────────────

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description: "List account notes, newest first. Use get_note for the full text.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(10),
        cursor: z.string().max(100).optional().describe("nextCursor from the previous page"),
      }),
      outputSchema: z.object({
        notes: z.array(summary.extend({ id: z.string().uuid() })),
        nextCursor: z.string().optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, cursor }) => {
      const offset = cursor ? decodeCursor(cursor) : 0;
      return forTenant(conn(), orgId, async (sql) => {
        const rows = await sql<NoteRow[]>`
          SELECT id, user_id, org_id, title, tag, created_at, body
          FROM notes
          WHERE org_id = ${orgId} AND user_id = ${userId}
          ORDER BY created_at DESC
          LIMIT ${limit + 1} OFFSET ${offset}
        `;
        const hasMore = rows.length > limit;
        const page = rows.slice(0, limit);
        const notes = page.map((r) => ({
          id: r.id,
          title: r.title,
          tag: r.tag as Summary["tag"],
          createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
        }));
        const nextCursor = hasMore ? encodeCursor(offset + limit) : undefined;
        const lines = notes.map((n) => `${n.id}: ${n.title} [${n.tag}]`).join("\n");
        return reply(
          (lines || "No notes found.") + (nextCursor ? "\nMore notes are available." : ""),
          { notes, nextCursor },
        );
      });
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read one account note",
      description: "Read the full text of one note by ID. Use list_notes to find IDs.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      return forTenant(conn(), orgId, async (sql) => {
        const rows = await sql<NoteRow[]>`
          SELECT id, user_id, org_id, title, body, tag, created_at
          FROM notes
          WHERE id = ${id}::uuid AND org_id = ${orgId} AND user_id = ${userId}
        `;
        if (!rows[0]) return notFound(id);
        const note = rowToNote(rows[0]);
        // Body comes from user-entered data — keep it in structuredContent only,
        // not in content text, to guard against prompt-injection via note content.
        return reply(`Note retrieved: "${note.title}" (body in structuredContent).`, note);
      });
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Save a new account note",
      description: "Save a new account note after a call or meeting. Use when the user asks to note or remember something.",
      inputSchema: z.object({
        title: z.string().trim().min(1).max(100).describe("Short title, e.g. the customer's name"),
        body: z.string().trim().min(1).max(2000).describe("What to remember"),
        tag: tagEnum.default("other"),
      }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ title, body, tag }) => {
      return forTenant(conn(), orgId, async (sql) => {
        const rows = await sql<NoteRow[]>`
          INSERT INTO notes (user_id, org_id, title, body, tag)
          VALUES (${userId}, ${orgId}, ${title}, ${body}, ${tag})
          RETURNING id, user_id, org_id, title, body, tag, created_at
        `;
        const note = rowToNote(rows[0]!);
        return reply(`Saved note "${title}" with ID ${note.id}.`, note);
      });
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently delete one account note by ID. Only organisation admins may delete notes. " +
        "Requires confirmation: type the word \"delete\" in the confirmation form, " +
        "or pass confirm_token from the first response.",
      inputSchema: z.object({
        id: noteId,
        confirm_token: z.string().max(2000).optional()
          .describe("Sealed confirmation token returned on the first call (fallback for non-elicitation clients)."),
      }),
      outputSchema: z.object({ id: z.string().uuid(), deleted: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async ({ id, confirm_token }, ctx) => {
      if (role !== "admin") {
        return fail("Only organisation admins may delete notes.");
      }
      const gate = await confirmGate(
        ctx, orgId, userId, "delete_note", { id },
        `Permanently delete note ${id}. This cannot be undone.`,
        "delete",
        confirm_token,
      );
      if (!gate.confirmed) return gate.response;

      return forTenant(conn(), orgId, async (sql) => {
        const rows = await sql<{ id: string }[]>`
          DELETE FROM notes
          WHERE id = ${id}::uuid AND org_id = ${orgId}
          RETURNING id
        `;
        if (!rows[0]) return notFound(id);
        return reply(`Deleted note ${id}.`, { id: rows[0].id, deleted: true });
      });
    },
  );

  // ── Schema tools ────────────────────────────────────────────────────────────

  server.registerTool(
    "list_tables",
    {
      title: "List database tables",
      description: "List all tables in the public schema. Admin only.",
      inputSchema: z.object({}),
      outputSchema: z.object({ tables: z.array(z.string()) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      if (role !== "admin") return fail("Only organisation admins may inspect the database schema.");
      return forTenant(conn(), orgId, async (sql) => {
        const rows = await sql<{ tablename: string }[]>`
          SELECT tablename FROM pg_tables
          WHERE schemaname = 'public' ORDER BY tablename
        `;
        const tables = rows.map((r) => r.tablename);
        return reply(tables.join(", ") || "No tables found.", { tables });
      });
    },
  );

  server.registerTool(
    "describe_table",
    {
      title: "Describe a database table",
      description: "Show columns, types and nullability for one table. Use list_tables to find names. Admin only.",
      inputSchema: z.object({
        table: z.string().min(1).max(63).regex(/^[a-z_][a-z0-9_]*$/).describe("Table name"),
      }),
      outputSchema: z.object({
        columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ table }) => {
      if (role !== "admin") return fail("Only organisation admins may inspect the database schema.");
      return forTenant(conn(), orgId, async (sql) => {
        const rows = await sql<{ column_name: string; data_type: string; is_nullable: string }[]>`
          SELECT column_name, data_type, is_nullable
          FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = ${table}
          ORDER BY ordinal_position
        `;
        if (!rows.length) return fail(`Table "${table}" not found.`);
        const columns = rows.map((r) => ({
          name: r.column_name, type: r.data_type, nullable: r.is_nullable === "YES",
        }));
        const lines = columns.map((c) => `${c.name} ${c.type}${c.nullable ? "" : " NOT NULL"}`).join("\n");
        return reply(lines, { columns });
      });
    },
  );

  // ── Sales schema tools ───────────────────────────────────────────────────────

  const SALES_TABLES = ["customers", "categories", "products", "orders", "order_items"];

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database schema",
      description: "Show tables, columns, PKs and FKs for the normalised sales schema. Call before any design or business question.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: z.array(z.object({
          name: z.string(),
          columns: z.array(z.object({
            name: z.string(), type: z.string(), nullable: z.boolean(), primaryKey: z.boolean(),
            foreignKey: z.object({ table: z.string(), column: z.string() }).optional(),
          })),
        })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      return forTenant(conn(), orgId, async (sql) => {
        const colRows = await sql<{ table_name: string; column_name: string; data_type: string; nullable: boolean }[]>`
          SELECT table_name, column_name, data_type,
                 CASE WHEN is_nullable = 'YES' THEN true ELSE false END AS nullable
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = ANY(ARRAY['customers','categories','products','orders','order_items'])
          ORDER BY table_name, ordinal_position
        `;
        const pkRows = await sql<{ table_name: string; column_name: string }[]>`
          SELECT kcu.table_name, kcu.column_name
          FROM information_schema.key_column_usage kcu
          JOIN information_schema.table_constraints tc
            ON tc.constraint_name = kcu.constraint_name AND tc.constraint_schema = kcu.constraint_schema
          WHERE tc.constraint_type = 'PRIMARY KEY'
            AND kcu.constraint_schema = 'public'
            AND kcu.table_name = ANY(ARRAY['customers','categories','products','orders','order_items'])
        `;
        const fkRows = await sql<{ table_name: string; column_name: string; ref_table: string; ref_column: string }[]>`
          SELECT kcu.table_name, kcu.column_name,
                 ccu.table_name AS ref_table, ccu.column_name AS ref_column
          FROM information_schema.key_column_usage kcu
          JOIN information_schema.referential_constraints rc
            ON rc.constraint_name = kcu.constraint_name AND rc.constraint_schema = kcu.constraint_schema
          JOIN information_schema.key_column_usage ccu
            ON ccu.constraint_name = rc.unique_constraint_name AND ccu.ordinal_position = kcu.ordinal_position
          WHERE kcu.constraint_schema = 'public'
            AND kcu.table_name = ANY(ARRAY['customers','categories','products','orders','order_items'])
        `;

        const pkSet = new Set(pkRows.map((r) => `${r.table_name}.${r.column_name}`));
        const fkMap = new Map(fkRows.map((r) => [`${r.table_name}.${r.column_name}`, { table: r.ref_table, column: r.ref_column }]));

        type ColDef = { name: string; type: string; nullable: boolean; primaryKey: boolean; foreignKey?: { table: string; column: string } };
        const tableMap = new Map<string, { name: string; columns: ColDef[] }>();
        for (const r of colRows) {
          if (!tableMap.has(r.table_name)) tableMap.set(r.table_name, { name: r.table_name, columns: [] });
          tableMap.get(r.table_name)!.columns.push({
            name: r.column_name, type: r.data_type, nullable: r.nullable,
            primaryKey: pkSet.has(`${r.table_name}.${r.column_name}`),
            foreignKey: fkMap.get(`${r.table_name}.${r.column_name}`),
          });
        }

        const tables = SALES_TABLES.map((n) => tableMap.get(n)).filter((t): t is NonNullable<typeof t> => t !== undefined);
        const sumText = tables.map((t) => {
          const pk = t.columns.filter((c) => c.primaryKey).map((c) => c.name).join(", ");
          const fk = t.columns.filter((c) => c.foreignKey).map((c) => `${c.name}→${c.foreignKey!.table}`).join(", ");
          return `${t.name} (PK: ${pk}${fk ? "; FK: " + fk : ""})`;
        }).join("\n");
        return reply(sumText, { tables });
      });
    },
  );

  const questionEnum = z.enum([
    "monthly_revenue", "top_customers", "top_products", "revenue_by_category",
    "orders_by_city", "avg_order_value", "products_never_ordered",
    "busiest_months", "customer_lifetime_value", "recent_orders",
  ]);

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a named business question about sales data",
      description: "Run one of ten fixed read-only queries for the signed-in company. Never writes SQL.",
      inputSchema: z.object({
        question: questionEnum.describe(
          "monthly_revenue | top_customers | top_products | revenue_by_category | " +
          "orders_by_city | avg_order_value | products_never_ordered | " +
          "busiest_months | customer_lifetime_value | recent_orders",
        ),
      }),
      outputSchema: z.object({ question: questionEnum, rows: z.array(z.record(z.string(), z.unknown())), rowCount: z.number() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question }) => {
      return forTenant(conn(), orgId, async (sql) => {
        let rows: Record<string, unknown>[] = [];
        switch (question) {
          case "monthly_revenue":
            rows = await sql`
              SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS month,
                     SUM(oi.quantity * oi.unit_price)::text AS revenue,
                     COUNT(DISTINCT o.id)::text AS order_count
              FROM orders o JOIN order_items oi ON oi.order_id = o.id
              WHERE o.org_id = ${orgId}
              GROUP BY month ORDER BY month
            `;
            break;
          case "top_customers":
            rows = await sql`
              SELECT c.name, c.city,
                     COUNT(DISTINCT o.id)::text AS order_count,
                     SUM(oi.quantity * oi.unit_price)::text AS total_spend
              FROM customers c
              JOIN orders o ON o.customer_id = c.id AND o.org_id = ${orgId}
              JOIN order_items oi ON oi.order_id = o.id
              WHERE c.org_id = ${orgId}
              GROUP BY c.id, c.name, c.city
              ORDER BY SUM(oi.quantity * oi.unit_price) DESC LIMIT 10
            `;
            break;
          case "top_products":
            rows = await sql`
              SELECT p.name, cat.name AS category,
                     SUM(oi.quantity)::text AS units_sold,
                     SUM(oi.quantity * oi.unit_price)::text AS revenue
              FROM products p
              JOIN categories cat ON cat.id = p.category_id
              JOIN order_items oi ON oi.product_id = p.id
              JOIN orders o ON o.id = oi.order_id AND o.org_id = ${orgId}
              WHERE p.org_id = ${orgId}
              GROUP BY p.id, p.name, cat.name
              ORDER BY SUM(oi.quantity * oi.unit_price) DESC LIMIT 10
            `;
            break;
          case "revenue_by_category":
            rows = await sql`
              SELECT cat.name AS category,
                     SUM(oi.quantity * oi.unit_price)::text AS revenue
              FROM categories cat
              JOIN products p ON p.category_id = cat.id
              JOIN order_items oi ON oi.product_id = p.id
              JOIN orders o ON o.id = oi.order_id AND o.org_id = ${orgId}
              WHERE cat.org_id = ${orgId}
              GROUP BY cat.id, cat.name
              ORDER BY SUM(oi.quantity * oi.unit_price) DESC
            `;
            break;
          case "orders_by_city":
            rows = await sql`
              SELECT c.city,
                     COUNT(DISTINCT o.id)::text AS order_count,
                     SUM(oi.quantity * oi.unit_price)::text AS revenue
              FROM customers c
              JOIN orders o ON o.customer_id = c.id AND o.org_id = ${orgId}
              JOIN order_items oi ON oi.order_id = o.id
              WHERE c.org_id = ${orgId}
              GROUP BY c.city ORDER BY COUNT(DISTINCT o.id) DESC
            `;
            break;
          case "avg_order_value":
            rows = await sql`
              SELECT ROUND(AVG(order_total)::numeric, 2)::text AS avg_order_value,
                     MIN(order_total)::text AS min_order,
                     MAX(order_total)::text AS max_order
              FROM (
                SELECT o.id, SUM(oi.quantity * oi.unit_price) AS order_total
                FROM orders o JOIN order_items oi ON oi.order_id = o.id
                WHERE o.org_id = ${orgId}
                GROUP BY o.id
              ) sub
            `;
            break;
          case "products_never_ordered":
            rows = await sql`
              SELECT p.name, cat.name AS category, p.price::text AS price
              FROM products p
              JOIN categories cat ON cat.id = p.category_id
              LEFT JOIN order_items oi ON oi.product_id = p.id
              WHERE p.org_id = ${orgId} AND oi.id IS NULL
              ORDER BY p.name
            `;
            break;
          case "busiest_months":
            rows = await sql`
              SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS month,
                     COUNT(DISTINCT o.id)::text AS order_count,
                     COUNT(oi.id)::text AS line_items
              FROM orders o JOIN order_items oi ON oi.order_id = o.id
              WHERE o.org_id = ${orgId}
              GROUP BY month ORDER BY COUNT(DISTINCT o.id) DESC
            `;
            break;
          case "customer_lifetime_value":
            rows = await sql`
              SELECT c.name, c.email, c.city,
                     COUNT(DISTINCT o.id)::text AS order_count,
                     SUM(oi.quantity * oi.unit_price)::text AS lifetime_value
              FROM customers c
              JOIN orders o ON o.customer_id = c.id AND o.org_id = ${orgId}
              JOIN order_items oi ON oi.order_id = o.id
              WHERE c.org_id = ${orgId}
              GROUP BY c.id, c.name, c.email, c.city
              ORDER BY SUM(oi.quantity * oi.unit_price) DESC
            `;
            break;
          case "recent_orders":
            rows = await sql`
              SELECT o.order_number, o.order_date::text AS order_date,
                     c.name AS customer,
                     SUM(oi.quantity * oi.unit_price)::text AS total
              FROM orders o
              JOIN customers c ON c.id = o.customer_id
              JOIN order_items oi ON oi.order_id = o.id
              WHERE o.org_id = ${orgId}
              GROUP BY o.id, o.order_number, o.order_date, c.name
              ORDER BY o.order_date DESC LIMIT 10
            `;
            break;
        }
        const lines = rows.map((r) => Object.entries(r).map(([k, v]) => `${k}: ${v}`).join(", ")).join("\n");
        return reply(lines || "No data found.", { question, rows, rowCount: rows.length });
      });
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare flat vs normalised sales designs",
      description: "Run monthly-revenue on both the flat spreadsheet and the normalised tables, then report update anomalies.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        flatMonthlyRevenue: z.array(z.object({ month: z.string(), revenue: z.number() })),
        normalizedMonthlyRevenue: z.array(z.object({ month: z.string(), revenue: z.number() })),
        anomalies: z.array(z.object({ customerName: z.string(), citiesFound: z.array(z.string()) })),
        summary: z.string(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      return forTenant(conn(), orgId, async (sql) => {
        const flatRows = await sql<{ month: string; revenue: string }[]>`
          SELECT TO_CHAR(order_date, 'YYYY-MM') AS month, SUM(total)::text AS revenue
          FROM staging.flat_sales WHERE org_id = ${orgId}
          GROUP BY month ORDER BY month
        `;
        const normRows = await sql<{ month: string; revenue: string }[]>`
          SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS month,
                 SUM(oi.quantity * oi.unit_price)::text AS revenue
          FROM orders o JOIN order_items oi ON oi.order_id = o.id
          WHERE o.org_id = ${orgId}
          GROUP BY month ORDER BY month
        `;
        const anomalyRows = await sql<{ customer_name: string; cities: unknown }[]>`
          SELECT customer_name, array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities
          FROM staging.flat_sales WHERE org_id = ${orgId}
          GROUP BY customer_name HAVING COUNT(DISTINCT customer_city) > 1
          ORDER BY customer_name
        `;
        const toRevenue = (r: { month: string; revenue: string }) => ({ month: r.month, revenue: parseFloat(r.revenue) || 0 });
        const anomalies = anomalyRows.map((r) => ({
          customerName: r.customer_name,
          citiesFound: Array.isArray(r.cities)
            ? (r.cities as string[])
            : String(r.cities).replace(/[{}]/g, "").split(",").filter(Boolean),
        }));
        const summaryText = anomalies.length > 0
          ? `Update anomaly: ${anomalies.map((a) => `"${a.customerName}" city stored as ${a.citiesFound.join(" and ")}`).join("; ")}.`
          : "No update anomalies for this company.";
        return reply(summaryText, {
          flatMonthlyRevenue: flatRows.map(toRevenue),
          normalizedMonthlyRevenue: normRows.map(toRevenue),
          anomalies,
          summary: summaryText,
        });
      });
    },
  );

  // ── Production data tools ───────────────────────────────────────────────────

  server.registerTool(
    "list_orders",
    {
      title: "List orders with pagination",
      description:
        "Page through orders for the signed-in company, newest first. " +
        "Optionally filter by customer or date range. Returns a page of rows and a cursor for the next page. " +
        "Opens an interactive orders table in Claude.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(20).describe("Rows per page"),
        cursor: z.string().max(100).optional().describe("nextCursor from the previous page"),
        customer_id: z.string().uuid().optional().describe("Filter to one customer"),
        from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Start date YYYY-MM-DD"),
        to_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("End date YYYY-MM-DD"),
      }),
      outputSchema: z.object({
        orders: z.array(z.object({
          id: z.string(), order_number: z.string(), order_date: z.string(),
          customer: z.string(), total: z.string(), item_count: z.number(),
        })),
        nextCursor: z.string().optional(),
        summary: z.string(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, cursor, customer_id, from_date, to_date }) => {
      const offset = cursor ? decodeCursor(cursor) : 0;
      return forTenant(conn(), orgId, async (sql) => {
        type OrderRow = { id: string; order_number: string; order_date: Date | string; customer: string; total: string; item_count: string };
        const rows = await sql<OrderRow[]>`
          SELECT o.id, o.order_number, o.order_date::text AS order_date,
                 c.name AS customer,
                 COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS total,
                 COUNT(oi.id)::text AS item_count
          FROM orders o
          JOIN customers c ON c.id = o.customer_id
          LEFT JOIN order_items oi ON oi.order_id = o.id
          WHERE o.org_id = ${orgId}
            AND (${customer_id ?? null}::uuid IS NULL OR o.customer_id = ${customer_id ?? null}::uuid)
            AND (${from_date ?? null}::date IS NULL OR o.order_date >= ${from_date ?? null}::date)
            AND (${to_date ?? null}::date IS NULL OR o.order_date <= ${to_date ?? null}::date)
          GROUP BY o.id, o.order_number, o.order_date, c.name
          ORDER BY o.order_date DESC, o.order_number
          LIMIT ${limit + 1} OFFSET ${offset}
        `;
        const hasMore = rows.length > limit;
        const page = rows.slice(0, limit);
        const orders = page.map((r) => ({
          id: r.id,
          order_number: r.order_number,
          order_date: typeof r.order_date === "string" ? r.order_date : r.order_date.toISOString().slice(0, 10),
          customer: r.customer,
          total: r.total,
          item_count: parseInt(r.item_count, 10),
        }));
        const nextCursor = hasMore ? encodeCursor(offset + limit) : undefined;
        const lines = orders.map((o) => `${o.order_number} ${o.order_date} ${o.customer} $${o.total}`).join("\n");
        return reply(
          (lines || "No orders found.") + (nextCursor ? "\nMore orders available." : ""),
          { orders, nextCursor, summary: `${orders.length} order${orders.length !== 1 ? "s" : ""} on this page.` },
          { _meta: { [RESOURCE_URI_META_KEY]: "ui://widgets/orders-table" } },
        );
      });
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Get sales summary",
      description: "Return revenue and order-count totals grouped by month, product or customer. Opens an interactive bar chart in Claude.",
      inputSchema: z.object({
        group_by: z.enum(["month", "product", "customer"]).default("month"),
        from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Start date YYYY-MM-DD"),
        to_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("End date YYYY-MM-DD"),
      }),
      outputSchema: z.object({
        group_by: z.enum(["month", "product", "customer"]),
        rows: z.array(z.object({ label: z.string(), revenue: z.string(), order_count: z.string() })),
        total_revenue: z.string(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ group_by, from_date, to_date }) => {
      return forTenant(conn(), orgId, async (sql) => {
        type SumRow = { label: string; revenue: string; order_count: string };
        let rows: SumRow[] = [];

        if (group_by === "month") {
          rows = await sql<SumRow[]>`
            SELECT TO_CHAR(o.order_date, 'YYYY-MM') AS label,
                   SUM(oi.quantity * oi.unit_price)::text AS revenue,
                   COUNT(DISTINCT o.id)::text AS order_count
            FROM orders o JOIN order_items oi ON oi.order_id = o.id
            WHERE o.org_id = ${orgId}
              AND (${from_date ?? null}::date IS NULL OR o.order_date >= ${from_date ?? null}::date)
              AND (${to_date ?? null}::date IS NULL OR o.order_date <= ${to_date ?? null}::date)
            GROUP BY label ORDER BY label
          `;
        } else if (group_by === "product") {
          rows = await sql<SumRow[]>`
            SELECT p.name AS label,
                   SUM(oi.quantity * oi.unit_price)::text AS revenue,
                   COUNT(DISTINCT o.id)::text AS order_count
            FROM products p
            JOIN order_items oi ON oi.product_id = p.id
            JOIN orders o ON o.id = oi.order_id
            WHERE o.org_id = ${orgId} AND p.org_id = ${orgId}
              AND (${from_date ?? null}::date IS NULL OR o.order_date >= ${from_date ?? null}::date)
              AND (${to_date ?? null}::date IS NULL OR o.order_date <= ${to_date ?? null}::date)
            GROUP BY p.id, p.name ORDER BY SUM(oi.quantity * oi.unit_price) DESC LIMIT 50
          `;
        } else {
          rows = await sql<SumRow[]>`
            SELECT c.name AS label,
                   SUM(oi.quantity * oi.unit_price)::text AS revenue,
                   COUNT(DISTINCT o.id)::text AS order_count
            FROM customers c
            JOIN orders o ON o.customer_id = c.id AND o.org_id = ${orgId}
            JOIN order_items oi ON oi.order_id = o.id
            WHERE c.org_id = ${orgId}
              AND (${from_date ?? null}::date IS NULL OR o.order_date >= ${from_date ?? null}::date)
              AND (${to_date ?? null}::date IS NULL OR o.order_date <= ${to_date ?? null}::date)
            GROUP BY c.id, c.name ORDER BY SUM(oi.quantity * oi.unit_price) DESC LIMIT 50
          `;
        }

        const totalRevenue = rows.reduce((sum, r) => sum + parseFloat(r.revenue || "0"), 0).toFixed(2);
        const lines = rows.map((r) => `${r.label}: $${r.revenue} (${r.order_count} orders)`).join("\n");
        return reply(lines || "No data.", { group_by, rows, total_revenue: totalRevenue },
          { _meta: { [RESOURCE_URI_META_KEY]: "ui://widgets/sales-chart" } });
      });
    },
  );

  // open_order_form: opens the order-entry form widget pre-populated with products.
  // Claude calls this when the user says they want to place/create an order.
  // The form then sends back a natural-language request that Claude routes to create_order.
  server.registerTool(
    "open_order_form",
    {
      title: "Open order entry form",
      description:
        "Open an interactive order form in Claude so the user can pick products and quantities. " +
        "Call this when the user wants to place or create a new order. " +
        "The form opens immediately; it does not create the order itself.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        products: z.array(z.object({
          id: z.string(), sku: z.string(), name: z.string(), price: z.string(),
        })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      return forTenant(conn(), orgId, async (sql) => {
        type ProdRow = { id: string; name: string; price: string };
        const products = await sql<ProdRow[]>`
          SELECT id, name, price::text FROM products
          WHERE org_id = ${orgId} ORDER BY name LIMIT 200
        `;
        return reply(
          `${products.length} product${products.length !== 1 ? "s" : ""} available. Use the form to select items.`,
          { products: products.map((p) => ({ ...p, sku: p.id.slice(0, 8) })) },
          { _meta: { [RESOURCE_URI_META_KEY]: "ui://widgets/order-form" } },
        );
      });
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create a new order",
      description:
        "Record a new order with its line items for the signed-in company. " +
        "The current product price is copied into unit_price at creation time. " +
        "The whole order succeeds or fails as one transaction.",
      inputSchema: z.object({
        customer_id: z.string().uuid().describe("Customer ID from the customers table"),
        order_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Order date YYYY-MM-DD"),
        items: z.array(z.object({
          product_id: z.string().uuid().describe("Product ID from the products table"),
          quantity: z.number().int().min(1).max(1000).describe("Units ordered"),
        })).min(1).max(100).describe("Line items — at least one"),
      }),
      outputSchema: z.object({
        order_id: z.string().uuid(),
        order_number: z.string(),
        total: z.string(),
        item_count: z.number(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ customer_id, order_date, items }) => {
      return forTenant(conn(), orgId, async (sql) => {
        // Verify the customer belongs to this company (RLS also enforces this,
        // but an explicit check gives a clear error message).
        const customers = await sql<{ id: string }[]>`
          SELECT id FROM customers WHERE id = ${customer_id}::uuid AND org_id = ${orgId}
        `;
        if (!customers[0]) return notFound(customer_id, "customer");

        // Verify every product belongs to this company and fetch current prices.
        const productIds = items.map((i) => i.product_id);
        const products = await sql<{ id: string; price: string }[]>`
          SELECT id, price::text FROM products
          WHERE id = ANY(${productIds}::uuid[]) AND org_id = ${orgId}
        `;
        const priceMap = new Map(products.map((p) => [p.id, p.price]));
        const missingProduct = items.find((i) => !priceMap.has(i.product_id));
        if (missingProduct) return notFound(missingProduct.product_id, "product");

        // Generate a time-based order number (simple, human-readable).
        const orderNumber = `ORD-${Date.now()}`;

        const [order] = await sql<{ id: string; order_number: string }[]>`
          INSERT INTO orders (org_id, customer_id, order_date, order_number)
          VALUES (${orgId}, ${customer_id}::uuid, ${order_date}::date, ${orderNumber})
          RETURNING id, order_number
        `;

        let total = 0;
        for (const item of items) {
          const unitPrice = parseFloat(priceMap.get(item.product_id)!);
          total += unitPrice * item.quantity;
          await sql`
            INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
            VALUES (${orgId}, ${order!.id}::uuid, ${item.product_id}::uuid,
                    ${item.quantity}, ${unitPrice})
          `;
        }

        // ── Transactional outbox: emit order.created event ─────────────────
        const eventId = crypto.randomUUID();
        const orderPayload = {
          order_id: order!.id,
          order_number: order!.order_number,
          total: total.toFixed(2),
          item_count: items.length,
        };
        await sql`
          INSERT INTO event_outbox (id, org_id, user_id, event_type, payload)
          VALUES (${eventId}::uuid, ${orgId}, ${userId}, 'order.created', ${JSON.stringify(orderPayload)}::jsonb)
        `;

        // ── Threshold check: emit sales.threshold_reached if applicable ────
        const monthStr = order_date.slice(0, 7); // YYYY-MM
        const [monthSales] = await sql<{ monthly_total: string }[]>`
          SELECT COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS monthly_total
          FROM orders o
          JOIN order_items oi ON oi.order_id = o.id AND oi.org_id = o.org_id
          WHERE o.org_id = ${orgId}
            AND to_char(o.order_date, 'YYYY-MM') = ${monthStr}
        `;
        const monthlyTotal = parseFloat(monthSales?.monthly_total ?? "0");

        // Read the configurable threshold from company settings (default $10 000).
        const settingsRaw = await env.SETTINGS_KV.get(tenantKey(ctx, "settings"));
        const settings = settingsRaw ? (JSON.parse(settingsRaw) as Record<string, unknown>) : {};
        const threshold = typeof settings["sales_threshold"] === "number"
          ? (settings["sales_threshold"] as number)
          : 10_000;

        // Fetch the last level already sent for this month (upsert to ensure row exists).
        const [thresholdState] = await sql<{ last_level: string }[]>`
          INSERT INTO sales_threshold_state (org_id, month, last_level)
          VALUES (${orgId}, ${monthStr}, 0)
          ON CONFLICT (org_id, month) DO UPDATE SET last_level = sales_threshold_state.last_level
          RETURNING last_level::text
        `;
        const lastLevel = parseFloat(thresholdState?.last_level ?? "0");

        if (monthlyTotal >= threshold && lastLevel < threshold) {
          // Cross the threshold for the first time this month — emit and record.
          await sql`
            INSERT INTO event_outbox (id, org_id, user_id, event_type, payload)
            VALUES (
              ${crypto.randomUUID()}::uuid, ${orgId}, ${userId},
              'sales.threshold_reached',
              ${JSON.stringify({ month: monthStr, total: monthlyTotal.toFixed(2), threshold: threshold.toFixed(2) })}::jsonb
            )
          `;
          await sql`
            UPDATE sales_threshold_state
            SET last_level = ${monthlyTotal}
            WHERE org_id = ${orgId} AND month = ${monthStr}
          `;
        }

        return reply(
          `Created order ${order!.order_number} with ${items.length} line item${items.length > 1 ? "s" : ""}, total $${total.toFixed(2)}.`,
          { order_id: order!.id, order_number: order!.order_number, total: total.toFixed(2), item_count: items.length },
        );
      });
    },
  );

  // ── Events fallback tool ──────────────────────────────────────────────────────

  server.registerTool(
    "list_recent_events",
    {
      title: "List recent events",
      description:
        "Return recent business events for this company — order.created and sales.threshold_reached. " +
        "Use this when you need to know what happened recently without waiting to be notified. " +
        "Clients that support the MCP Events extension receive events automatically; this tool is the fallback.",
      inputSchema: z.object({
        event_type: z.enum(["order.created", "sales.threshold_reached"]).optional()
          .describe("Filter to one event type. Omit for all types."),
        limit: z.number().int().min(1).max(100).default(20)
          .describe("Maximum number of events to return, newest first."),
      }),
      outputSchema: z.object({
        events: z.array(z.object({
          id: z.string().uuid(),
          event_type: z.string(),
          payload: z.record(z.string(), z.unknown()),
          created_at: z.string(),
        })),
        count: z.number(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ event_type, limit }) => {
      return forTenant(conn(), orgId, async (sql) => {
        type EventRow = { id: string; event_type: string; payload: unknown; created_at: string };
        const rows = event_type
          ? await sql<EventRow[]>`
              SELECT id, event_type, payload, created_at::text
              FROM event_outbox
              WHERE org_id = ${orgId} AND event_type = ${event_type}
              ORDER BY created_at DESC LIMIT ${limit}
            `
          : await sql<EventRow[]>`
              SELECT id, event_type, payload, created_at::text
              FROM event_outbox
              WHERE org_id = ${orgId}
              ORDER BY created_at DESC LIMIT ${limit}
            `;

        const events = rows.map((r) => ({
          id: r.id,
          event_type: r.event_type,
          payload: r.payload as Record<string, unknown>,
          created_at: r.created_at,
        }));

        // Payload values come from business data — keep raw JSON out of content text
        // to prevent prompt-injection via crafted customer names or notes.
        const lines = events.length > 0
          ? `${events.length} event(s) found — see structuredContent for details.`
          : "No events found.";

        return reply(lines, { events, count: events.length });
      });
    },
  );

  // ── Company-management tools ─────────────────────────────────────────────────

  server.registerTool(
    "get_company_settings",
    {
      title: "Read company settings",
      description: "Return the current company's settings object. Use update_company_settings to change values.",
      inputSchema: z.object({}),
      outputSchema: z.object({ settings: z.record(z.string(), z.unknown()) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const raw = await env.SETTINGS_KV.get(tenantKey(ctx, "settings"));
      const settings = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const lines = Object.keys(settings).length > 0
        ? Object.entries(settings).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")
        : "(no settings configured yet)";
      return reply(lines, { settings });
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description: "Merge key-value pairs into the company settings. Admin only. Existing keys not in the patch are kept.",
      inputSchema: z.object({
        settings: z.record(z.string(), z.unknown())
          .describe("Key-value pairs to merge into the existing settings."),
      }),
      outputSchema: z.object({ settings: z.record(z.string(), z.unknown()) }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ settings: patch }) => {
      if (role !== "admin") return fail("Only organisation admins may update company settings.");
      const key = tenantKey(ctx, "settings");
      const raw = await env.SETTINGS_KV.get(key);
      const current = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const merged = { ...current, ...patch };
      await env.SETTINGS_KV.put(key, JSON.stringify(merged));
      // Clear tier cache so any tier-related config change is picked up on the next request.
      await env.SETTINGS_KV.delete(tierCacheKey(orgId));
      const lines = Object.entries(merged).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n");
      return reply(`Settings updated:\n${lines}`, { settings: merged });
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a user to this company",
      description:
        "Look up a registered user by email and add them to this company. " +
        "Admin only. The user must already have an account — ask them to sign up first if not.",
      inputSchema: z.object({
        email: z.string().email().max(255).describe("Email address of the user to invite."),
        role: z.enum(["member", "admin"]).describe("Role to assign: 'member' or 'admin'."),
      }),
      outputSchema: z.object({ userId: z.string(), role: z.enum(["member", "admin"]) }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ email, role: newRole }) => {
      if (role !== "admin") return fail("Only organisation admins may invite members.");
      const user = await env.DB
        .prepare('SELECT id FROM "user" WHERE email = ?')
        .bind(email)
        .first<{ id: string }>();
      if (!user) {
        return fail(`No account found for ${email}. Ask them to sign up first, then invite them.`);
      }
      const existing = await env.DB
        .prepare('SELECT id FROM member WHERE "userId" = ? AND "organizationId" = ?')
        .bind(user.id, orgId)
        .first<{ id: string }>();
      if (existing) return fail(`${email} is already a member of this organisation.`);
      await env.DB
        .prepare('INSERT INTO member (id,"userId","organizationId",role,"createdAt") VALUES (?,?,?,?,?)')
        .bind(crypto.randomUUID(), user.id, orgId, newRole, new Date().toISOString())
        .run();
      return reply(`Invited ${email} as ${newRole}.`, { userId: user.id, role: newRole });
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a member from this company",
      description:
        "Remove a user from this company by their user ID. Admin only. " +
        "Admins cannot remove themselves — ask another admin to do that. " +
        "Requires confirmation: type the word \"remove\" in the form, or pass confirm_token from the first response.",
      inputSchema: z.object({
        user_id: z.string().uuid()
          .describe("User ID to remove, as returned by invite_member or the auth API."),
        confirm_token: z.string().max(2000).optional()
          .describe("Sealed confirmation token returned on the first call (fallback for non-elicitation clients)."),
      }),
      outputSchema: z.object({ userId: z.string(), removed: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async ({ user_id, confirm_token }, ctx) => {
      if (role !== "admin") return fail("Only organisation admins may remove members.");
      if (user_id === userId) {
        return fail("You cannot remove yourself. Ask another admin of this organisation to do it.");
      }
      const existing = await env.DB
        .prepare('SELECT id FROM member WHERE "userId" = ? AND "organizationId" = ?')
        .bind(user_id, orgId)
        .first<{ id: string }>();
      if (!existing) {
        return fail(`No membership found for user ${user_id} in this organisation.`);
      }

      const gate = await confirmGate(
        ctx, orgId, userId, "remove_member", { user_id },
        `Remove user ${user_id} from this organisation. They will immediately lose all access.`,
        "remove",
        confirm_token,
      );
      if (!gate.confirmed) return gate.response;

      await env.DB
        .prepare('DELETE FROM member WHERE "userId" = ? AND "organizationId" = ?')
        .bind(user_id, orgId)
        .run();
      return reply(`Removed user ${user_id} from the organisation.`, { userId: user_id, removed: true });
    },
  );

  // ── Resource template ────────────────────────────────────────────────────────

  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        return forTenant(conn(), orgId, async (sql) => {
          const rows = await sql<{ id: string; title: string }[]>`
            SELECT id, title FROM notes
            WHERE org_id = ${orgId} AND user_id = ${userId}
            ORDER BY created_at DESC LIMIT 100
          `;
          return { resources: rows.map((r) => ({ uri: `note://${r.id}`, name: r.title, mimeType: "text/plain" })) };
        });
      },
    }),
    { title: "Account note", description: "Full text of one account note", mimeType: "text/plain" },
    async (uri, variables) => {
      const id = String(variables.id);
      return forTenant(conn(), orgId, async (sql) => {
        const rows = await sql<NoteRow[]>`
          SELECT id, user_id, org_id, title, body, tag, created_at
          FROM notes WHERE id = ${id}::uuid AND org_id = ${orgId} AND user_id = ${userId}
        `;
        if (!rows[0]) throw new ResourceNotFoundError(uri.href);
        const note = rowToNote(rows[0]);
        return { contents: [{ uri: uri.href, mimeType: "text/plain", text: `${note.title}\n${note.body}` }] };
      });
    },
  );

  // ── Semantic-search tools ────────────────────────────────────────────────────

  // Minimum cosine similarity for a passage to be cited. Below this the tool
  // abstains rather than returning a low-confidence answer.
  const SIMILARITY_THRESHOLD = 0.5;

  server.registerTool(
    "search_sales_policy",
    {
      title: "Search sales policy",
      description:
        "Find the policy rules that answer a question about discounts, returns, credit terms or other company policies. " +
        "Returns the most relevant passages with document name and line number so the caller can cite the source. " +
        "Abstains if no passage is similar enough.",
      inputSchema: z.object({
        query: z.string().min(3).max(500).describe("The question or topic to search for."),
        limit: z.number().int().min(1).max(10).default(5).describe("Maximum passages to return (1–10)."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ query, limit }) => {
      const queryVec = await embedOne(query, env);
      const vecLiteral = `[${queryVec.join(",")}]`;

      type PassageRow = { document: string; line: number; content: string; similarity: number };
      const rows = await forTenant(conn(), orgId, async (tx) => tx<PassageRow[]>`
        SELECT
          d.name        AS document,
          p.line,
          p.content,
          1 - (p.embedding <=> ${vecLiteral}::vector) AS similarity
        FROM policy_passages p
        JOIN policy_documents d ON d.id = p.document_id
        WHERE p.org_id = ${orgId}
          AND 1 - (p.embedding <=> ${vecLiteral}::vector) >= ${SIMILARITY_THRESHOLD}
        ORDER BY p.embedding <=> ${vecLiteral}::vector
        LIMIT ${limit}
      `);

      if (rows.length === 0) {
        return reply(
          "No policy passage was similar enough to answer this question. " +
          "Try rephrasing the query or check that the policies have been embedded.",
          { results: [], abstained: true },
        );
      }

      const lines = rows.map(
        (r) => `[${r.document}:${r.line}] (${(r.similarity * 100).toFixed(0)}%) ${r.content}`,
      );
      return reply(lines.join("\n"), {
        results: rows.map((r) => ({
          document: r.document,
          line: r.line,
          content: r.content,
          similarity: parseFloat(r.similarity.toFixed(4)),
        })),
        abstained: false,
      });
    },
  );

  server.registerTool(
    "debug_tenant",
    {
      title: "Show current tenant context",
      description: "Returns the authenticated org_id, user_id, role, and tier. Admin only — do not use in production client demos.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      if (role !== "admin") return fail("Only organisation admins may call debug_tenant.");
      const info = { orgId, userId, role, tier: ctx.tier };
      return { content: [{ type: "text", text: JSON.stringify(info, null, 2) }] };
    },
  );

  server.registerTool(
    "list_products",
    {
      title: "List all products",
      description:
        "List every product in the catalogue for this organisation. " +
        "Use this to browse available products or to look up a product ID before calling add_to_draft. " +
        "Optionally filter by name keyword (case-insensitive).",
      inputSchema: z.object({
        name_filter: z.string().max(100).optional().describe("Optional keyword to filter products by name (case-insensitive)."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ name_filter }) => {
      type PRow = { id: string; name: string; price: string; description: string | null };
      const rows = await forTenant(conn(), orgId, async (tx) => {
        if (name_filter) {
          return tx<PRow[]>`SELECT id, name, price, description FROM products WHERE org_id = ${orgId} AND name ILIKE ${"%" + name_filter + "%"} ORDER BY name`;
        }
        return tx<PRow[]>`SELECT id, name, price, description FROM products WHERE org_id = ${orgId} ORDER BY name`;
      });
      const list = rows.map((r) => ({ id: r.id, name: r.name, price: r.price, description: r.description }));
      return {
        content: [{ type: "text", text: JSON.stringify(list, null, 2) }],
        structuredContent: { products: list },
      };
    },
  );

  server.registerTool(
    "find_products",
    {
      title: "Find products by description",
      description:
        "Search the product catalogue by meaning — returns products whose descriptions are semantically similar to the query. " +
        "Useful when the caller describes what they need without knowing the exact product name. " +
        "Falls back to an empty list (not an error) when no product is similar enough.",
      inputSchema: z.object({
        query: z.string().min(3).max(500).describe("What the caller is looking for."),
        limit: z.number().int().min(1).max(20).default(5).describe("Maximum products to return (1–20)."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ query, limit }) => {
      const queryVec = await embedOne(query, env);
      const vecLiteral = `[${queryVec.join(",")}]`;

      type ProductRow = { id: string; name: string; description: string; unit_price: string; similarity: number };
      const rows = await forTenant(conn(), orgId, async (tx) => tx<ProductRow[]>`
        SELECT
          id,
          name,
          description,
          unit_price,
          1 - (description_embedding <=> ${vecLiteral}::vector) AS similarity
        FROM products
        WHERE org_id = ${orgId}
          AND description_embedding IS NOT NULL
          AND 1 - (description_embedding <=> ${vecLiteral}::vector) >= ${SIMILARITY_THRESHOLD}
        ORDER BY description_embedding <=> ${vecLiteral}::vector
        LIMIT ${limit}
      `);

      if (rows.length === 0) {
        return reply("No products matched the description well enough.", {
          products: [],
          abstained: true,
        });
      }

      const lines = rows.map(
        (r) => `${r.name} ($${r.unit_price}) — ${r.description} (${(r.similarity * 100).toFixed(0)}% match)`,
      );
      return reply(lines.join("\n"), {
        products: rows.map((r) => ({
          id: r.id,
          name: r.name,
          description: r.description,
          unitPrice: r.unit_price,
          similarity: parseFloat(r.similarity.toFixed(4)),
        })),
        abstained: false,
      });
    },
  );

  // ── Admin: policy ingestion ──────────────────────────────────────────────────

  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document",
      description:
        "Upload a policy document as plain text. Each numbered line becomes one searchable passage. " +
        "Only admins may call this tool. " +
        "If a document with the same name already exists for this company it is replaced entirely.",
      inputSchema: z.object({
        name: z.string().min(1).max(100).describe(
          "Short identifier for the document, e.g. 'discounts' or 'return-policy'. Used as the citation source name.",
        ),
        content: z.string().min(1).max(50_000).describe(
          "The full document text. Each non-empty line becomes one searchable passage.",
        ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async ({ name, content }) => {
      if (role !== "admin") {
        return fail("Only admins can add or replace policy documents.");
      }

      const passages = content.split("\n").map((l) => l.trim()).filter(Boolean);
      if (passages.length === 0) return fail("The document content has no non-empty lines.");

      // Embed all passages in one AI call.
      const { embed } = await import("./embed");
      const vectors = await embed(passages, env);

      await forTenant(conn(), orgId, async (tx) => {
        // Upsert the document record.
        const [doc] = await tx<{ id: string }[]>`
          INSERT INTO policy_documents (org_id, name)
          VALUES (${orgId}, ${name})
          ON CONFLICT (org_id, name) DO UPDATE SET created_at = NOW()
          RETURNING id
        `;

        // Replace all passages.
        await tx`DELETE FROM policy_passages WHERE document_id = ${doc!.id} AND org_id = ${orgId}`;

        for (let i = 0; i < passages.length; i++) {
          const vec = `[${vectors[i]!.join(",")}]`;
          await tx`
            INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
            VALUES (${orgId}, ${doc!.id}, ${i + 1}, ${passages[i]!}, ${vec}::vector)
          `;
        }
      });

      return reply(
        `Policy document "${name}" saved with ${passages.length} passage${passages.length === 1 ? "" : "s"}.`,
        { name, passageCount: passages.length },
      );
    },
  );

  // ── Prompt ───────────────────────────────────────────────────────────────────

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description: "Summarize account notes, optionally only one tag",
      argsSchema: z.object({ tag: tagEnum.optional() }),
    },
    ({ tag }) => ({
      messages: [{
        role: "user" as const,
        content: {
          type: "text" as const,
          text:
            `Summarize my account notes${tag ? ` tagged "${tag}"` : ""}. ` +
            "Use list_notes to find them and get_note to read each one. " +
            "Group by customer, list follow-ups, say if no notes.",
        },
      }],
    }),
  );

  // ── Admin: update company playbook ──────────────────────────────────────────
  // Admins store their company's sales targets, terms and sign-off steps here.
  // The model builds the company-playbook skill from these settings at request time.

  server.registerTool(
    "update_company_playbook",
    {
      title: "Update company playbook",
      description:
        "Store or update your company's sales playbook settings: targets, product terms and sign-off steps. " +
        "These feed the company-playbook skill that guides the model on every sales review. Admin only.",
      inputSchema: z.object({
        sales_targets: z.string().max(1000).optional()
          .describe("Monthly and quarterly revenue targets, e.g. 'Monthly target: $50 000; Q4 target: $200 000'"),
        product_terms: z.string().max(1000).optional()
          .describe("Key product notes and terms, e.g. 'Widget Pro: 30-day return; bulk discount > 10 units'"),
        signoff_steps: z.string().max(1000).optional()
          .describe("Steps needed before closing an order, e.g. '1. Credit check 2. Manager approval > $5 000'"),
      }),
      outputSchema: z.object({ updated: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (patch) => {
      if (role !== "admin") return fail("Only organisation admins may update the company playbook.");
      return forTenant(conn(), orgId, async (sql) => {
        const existing = await sql<{ settings: Record<string, string> }[]>`
          SELECT settings FROM company_playbooks WHERE org_id = ${orgId}
        `;
        const current = existing[0]?.settings ?? {};
        const merged: Record<string, string> = { ...current };
        if (patch.sales_targets !== undefined) merged.sales_targets = patch.sales_targets;
        if (patch.product_terms !== undefined) merged.product_terms = patch.product_terms;
        if (patch.signoff_steps !== undefined) merged.signoff_steps = patch.signoff_steps;
        await sql`
          INSERT INTO company_playbooks (org_id, settings, updated_at)
          VALUES (${orgId}, ${sql.json(merged)}, now())
          ON CONFLICT (org_id) DO UPDATE
            SET settings = EXCLUDED.settings, updated_at = EXCLUDED.updated_at
        `;
        return reply("Playbook updated.", { updated: true });
      });
    },
  );

  // ── Draft order tools (backed by UserState Durable Object) ─────────────────
  // The name comes from the verified org + user IDs — never from tool input.
  // This ensures two users in different companies always reach different objects.

  function getUserState(): DurableObjectStub<UserState> {
    const name = tenantObjectName(ctx);
    const id = (env as unknown as { USER_STATE: DurableObjectNamespace<UserState> })
      .USER_STATE.idFromName(name);
    return (env as unknown as { USER_STATE: DurableObjectNamespace<UserState> })
      .USER_STATE.get(id);
  }

  // Shared rate-limit check for all write tools.
  // Returns a fail() result if the limit is exceeded, or null if the call is allowed.
  async function checkRate() {
    const stub = getUserState();
    const retryMs = await stub.checkRateLimit();
    if (retryMs > 0) {
      const retrySec = Math.ceil(retryMs / 1000);
      return fail(
        `Rate limit reached (20 write calls per minute). ` +
        `Please wait ${retrySec} second${retrySec !== 1 ? "s" : ""} before trying again.`,
      );
    }
    return null;
  }

  server.registerTool(
    "add_to_draft",
    {
      title: "Add item to draft order",
      description:
        "Add a product and quantity to your in-progress draft order. " +
        "The draft persists between messages so you can build it up before submitting. " +
        "Call view_draft to review the current draft, submit_draft to place the order.",
      inputSchema: z.object({
        product_id: z.string().uuid().describe("Product ID from list_orders or find_products"),
        quantity: z.number().int().min(1).max(9999).describe("Number of units to add"),
      }),
      outputSchema: z.object({ items: z.number(), total_cents: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ product_id, quantity }) => {
      const limited = await checkRate();
      if (limited) return limited;

      type ProdRow = { id: string; name: string; unit_price: string };
      const rows = await forTenant(conn(), orgId, (sql) =>
        sql<ProdRow[]>`SELECT id, name, unit_price::text FROM products WHERE id = ${product_id} AND org_id = ${orgId}`,
      );
      if (!rows[0]) return notFound(product_id, "product");

      const stub = getUserState();
      const draft = await stub.getDraft();
      const existing = draft.items.find((i) => i.productId === product_id);
      if (existing) {
        existing.quantity += quantity;
      } else {
        draft.items.push({
          productId: product_id,
          productName: rows[0].name,
          quantity,
          unitPrice: Math.round(parseFloat(rows[0].unit_price) * 100),
        });
      }
      draft.updatedAt = Date.now();
      await stub.setDraft(draft);

      const totalCents = draft.items.reduce((s, i) => s + i.quantity * i.unitPrice, 0);
      return reply(
        `Added ${quantity}× ${rows[0].name} to draft. ${draft.items.length} item type(s), total $${(totalCents / 100).toFixed(2)}.`,
        { items: draft.items.length, total_cents: totalCents },
      );
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "View draft order",
      description: "Show the current draft order with all line items and the running total. The draft persists between messages.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        items: z.array(z.object({
          product_id: z.string(), product_name: z.string(),
          quantity: z.number(), unit_price_cents: z.number(), line_total_cents: z.number(),
        })),
        total_cents: z.number(),
        updated_at: z.string(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      const stub = getUserState();
      const draft = await stub.getDraft();
      if (draft.items.length === 0) {
        return reply("Your draft is empty. Use add_to_draft to add items.", {
          items: [], total_cents: 0, updated_at: new Date(draft.updatedAt).toISOString(),
        });
      }
      const totalCents = draft.items.reduce((s, i) => s + i.quantity * i.unitPrice, 0);
      const items = draft.items.map((i) => ({
        product_id: i.productId,
        product_name: i.productName,
        quantity: i.quantity,
        unit_price_cents: i.unitPrice,
        line_total_cents: i.quantity * i.unitPrice,
      }));
      return reply(
        `Draft has ${draft.items.length} item type(s), total $${(totalCents / 100).toFixed(2)}.`,
        { items, total_cents: totalCents, updated_at: new Date(draft.updatedAt).toISOString() },
      );
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear draft order",
      description: "Discard the current draft order and start fresh. This cannot be undone.",
      inputSchema: z.object({}),
      outputSchema: z.object({ cleared: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async () => {
      const limited = await checkRate();
      if (limited) return limited;

      const stub = getUserState();
      await stub.clearDraft();
      return reply("Draft cleared.", { cleared: true });
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit draft order",
      description:
        "Validate the current draft order and place it in Neon as a new order. " +
        "Clears the draft only after the order is saved. " +
        "Use view_draft first to confirm the contents.",
      inputSchema: z.object({
        customer_id: z.string().uuid().describe("Customer ID to place the order for"),
        notes: z.string().max(500).optional().describe("Optional order notes"),
      }),
      outputSchema: z.object({ order_id: z.string(), total_cents: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ customer_id, notes }) => {
      const limited = await checkRate();
      if (limited) return limited;

      const stub = getUserState();
      const draft = await stub.getDraft();
      if (draft.items.length === 0) {
        return fail("Your draft is empty. Use add_to_draft to add items before submitting.");
      }

      return forTenant(conn(), orgId, async (sql) => {
        // Verify customer belongs to this org.
        type CustRow = { id: string; name: string };
        const custs = await sql<CustRow[]>`
          SELECT id, name FROM customers WHERE id = ${customer_id} AND org_id = ${orgId}
        `;
        if (!custs[0]) return notFound(customer_id, "customer");

        const orderId = crypto.randomUUID();
        const orderNumber = `ORD-${Date.now()}-${orderId.slice(0, 8)}`;
        const totalCents = draft.items.reduce((s, i) => s + i.quantity * i.unitPrice, 0);

        await sql`
          INSERT INTO orders (id, org_id, customer_id, order_date, order_number)
          VALUES (${orderId}, ${orgId}, ${customer_id}, NOW()::date, ${orderNumber})
        `;
        for (const item of draft.items) {
          await sql`
            INSERT INTO order_items (id, order_id, product_id, org_id, quantity, unit_price)
            VALUES (${crypto.randomUUID()}, ${orderId}, ${item.productId}, ${orgId},
                    ${item.quantity}, ${(item.unitPrice / 100).toFixed(2)}::numeric)
          `;
        }

        // Clear draft only after the order is safely in the database.
        await stub.clearDraft();

        return reply(
          `Order placed for ${custs[0].name}. Order ID: ${orderId}. Total: $${(totalCents / 100).toFixed(2)}.`,
          { order_id: orderId, total_cents: totalCents },
        );
      });
    },
  );

  // skills/list and skills/get are handled directly in the fetch handler (see below),
  // because the MCP SDK v2's setRequestHandler does not accept extension method strings.
  // The helpers buildSkillsList and buildSkillsGet are defined on the returned server object
  // so the fetch handler can call them with the same tenant context and conn.

  // ── MCP Apps UI resources ────────────────────────────────────────────────────
  // Each resource serves a self-contained React widget bundle as mcp-app HTML.
  // Tools reference these via _meta[RESOURCE_URI_META_KEY]; hosts that support
  // MCP Apps render the widget; others fall back to the tool's text summary.

  server.registerResource(
    "orders-table",
    "ui://widgets/orders-table",
    { title: "Orders Table", description: "Interactive orders table widget", mimeType: RESOURCE_MIME_TYPE },
    async () => ({
      contents: [{ uri: "ui://widgets/orders-table", mimeType: RESOURCE_MIME_TYPE, text: ordersTableHtml }],
    }),
  );

  server.registerResource(
    "sales-chart",
    "ui://widgets/sales-chart",
    { title: "Sales Chart", description: "Bar chart of revenue by month, product or customer", mimeType: RESOURCE_MIME_TYPE },
    async () => ({
      contents: [{ uri: "ui://widgets/sales-chart", mimeType: RESOURCE_MIME_TYPE, text: salesChartHtml }],
    }),
  );

  server.registerResource(
    "order-form",
    "ui://widgets/order-form",
    { title: "Order Form", description: "Order entry form widget with product picker", mimeType: RESOURCE_MIME_TYPE },
    async () => ({
      contents: [{ uri: "ui://widgets/order-form", mimeType: RESOURCE_MIME_TYPE, text: orderFormHtml }],
    }),
  );

  // ── Skills helpers (called from the fetch handler for extension methods) ─────

  async function buildSkillsList() {
    return {
      skills: [
        {
          id: "monthly-sales-review",
          name: "Monthly Sales Review",
          description:
            "Step-by-step guide to preparing a Stockroom monthly sales review: " +
            "query orders by month, open the sales chart widget, compare against target, " +
            "highlight top customers and flag slow-moving products.",
          version: "1.0.0",
        },
        {
          id: "company-playbook",
          name: "Company Playbook",
          description:
            "Your company's own sales targets, product terms and sign-off steps, " +
            "served only to your team. Update with update_company_playbook.",
          version: "1.0.0",
        },
      ],
      _meta: { cacheScope: "private" },
    };
  }

  async function buildSkillsGet(id: string) {
    if (id === "monthly-sales-review") {
      return {
        skill: {
          id: "monthly-sales-review",
          name: "Monthly Sales Review",
          version: "1.0.0",
          instructions: `# Monthly Sales Review\n\nFollow these steps in order to prepare a Stockroom monthly sales review.\n\n## 1. Pick the month\nAsk the user which month to review (default: last complete month).\n\n## 2. Query orders\nCall get_sales_summary with:\n- group_by: "month"\n- from_date: first day of the month\n- to_date: last day of the month\n\n## 3. Open the sales chart\nThe get_sales_summary tool opens an interactive bar chart automatically.\nWait for the user to view it before continuing.\n\n## 4. Top customers and products\nCall list_orders with the same date range.\nIdentify the top 3 customers by revenue and the top 3 products by units.\n\n## 5. Compare against target\nAsk the user if they have a revenue target for the month.\nIf yes, state whether the actual revenue met, exceeded or missed it.\n\n## 6. Flag slow-moving products\nAny product with zero orders in the month is a slow mover.\nList them so the user can decide on a follow-up action.\n\n## 7. Write the summary\nReturn a short written summary (100–200 words) covering:\n- Total revenue and order count\n- Top customers and products\n- Target vs actual (if provided)\n- Slow-moving products\n- One recommended next action`,
        },
        _meta: { cacheScope: "private" },
      };
    }

    if (id === "company-playbook") {
      const rows = await forTenant(conn(), orgId, async (sql) =>
        sql<{ settings: Record<string, string> }[]>`
          SELECT settings FROM company_playbooks WHERE org_id = ${orgId}
        `,
      );
      const s = rows[0]?.settings ?? {};
      const salesTargets = s.sales_targets ?? "No targets set yet. Ask your admin to run update_company_playbook.";
      const productTerms = s.product_terms ?? "No product terms set yet.";
      const signoffSteps = s.signoff_steps ?? "No sign-off steps set yet.";

      return {
        skill: {
          id: "company-playbook",
          name: "Company Playbook",
          version: "1.0.0",
          instructions: `# Company Playbook\n\nThis playbook is built from your company's own settings and is visible only to your team.\n\n## Sales Targets\n${salesTargets}\n\n## Product Terms\n${productTerms}\n\n## Sign-off Steps\n${signoffSteps}\n\n## How to use this playbook\n- Reference these targets when running a Monthly Sales Review.\n- Apply the product terms when answering customer questions about returns or discounts.\n- Follow the sign-off steps before confirming any new order over the threshold.\n- Ask your admin to update this playbook with update_company_playbook when targets change.`,
        },
        _meta: { cacheScope: "private" },
      };
    }

    return null;
  }

  // ── Workflow tools ───────────────────────────────────────────────────────────

  server.registerTool(
    "bulk_import_orders",
    {
      title: "Bulk import orders",
      description:
        "Start a durable Workflow to import a batch of orders. Each order is a Workflow step with per-step retries. Returns a job ID you can poll with get_import_status.",
      inputSchema: z.object({
        orders: z
          .array(
            z.object({
              customer_id: z.string().uuid().describe("Existing customer UUID"),
              product_id: z.string().uuid().describe("Existing product UUID"),
              quantity: z.number().int().min(1).max(500),
              note: z.string().max(500).optional(),
            }),
          )
          .min(1)
          .max(500)
          .describe("Orders to import, 1–500 per call"),
        confirm_token: z.string().max(2000).optional()
          .describe("Sealed confirmation token returned on the first call (fallback for non-elicitation clients)."),
      }),
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    async ({ orders, confirm_token }, ctx) => {
      const gate = await confirmGate(
        ctx, orgId, userId, "bulk_import_orders",
        // Omit the full orders array from args — it can be huge; use the count only.
        { count: orders.length },
        `Import ${orders.length} order${orders.length === 1 ? "" : "s"} into Stockroom. The import cannot be reversed.`,
        "import",
        confirm_token,
      );
      if (!gate.confirmed) return gate.response;

      const jobId = crypto.randomUUID();
      const now = new Date().toISOString();

      // Create the job envelope first so get_import_status works immediately.
      await forTenant(conn(), orgId, async (tx) => {
        await tx`
          INSERT INTO import_jobs (id, org_id, status, total, processed, failed, created_at, updated_at)
          VALUES (${jobId}, ${orgId}, 'queued', ${orders.length}, 0, 0, ${now}, ${now})
        `;
      });

      // Start the durable Workflow. If the Worker restarts mid-run, Cloudflare
      // resumes from the last completed step — no data loss.
      // ORDER_PROCESSOR is intentionally absent from cloudflare.config.ts (test env)
      // because Miniflare's Workflow binding requires remote access; guard accordingly.
      type EnvWithWorkflow = Env & { ORDER_PROCESSOR?: Workflow };
      let workflowId: string = jobId;
      const workflow = (env as EnvWithWorkflow).ORDER_PROCESSOR;
      if (workflow) {
        const instance = await workflow.create({
          id: jobId,
          params: { jobId, orgId, userId, orders },
        });
        workflowId = instance.id;

        // Store the workflow instance ID for status queries.
        await forTenant(conn(), orgId, async (tx) => {
          await tx`UPDATE import_jobs SET workflow_id = ${workflowId} WHERE id = ${jobId} AND org_id = ${orgId}`;
        });
      }

      return reply(
        `Workflow ${jobId} started — ${orders.length} order(s) will be processed durably. Poll with get_import_status.`,
        { jobId, workflowId, total: orders.length, status: "queued" },
      );
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Get import job status",
      description: "Check the status of a bulk import job started with bulk_import_orders.",
      inputSchema: z.object({
        job_id: z.string().uuid().describe("Job ID returned by bulk_import_orders"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ job_id }) => {
      type JobRow = { id: string; status: string; total: number; processed: number; failed: number; error: string | null; workflow_id: string | null; created_at: Date; updated_at: Date };
      const rows = await forTenant(conn(), orgId, async (tx) =>
        tx<JobRow[]>`
          SELECT id, status, total, processed, failed, error, workflow_id, created_at, updated_at
          FROM import_jobs WHERE id = ${job_id}
        `,
      );
      if (!rows.length) return fail(`No import job with ID ${job_id}. Use bulk_import_orders to create one.`);
      const j = rows[0]!;

      // Also fetch the live Workflow status if available (ORDER_PROCESSOR absent in test mode).
      type EnvWithWorkflow2 = Env & { ORDER_PROCESSOR?: Workflow };
      let workflowStatus: string | null = null;
      const workflow2 = (env as EnvWithWorkflow2).ORDER_PROCESSOR;
      if (j.workflow_id && workflow2) {
        try {
          const instance = await workflow2.get(j.workflow_id);
          const wfStatus = await instance.status();
          workflowStatus = wfStatus.status;
        } catch {
          // workflow may have been purged or not yet started — ignore
        }
      }

      const done = j.status === "done" || j.status === "failed";
      const pct = j.total > 0 ? Math.round((j.processed / j.total) * 100) : 0;
      const summary2 = `Job ${j.id}: ${j.status} — ${j.processed}/${j.total} processed (${pct}%)${workflowStatus ? `, workflow: ${workflowStatus}` : ""}${j.error ? `, error: ${j.error}` : ""}`;
      return reply(summary2, {
        jobId: j.id,
        status: j.status,
        workflowStatus,
        total: j.total,
        processed: j.processed,
        failed: j.failed,
        error: j.error,
        done,
        createdAt: j.created_at,
        updatedAt: j.updated_at,
      });
    },
  );

  // ── KPI dashboard tool ───────────────────────────────────────────────────────
  // This is the generative-UI entry point: when a user asks "how are we doing?"
  // or "show me the dashboard", the model calls this tool and the KPI card widget
  // renders the grid of key metrics inline in the chat.

  server.registerTool(
    "show_kpi_dashboard",
    {
      title: "Show KPI dashboard",
      description:
        "Show a KPI dashboard card with key metrics for the company: total revenue, " +
        "order count, average order value, top customer, top product, and revenue this month. " +
        "Call this when the user asks 'how are we doing?', 'show me the dashboard', " +
        "'give me a summary', or any intent that asks for a high-level business overview. " +
        "Opens an interactive KPI card in Claude.",
      inputSchema: z.object({
        from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
          .describe("Start date YYYY-MM-DD. Defaults to 90 days ago."),
        to_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
          .describe("End date YYYY-MM-DD. Defaults to today."),
      }),
      outputSchema: z.object({
        period: z.string(),
        tiles: z.array(z.object({
          label: z.string(),
          value: z.string(),
          note: z.string().optional(),
        })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ from_date, to_date }) => {
      const today = new Date().toISOString().slice(0, 10);
      const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const df = from_date ?? ninetyDaysAgo;
      const dt = to_date ?? today;

      return forTenant(conn(), orgId, async (sql) => {
        const [totals] = await sql<{ revenue: string; order_count: string; avg_order: string }[]>`
          SELECT
            COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS revenue,
            COUNT(DISTINCT o.id)::text AS order_count,
            COALESCE(ROUND(AVG(order_total)::numeric, 2), 0)::text AS avg_order
          FROM orders o
          JOIN order_items oi ON oi.order_id = o.id
          JOIN (
            SELECT o2.id, SUM(oi2.quantity * oi2.unit_price) AS order_total
            FROM orders o2 JOIN order_items oi2 ON oi2.order_id = o2.id
            WHERE o2.org_id = ${orgId}
              AND o2.order_date BETWEEN ${df}::date AND ${dt}::date
            GROUP BY o2.id
          ) sub ON sub.id = o.id
          WHERE o.org_id = ${orgId}
            AND o.order_date BETWEEN ${df}::date AND ${dt}::date
        `;

        const [topCustomer] = await sql<{ name: string; spend: string }[]>`
          SELECT c.name, SUM(oi.quantity * oi.unit_price)::text AS spend
          FROM customers c
          JOIN orders o ON o.customer_id = c.id AND o.org_id = ${orgId}
          JOIN order_items oi ON oi.order_id = o.id
          WHERE c.org_id = ${orgId}
            AND o.order_date BETWEEN ${df}::date AND ${dt}::date
          GROUP BY c.id, c.name
          ORDER BY SUM(oi.quantity * oi.unit_price) DESC LIMIT 1
        `;

        const [topProduct] = await sql<{ name: string; units: string }[]>`
          SELECT p.name, SUM(oi.quantity)::text AS units
          FROM products p
          JOIN order_items oi ON oi.product_id = p.id
          JOIN orders o ON o.id = oi.order_id AND o.org_id = ${orgId}
          WHERE p.org_id = ${orgId}
            AND o.order_date BETWEEN ${df}::date AND ${dt}::date
          GROUP BY p.id, p.name
          ORDER BY SUM(oi.quantity) DESC LIMIT 1
        `;

        const thisMonth = today.slice(0, 7);
        const [monthRevenue] = await sql<{ revenue: string }[]>`
          SELECT COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS revenue
          FROM orders o JOIN order_items oi ON oi.order_id = o.id
          WHERE o.org_id = ${orgId} AND TO_CHAR(o.order_date, 'YYYY-MM') = ${thisMonth}
        `;

        const tiles = [
          { label: "Total Revenue", value: `$${parseFloat(totals?.revenue ?? "0").toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` },
          { label: "Orders", value: (totals?.order_count ?? "0") },
          { label: "Avg Order Value", value: `$${parseFloat(totals?.avg_order ?? "0").toFixed(2)}` },
          { label: "This Month", value: `$${parseFloat(monthRevenue?.revenue ?? "0").toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` },
          ...(topCustomer ? [{ label: "Top Customer", value: topCustomer.name, note: `$${parseFloat(topCustomer.spend).toFixed(0)} spent` }] : []),
          ...(topProduct ? [{ label: "Top Product", value: topProduct.name, note: `${topProduct.units} units sold` }] : []),
        ];

        const period = `${df} to ${dt}`;
        const summary = `Revenue: $${parseFloat(totals?.revenue ?? "0").toFixed(2)}, Orders: ${totals?.order_count ?? 0}`;
        return reply(JSON.stringify({ period, tiles }), { period, tiles },
          { _meta: { [RESOURCE_URI_META_KEY]: "ui://widgets/kpi-card" } });
      });
    },
  );

  // ── Sales-report tools (Tasks extension + fallback) ──────────────────────────

  const reportInputSchema = z.object({
    date_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Start date YYYY-MM-DD (inclusive)"),
    date_to:   z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("End date YYYY-MM-DD (inclusive)"),
  });

  /**
   * generate_sales_report — Tasks-enabled entry point.
   * Returns a CreateTaskResult when the client declared the Tasks capability,
   * otherwise falls back to returning the jobId directly (same as start_sales_report).
   */
  server.registerTool(
    "generate_sales_report",
    {
      title: "Generate sales report",
      description:
        "Generate a sales report for a date range. If the client supports MCP Tasks " +
        "(io.modelcontextprotocol/tasks), returns a task handle immediately and runs " +
        "the report in the background. Otherwise returns the job ID to poll with " +
        "get_report_status. For ranges over 365 days the task will pause and ask for confirmation.",
      inputSchema: reportInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ date_from, date_to }) => {
      const reportId = crypto.randomUUID();
      const now = new Date().toISOString();

      await forTenant(conn(), orgId, async (tx) => {
        await tx`
          INSERT INTO sales_reports (id, org_id, user_id, status, date_from, date_to, created_at, updated_at)
          VALUES (${reportId}, ${orgId}, ${userId}, 'queued', ${date_from}::date, ${date_to}::date, ${now}, ${now})
        `;
      });

      const salesReport = (env as EnvWithSalesReport).SALES_REPORT;
      if (salesReport) {
        const params: SalesReportParams = { reportId, orgId, userId, dateFrom: date_from, dateTo: date_to };
        await salesReport.create({ id: reportId, params });
      }

      // Return a CreateTaskResult — clients that declared the Tasks extension
      // will use tasks/get to poll; others can fall back to start_sales_report.
      return {
        content: [{ type: "text" as const, text: `Sales report started (task ${reportId})` }],
        resultType: "task",
        taskId: reportId,
        status: "working",
        ttlMs: 3_600_000,
        pollIntervalMs: 2000,
      } as unknown as ReturnType<typeof reply>;
    },
  );

  /** start_sales_report — step-13-style fallback, always returns jobId directly. */
  server.registerTool(
    "start_sales_report",
    {
      title: "Start sales report (fallback)",
      description:
        "Start a sales report job and return the job ID immediately. Use this in clients " +
        "that do not support MCP Tasks. Poll the status with get_report_status.",
      inputSchema: reportInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ date_from, date_to }) => {
      const reportId = crypto.randomUUID();
      const now = new Date().toISOString();
      await forTenant(conn(), orgId, async (tx) => {
        await tx`
          INSERT INTO sales_reports (id, org_id, user_id, status, date_from, date_to, created_at, updated_at)
          VALUES (${reportId}, ${orgId}, ${userId}, 'queued', ${date_from}::date, ${date_to}::date, ${now}, ${now})
        `;
      });
      const salesReport = (env as EnvWithSalesReport).SALES_REPORT;
      if (salesReport) {
        const params: SalesReportParams = { reportId, orgId, userId, dateFrom: date_from, dateTo: date_to };
        await salesReport.create({ id: reportId, params });
      }
      return reply(
        `Report started. Poll with get_report_status using job ID ${reportId}.`,
        { jobId: reportId, status: "queued", date_from, date_to },
      );
    },
  );

  /** get_report_status — step-13-style fallback status tool. */
  server.registerTool(
    "get_report_status",
    {
      title: "Get report status (fallback)",
      description: "Check the status of a sales report started with generate_sales_report or start_sales_report.",
      inputSchema: z.object({
        job_id: z.string().uuid().describe("Job ID returned by generate_sales_report or start_sales_report"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ job_id }) => {
      type ReportRow = {
        id: string; status: string; date_from: string; date_to: string;
        result: unknown; error: string | null; workflow_id: string | null;
        created_at: Date; updated_at: Date;
      };
      const rows = await forTenant(conn(), orgId, async (tx) => tx<ReportRow[]>`
        SELECT id, status, date_from, date_to, result, error, workflow_id, created_at, updated_at
        FROM sales_reports WHERE id = ${job_id} AND org_id = ${orgId}
      `);
      if (!rows.length) return fail(`No report with ID ${job_id} for your company.`);
      const r = rows[0]!;

      // Also fetch live Workflow status if available.
      let workflowStatus: string | null = null;
      const salesReport = (env as EnvWithSalesReport).SALES_REPORT;
      if (r.workflow_id && salesReport) {
        try {
          const instance = await salesReport.get(r.workflow_id);
          const wf = await instance.status();
          workflowStatus = wf.status;
        } catch { /* workflow not found or not available locally */ }
      }

      return reply(
        `Report ${r.id}: ${r.status}${workflowStatus ? ` (workflow: ${workflowStatus})` : ""}`,
        { jobId: r.id, status: r.status, workflowStatus, dateFrom: r.date_from, dateTo: r.date_to,
          result: r.result, error: r.error },
      );
    },
  );

  // get_report_result — shows a completed report in the report-viewer widget.
  server.registerTool(
    "get_report_result",
    {
      title: "View completed sales report",
      description:
        "Display the results of a completed sales report as an interactive table in Claude. " +
        "Call this after generate_sales_report finishes to show the report data visually. " +
        "If the report is still running, it shows the current status instead.",
      inputSchema: z.object({
        job_id: z.string().uuid().describe("Job ID returned by generate_sales_report"),
      }),
      outputSchema: z.object({
        reportId: z.string(),
        dateFrom: z.string(),
        dateTo: z.string(),
        status: z.string(),
        sections: z.array(z.object({
          title: z.string(),
          rows: z.array(z.record(z.string(), z.unknown())),
        })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ job_id }) => {
      type ReportRow2 = {
        id: string; status: string; date_from: string; date_to: string;
        result: unknown; error: string | null;
      };
      const rows = await forTenant(conn(), orgId, async (tx) => tx<ReportRow2[]>`
        SELECT id, status, date_from, date_to, result, error
        FROM sales_reports WHERE id = ${job_id} AND org_id = ${orgId}
      `);
      if (!rows.length) return fail(`No report with ID ${job_id} for your company.`);
      const r = rows[0]!;

      type ResultData = { sections?: { title: string; rows: Record<string, unknown>[] }[] };
      const resultData = r.result as ResultData | null;
      const sections = resultData?.sections ?? [];

      const payload = {
        reportId: r.id,
        dateFrom: r.date_from,
        dateTo: r.date_to,
        status: r.status,
        sections,
      };
      return reply(
        JSON.stringify(payload),
        payload,
        { _meta: { [RESOURCE_URI_META_KEY]: "ui://widgets/report-viewer" } },
      );
    },
  );

  // ── Widget resources ─────────────────────────────────────────────────────────

  server.registerResource(
    "widget-orders-table",
    "ui://widgets/orders-table",
    { title: "Orders table widget", description: "Interactive paginated orders table", mimeType: RESOURCE_MIME_TYPE },
    async () => ({ contents: [{ uri: "ui://widgets/orders-table", mimeType: RESOURCE_MIME_TYPE, text: ordersTableHtml }] }),
  );

  server.registerResource(
    "widget-sales-chart",
    "ui://widgets/sales-chart",
    { title: "Sales chart widget", description: "Bar chart of revenue by month, product or customer", mimeType: RESOURCE_MIME_TYPE },
    async () => ({ contents: [{ uri: "ui://widgets/sales-chart", mimeType: RESOURCE_MIME_TYPE, text: salesChartHtml }] }),
  );

  server.registerResource(
    "widget-order-form",
    "ui://widgets/order-form",
    { title: "Order form widget", description: "Interactive order entry form", mimeType: RESOURCE_MIME_TYPE },
    async () => ({ contents: [{ uri: "ui://widgets/order-form", mimeType: RESOURCE_MIME_TYPE, text: orderFormHtml }] }),
  );

  server.registerResource(
    "widget-kpi-card",
    "ui://widgets/kpi-card",
    { title: "KPI dashboard widget", description: "Grid of key-performance tiles", mimeType: RESOURCE_MIME_TYPE },
    async () => ({ contents: [{ uri: "ui://widgets/kpi-card", mimeType: RESOURCE_MIME_TYPE, text: kpiCardHtml }] }),
  );

  server.registerResource(
    "widget-report-viewer",
    "ui://widgets/report-viewer",
    { title: "Report viewer widget", description: "Table view of a completed sales report", mimeType: RESOURCE_MIME_TYPE },
    async () => ({ contents: [{ uri: "ui://widgets/report-viewer", mimeType: RESOURCE_MIME_TYPE, text: reportViewerHtml }] }),
  );

  return { server, buildSkillsList, buildSkillsGet };
}

// ── Queue message types ───────────────────────────────────────────────────────

type OrderImportMessage = {
  jobId: string;
  orgId: string;
  userId: string;
  customer_id: string;
  product_id: string;
  quantity: number;
  note?: string;
};

export default {
  async fetch(request, env, ctx) {
    const handled = await handleAuthRoutes(request, env);
    if (handled) return handled;

    const result = await verifyRequest(request, env);
    if (!result.ok) return result.response;

    // Resolve the company's isolation tier once per request (cached in KV after the first call).
    let tierResult: { tier: "shared" | "enterprise"; hyperdriveBinding?: string };
    try {
      tierResult = await resolveTier(result.context.orgId, env);
    } catch (err) {
      console.error("resolveTier failed:", String(err));
      return new Response(
        JSON.stringify({ error: "database_unavailable" }),
        { status: 503, headers: { "content-type": "application/json" } },
      );
    }
    const { tier, hyperdriveBinding } = tierResult;
    const tenantCtx: TenantContext = {
      ...result.context,
      tier,
      ...(hyperdriveBinding ? { hyperdriveBinding } : {}),
    };

    // Validate the connection eagerly: enterprise tenants must have their dedicated
    // Hyperdrive binding present. Fail here with 503 rather than letting a tool call
    // silently land in the shared database (which would be a cross-tier data leak).
    try {
      connectionFor(tenantCtx, env);
    } catch (err) {
      return new Response(
        JSON.stringify({ error: "tenant_misconfigured" }),
        { status: 503, headers: { "content-type": "application/json" } },
      );
    }

    // Handle extension methods (Skills + Tasks) at the HTTP level.
    // The MCP SDK v2 does not accept extension method strings in setRequestHandler,
    // so we intercept these JSON-RPC requests before the SDK sees them.
    let _auditTool: string | null = null;
    let _auditStart = Date.now();
    if (request.method === "POST" && new URL(request.url).pathname === "/mcp") {
      const clone = request.clone();
      try {
        const body = await clone.json() as {
          jsonrpc?: string; id?: unknown; method?: string;
          params?: { id?: string; taskId?: string; inputResponses?: Record<string, unknown>; name?: string };
        };

        // Audit log — one structured line per MCP request, never secrets or personal data.
        _auditStart = Date.now();
        _auditTool = body.method === "tools/call"
          ? ((body.params as Record<string, unknown>)?.name as string | null) ?? null
          : null;
        if (body.jsonrpc === "2.0") {
          console.log(JSON.stringify({
            audit: true,
            ts: new Date().toISOString(),
            org: tenantCtx.orgId,
            user: tenantCtx.userId,
            role: tenantCtx.role,
            method: body.method ?? "unknown",
            tool: _auditTool,
          }));
        }

        // ── Skills extension ─────────────────────────────────────────────────
        if (body.jsonrpc === "2.0" && (body.method === "skills/list" || body.method === "skills/get")) {
          const { buildSkillsList, buildSkillsGet } = createServer(tenantCtx);
          const result =
            body.method === "skills/list"
              ? await buildSkillsList()
              : await buildSkillsGet(body.params?.id ?? "");
          if (result === null) {
            return Response.json({
              jsonrpc: "2.0", id: body.id,
              error: { code: -32602, message: `Skill not found: ${body.params?.id ?? ""}` },
            });
          }
          return Response.json({ jsonrpc: "2.0", id: body.id, result });
        }

        // ── Tasks extension ──────────────────────────────────────────────────
        if (body.jsonrpc === "2.0" &&
            (body.method === "tasks/get" || body.method === "tasks/cancel" || body.method === "tasks/update")) {
          const taskId = body.params?.taskId ?? "";
          const salesReport = (env as EnvWithSalesReport).SALES_REPORT;
          const connStr = connectionFor(tenantCtx, env);
          const { orgId, userId } = tenantCtx;
          const now = new Date().toISOString();

          type ReportRow = {
            id: string; status: string; date_from: string; date_to: string;
            result: unknown; error: string | null; workflow_id: string | null;
            created_at: string; updated_at: string;
          };

          // Ownership check: use same "not found" response for wrong-company IDs.
          const rows = await forTenant(connStr, orgId, async (tx) => tx<ReportRow[]>`
            SELECT id, status, date_from, date_to, result, error, workflow_id, created_at, updated_at
            FROM sales_reports WHERE id = ${taskId} AND org_id = ${orgId}
          `);
          if (!rows.length) {
            return Response.json({
              jsonrpc: "2.0", id: body.id,
              error: { code: -32602, message: `No task with ID ${taskId}` },
            });
          }
          const row = rows[0]!;

          // ── tasks/cancel ─────────────────────────────────────────────────
          if (body.method === "tasks/cancel") {
            if (salesReport && row.workflow_id) {
              try { await (await salesReport.get(row.workflow_id)).terminate(); } catch { /* already done */ }
            }
            await forTenant(connStr, orgId, async (tx) => {
              await tx`
                UPDATE sales_reports SET status = 'cancelled', updated_at = ${now}
                WHERE id = ${taskId} AND org_id = ${orgId}
              `;
            });
            return Response.json({ jsonrpc: "2.0", id: body.id, result: { resultType: "complete" } });
          }

          // ── tasks/update (deliver confirmation for input_required) ────────
          if (body.method === "tasks/update") {
            if (row.status !== "awaiting_confirmation") {
              return Response.json({
                jsonrpc: "2.0", id: body.id,
                error: { code: -32602, message: "Task is not awaiting input" },
              });
            }
            // Re-check the user is still a member of this company.
            type MemberRow = { user_id: string };
            const memberCheck = await forTenant(connStr, orgId, async (tx) => tx<MemberRow[]>`
              SELECT user_id FROM organization_members WHERE user_id = ${userId} AND organization_id = ${orgId}
            `);
            if (!memberCheck.length) {
              // User removed — cancel the task.
              if (salesReport && row.workflow_id) {
                try { await (await salesReport.get(row.workflow_id)).terminate(); } catch { /* already done */ }
              }
              await forTenant(connStr, orgId, async (tx) => {
                await tx`
                  UPDATE sales_reports
                  SET status = 'cancelled',
                      error  = 'Cancelled: user no longer a member of this company',
                      updated_at = ${now}
                  WHERE id = ${taskId} AND org_id = ${orgId}
                `;
              });
              return Response.json({ jsonrpc: "2.0", id: body.id, result: { resultType: "complete" } });
            }
            const confirmed = !!(body.params?.inputResponses?.["confirm"] as { value?: boolean } | undefined)?.value;
            if (salesReport && row.workflow_id) {
              try {
                const instance = await salesReport.get(row.workflow_id);
                await instance.sendEvent({ type: "user-confirmation", payload: { confirmed } });
              } catch { /* Workflow may have already timed out */ }
            }
            return Response.json({ jsonrpc: "2.0", id: body.id, result: { resultType: "complete" } });
          }

          // ── tasks/get ─────────────────────────────────────────────────────
          let wfStatus: WorkflowStatus | null = null;
          if (salesReport && row.workflow_id) {
            try {
              const instance = await salesReport.get(row.workflow_id);
              const wf = await instance.status();
              wfStatus = wf.status as WorkflowStatus;
            } catch { /* not available locally */ }
          }
          const taskStatus = workflowToTaskStatus(wfStatus, row.status);
          const baseTask = {
            taskId,
            status: taskStatus,
            createdAt: row.created_at,
            lastUpdatedAt: row.updated_at,
            ttlMs: 3_600_000,
            pollIntervalMs: 2000,
          };

          let taskResult: Record<string, unknown>;
          if (taskStatus === "completed") {
            taskResult = { ...baseTask, result: row.result ?? {} };
          } else if (taskStatus === "failed") {
            taskResult = { ...baseTask, error: { code: -32000, message: row.error ?? "Report failed" } };
          } else if (taskStatus === "cancelled") {
            taskResult = { ...baseTask };
          } else if (taskStatus === "input_required") {
            taskResult = {
              ...baseTask,
              inputRequests: {
                confirm: {
                  type: "elicitation",
                  message: "This report covers more than 365 days of data. It may take a few minutes. Confirm?",
                  schema: { type: "object", properties: { value: { type: "boolean" } }, required: ["value"] },
                },
              },
            };
          } else {
            taskResult = { ...baseTask };
          }

          return Response.json({
            jsonrpc: "2.0", id: body.id,
            result: { resultType: "complete", ...taskResult },
          });
        }
      } catch (err) {
        // Not an extension request or parse error — fall through to the MCP handler.
        console.error("Extension intercept error:", String(err));
      }
    }

    const handler = createMcpHandler(() => createServer(tenantCtx).server, { route: "/mcp" });
    const response = await handler(request, env, ctx);
    // Log duration for tool calls so traces can spot slow tools.
    if (_auditTool) {
      console.log(JSON.stringify({
        audit: true, type: "tool_complete", ts: new Date().toISOString(),
        org: tenantCtx.orgId, user: tenantCtx.userId,
        tool: _auditTool, duration_ms: Date.now() - _auditStart,
        status: response.status,
      }));
    }
    return response;
  },

  async queue(batch: MessageBatch<unknown>, queueEnv: Env): Promise<void> {
    const connStr = queueEnv.HYPERDRIVE.connectionString;

    // Process each order independently so one failure doesn't block the rest.
    for (const msg of batch.messages) {
      const { jobId, orgId, userId, customer_id, product_id, quantity, note } = msg.body as OrderImportMessage;

      try {
        // Re-check that the user is still a member before writing their order.
        const stillMember = await queueEnv.DB
          .prepare('SELECT id FROM member WHERE "userId" = ? AND "organizationId" = ?')
          .bind(userId, orgId)
          .first<{ id: string }>();
        if (!stillMember) {
          console.warn(`queue: skipping order for removed user userId=${userId} org=${orgId} jobId=${jobId}`);
          msg.ack();
          continue;
        }

        type PRow = { id: string; price: string };
        await forTenant(connStr, orgId, async (tx) => {
          const products = await tx<PRow[]>`
            SELECT id, price FROM products WHERE id = ${product_id} AND org_id = ${orgId}
          `;
          if (!products.length) throw new Error(`product_not_found:${product_id}`);
          const price = products[0]!.price;
          const orderId = crypto.randomUUID();
          const orderNumber = `IMP-${Date.now()}-${orderId.slice(0, 8)}`;
          await tx`
            INSERT INTO orders (id, org_id, customer_id, order_date, order_number)
            VALUES (${orderId}, ${orgId}, ${customer_id}, CURRENT_DATE, ${orderNumber})
          `;
          await tx`
            INSERT INTO order_items (id, org_id, order_id, product_id, quantity, unit_price)
            VALUES (
              ${crypto.randomUUID()}, ${orgId}, ${orderId}, ${product_id},
              ${quantity}, ${price}::numeric
            )
          `;
          await tx`
            UPDATE import_jobs
            SET processed = processed + 1,
                status = CASE WHEN processed + 1 >= total THEN 'done' ELSE 'processing' END,
                updated_at = now()
            WHERE id = ${jobId} AND org_id = ${orgId}
          `;
        });
        msg.ack();
      } catch (err) {
        const errMsg = String(err).slice(0, 500);
        // Best-effort: bump the failure counter before retrying/DLQ-ing.
        try {
          await forTenant(connStr, orgId, async (tx) => {
            await tx`
              UPDATE import_jobs
              SET failed = failed + 1,
                  processed = processed + 1,
                  status = CASE WHEN processed + 1 >= total THEN 'failed' ELSE 'processing' END,
                  error = ${errMsg},
                  updated_at = now()
              WHERE id = ${jobId} AND org_id = ${orgId}
            `;
          });
        } catch {
          // best-effort — do not block retry
        }
        msg.retry();
      }
    }
  },
} satisfies ExportedHandler<Env>;

// Re-export classes so Wrangler can find the Durable Object and Workflows.
export { UserState } from "./user-state";
export { OrderProcessorWorkflow } from "./order-processor-workflow";
export { SalesReportWorkflow } from "./sales-report-workflow";
