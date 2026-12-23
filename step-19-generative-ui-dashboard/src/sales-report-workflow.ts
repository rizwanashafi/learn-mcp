import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { forTenant } from "./db";

export type SalesReportParams = {
  reportId: string;
  orgId: string;
  userId: string;
  dateFrom: string; // ISO date YYYY-MM-DD
  dateTo: string;   // ISO date YYYY-MM-DD
  confirmed?: boolean; // set to true when the user confirms a large date range
};

type Env = { HYPERDRIVE: Hyperdrive; DB: D1Database };

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, SalesReportParams> {
  async run(event: WorkflowEvent<SalesReportParams>, step: WorkflowStep) {
    const { reportId, orgId, userId, dateFrom, dateTo } = event.payload;
    const connStr = this.env.HYPERDRIVE.connectionString;

    // Step 1: re-check that the user is still a member of the org before reading data.
    await step.do("check-membership", async () => {
      const row = await this.env.DB
        .prepare('SELECT id FROM member WHERE "userId" = ? AND "organizationId" = ?')
        .bind(userId, orgId)
        .first<{ id: string }>();
      if (!row) {
        throw new Error(`user_removed: userId=${userId} is no longer a member of org=${orgId}`);
      }
    });

    // Step 2: validate the date range.
    const from = new Date(dateFrom);
    const to   = new Date(dateTo);
    const days = Math.floor((to.getTime() - from.getTime()) / 86_400_000);

    await step.do("validate-range", async () => { // Step 2 continued
      if (from >= to) throw new Error("date_from must be before date_to");
      if (days > 1095) throw new Error("Date range exceeds 3 years — narrow it down");
      await forTenant(connStr, orgId, async (tx) => {
        await tx`
          UPDATE sales_reports
          SET status = 'processing', updated_at = now()
          WHERE id = ${reportId} AND org_id = ${orgId}
        `;
      });
    });

    // Step 2: if the range covers more than 365 days, pause for user confirmation.
    if (days > 365) {
      await step.do("request-confirmation", async () => {
        await forTenant(connStr, orgId, async (tx) => {
          await tx`
            UPDATE sales_reports
            SET status = 'awaiting_confirmation', updated_at = now()
            WHERE id = ${reportId} AND org_id = ${orgId}
          `;
        });
      });

      // waitForEvent suspends the Workflow until tasks/update delivers the response.
      const confirmEvent = await step.waitForEvent<{ confirmed: boolean }>(
        "user-confirmation",
        { type: "user-confirmation", timeout: "15 minutes" },
      );

      if (!confirmEvent?.payload?.confirmed) {
        await step.do("cancel-on-rejection", async () => {
          await forTenant(connStr, orgId, async (tx) => {
            await tx`
              UPDATE sales_reports
              SET status = 'cancelled',
                  error  = 'Cancelled: user did not confirm large date range',
                  updated_at = now()
              WHERE id = ${reportId} AND org_id = ${orgId}
            `;
          });
        });
        return;
      }

      await step.do("resume-after-confirmation", async () => {
        await forTenant(connStr, orgId, async (tx) => {
          await tx`
            UPDATE sales_reports
            SET status = 'processing', updated_at = now()
            WHERE id = ${reportId} AND org_id = ${orgId}
          `;
        });
      });
    }

    // Step 3: aggregate sales data.
    type SalesSummary = {
      totalOrders: number;
      totalRevenue: number;
      topProducts: Array<{ name: string; units: number; revenue: number }>;
      byMonth: Array<{ month: string; orders: number; revenue: number }>;
    };

    const summary = await step.do<SalesSummary>("aggregate-sales", async () => {
      return forTenant(connStr, orgId, async (tx) => {
        const [totals] = await tx<[{ orders: bigint; revenue: string }]>`
          SELECT COUNT(*)::bigint AS orders, COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS revenue
          FROM orders o
          JOIN order_items oi ON oi.order_id = o.id
          WHERE o.org_id = ${orgId}
            AND o.created_at::date BETWEEN ${dateFrom}::date AND ${dateTo}::date
        `;
        const topProducts = await tx<Array<{ name: string; units: bigint; revenue: string }>>`
          SELECT p.name, SUM(oi.quantity)::bigint AS units,
                 SUM(oi.quantity * oi.unit_price)::text AS revenue
          FROM order_items oi
          JOIN orders o  ON oi.order_id = o.id
          JOIN products p ON oi.product_id = p.id
          WHERE o.org_id = ${orgId}
            AND o.created_at::date BETWEEN ${dateFrom}::date AND ${dateTo}::date
          GROUP BY p.name
          ORDER BY SUM(oi.quantity * oi.unit_price) DESC
          LIMIT 10
        `;
        const byMonth = await tx<Array<{ month: string; orders: bigint; revenue: string }>>`
          SELECT to_char(o.created_at, 'YYYY-MM') AS month,
                 COUNT(*)::bigint AS orders,
                 SUM(oi.quantity * oi.unit_price)::text AS revenue
          FROM orders o
          JOIN order_items oi ON oi.order_id = o.id
          WHERE o.org_id = ${orgId}
            AND o.created_at::date BETWEEN ${dateFrom}::date AND ${dateTo}::date
          GROUP BY month ORDER BY month
        `;
        return {
          totalOrders:  Number(totals.orders),
          totalRevenue: parseFloat(totals.revenue),
          topProducts:  topProducts.map(r => ({ name: r.name, units: Number(r.units), revenue: parseFloat(r.revenue) })),
          byMonth:      byMonth.map(r => ({ month: r.month, orders: Number(r.orders), revenue: parseFloat(r.revenue) })),
        };
      });
    });

    // Step 4: persist the result and mark complete.
    await step.do("mark-complete", async () => {
      await forTenant(connStr, orgId, async (tx) => {
        await tx`
          UPDATE sales_reports
          SET status    = 'complete',
              result    = ${tx.json(summary)},
              updated_at = now()
          WHERE id = ${reportId} AND org_id = ${orgId}
        `;
      });
    });
  }
}
