import postgres from "postgres";
import type { TransactionSql } from "postgres";

export type { TransactionSql };

/**
 * Opens one Postgres connection (pooled by Hyperdrive), starts a transaction,
 * and sets app.tenant_id for the duration of that transaction only.
 *
 * Why per-transaction and not per-session?
 * Pooled connections are reused across requests. If the setting survived the
 * transaction, the next request on that connection would see the previous
 * company's data. set_config(..., true) resets at transaction end (book 19.9).
 */
export async function forTenant<T>(
  connectionString: string,
  orgId: string,
  fn: (sql: TransactionSql) => Promise<T>,
): Promise<T> {
  const sql = postgres(connectionString, { max: 1, prepare: false });
  try {
    // postgres.js's begin() uses an internal UnwrapPromiseArray<T> type that
    // doesn't align with our T; the cast is safe — the value is T at runtime.
    return (await sql.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${orgId}, true)`;
      return fn(tx);
    })) as unknown as T;
  } finally {
    await sql.end();
  }
}
