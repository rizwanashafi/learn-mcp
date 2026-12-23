import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { forTenant } from "./db";

export type OrderProcessorParams = {
  jobId: string;
  orgId: string;
  userId: string;
  orders: Array<{
    customer_id: string;
    product_id: string;
    quantity: number;
    note?: string;
  }>;
};

type Env = {
  HYPERDRIVE: Hyperdrive;
  DB: D1Database;
};

export class OrderProcessorWorkflow extends WorkflowEntrypoint<Env, OrderProcessorParams> {
  async run(event: WorkflowEvent<OrderProcessorParams>, step: WorkflowStep) {
    const { jobId, orgId, userId, orders } = event.payload;
    const connStr = this.env.HYPERDRIVE.connectionString;

    // Step 1 — re-check that the user is still a member of the org before any writes.
    // The user may have been removed between the tool call and this Workflow run.
    await step.do("check-membership", async () => {
      const row = await this.env.DB
        .prepare('SELECT id FROM member WHERE "userId" = ? AND "organizationId" = ?')
        .bind(userId, orgId)
        .first<{ id: string }>();
      if (!row) {
        throw new Error(`user_removed: userId=${userId} is no longer a member of org=${orgId}`);
      }
    });

    // Step 2 — validate all products exist before touching any orders.
    const prices = await step.do("validate-products", async () => {
      type PRow = { id: string; price: string };
      const productIds = [...new Set(orders.map((o) => o.product_id))];
      const rows = await forTenant(connStr, orgId, async (tx) =>
        tx<PRow[]>`SELECT id, price FROM products WHERE id = ANY(${productIds}::uuid[]) AND org_id = ${orgId}`,
      );
      const map: Record<string, string> = {};
      for (const r of rows) map[r.id] = r.price;
      const missing = productIds.filter((id) => !map[id]);
      if (missing.length) throw new Error(`Products not found: ${missing.join(", ")}`);
      return map;
    });

    // Step 3 — mark job as processing.
    await step.do("mark-processing", async () => {
      await forTenant(connStr, orgId, async (tx) => {
        await tx`UPDATE import_jobs SET status = 'processing', updated_at = now() WHERE id = ${jobId} AND org_id = ${orgId}`;
      });
    });

    // Step 4 — insert each order. Each sub-step retries independently.
    let processed = 0;
    let failed = 0;
    for (let i = 0; i < orders.length; i++) {
      const order = orders[i]!;
      const stepName = `insert-order-${i}`;
      try {
        await step.do(stepName, async () => {
          const price = prices[order.product_id]!;
          const orderId = crypto.randomUUID();
          const orderNumber = `WF-${Date.now()}-${orderId.slice(0, 8)}`;
          await forTenant(connStr, orgId, async (tx) => {
            await tx`
              INSERT INTO orders (id, org_id, customer_id, order_date, order_number)
              VALUES (${orderId}, ${orgId}, ${order.customer_id}, CURRENT_DATE, ${orderNumber})
            `;
            await tx`
              INSERT INTO order_items (id, org_id, order_id, product_id, quantity, unit_price)
              VALUES (${crypto.randomUUID()}, ${orgId}, ${orderId}, ${order.product_id}, ${order.quantity}, ${price}::numeric)
            `;
          });
        });
        processed++;
      } catch {
        failed++;
      }

      // Step 5 — update progress counter after each order.
      await step.do(`update-progress-${i}`, async () => {
        await forTenant(connStr, orgId, async (tx) => {
          await tx`
            UPDATE import_jobs
            SET processed = ${processed + failed}, updated_at = now()
            WHERE id = ${jobId} AND org_id = ${orgId}
          `;
        });
      });
    }

    // Step 6 — mark job done or failed.
    await step.do("mark-complete", async () => {
      const finalStatus = failed === orders.length ? "failed" : "done";
      await forTenant(connStr, orgId, async (tx) => {
        await tx`
          UPDATE import_jobs
          SET status = ${finalStatus}, processed = ${processed + failed},
              failed = ${failed}, updated_at = now()
          WHERE id = ${jobId} AND org_id = ${orgId}
        `;
      });
    });
  }
}
