// UserState Durable Object — one instance per signed-in user.
// Holds a draft order and a per-minute write-call counter.
// Named with the tenant helper: org:<orgId>:user:<userId>
// so users in different companies never share an object.
//
// Why a Durable Object and not Workers KV?
//   KV is eventually consistent — two simultaneous calls can both read the
//   same stale counter and both slip past a rate limit. A Durable Object
//   serialises all requests for one name, so reads and writes are always exact.

import { DurableObject } from "cloudflare:workers";

export type DraftItem = {
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number; // stored in cents to avoid floating-point drift
};

export type Draft = {
  items: DraftItem[];
  updatedAt: number; // Unix ms
};

type RateWindow = {
  count: number;
  windowStart: number; // Unix ms
};

const RATE_LIMIT = 20;           // max write calls per window
const RATE_WINDOW_MS = 60_000;   // 1 minute
const DRAFT_TTL_MS = 86_400_000; // 24 hours — alarm clears stale drafts

export class UserState extends DurableObject {
  // ── Draft ──────────────────────────────────────────────────────────────────

  async getDraft(): Promise<Draft> {
    return (await this.ctx.storage.get<Draft>("draft")) ?? { items: [], updatedAt: Date.now() };
  }

  async setDraft(draft: Draft): Promise<void> {
    await this.ctx.storage.put("draft", draft);
    // Reset the alarm so it fires 24 h after the last write.
    await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
  }

  async clearDraft(): Promise<void> {
    await this.ctx.storage.delete("draft");
    await this.ctx.storage.deleteAlarm();
  }

  // ── Rate limit ─────────────────────────────────────────────────────────────

  // Returns milliseconds until the window resets if the limit is exceeded,
  // or 0 if the call is allowed (and increments the counter).
  async checkRateLimit(): Promise<number> {
    const now = Date.now();
    const window = (await this.ctx.storage.get<RateWindow>("rateWindow")) ?? {
      count: 0,
      windowStart: now,
    };

    if (now - window.windowStart >= RATE_WINDOW_MS) {
      // Window has expired — start a fresh one.
      await this.ctx.storage.put<RateWindow>("rateWindow", { count: 1, windowStart: now });
      return 0;
    }

    if (window.count >= RATE_LIMIT) {
      // Still in the same window and over the limit.
      return RATE_WINDOW_MS - (now - window.windowStart);
    }

    await this.ctx.storage.put<RateWindow>("rateWindow", {
      count: window.count + 1,
      windowStart: window.windowStart,
    });
    return 0;
  }

  // ── Alarm — clears drafts left untouched for 24 hours ─────────────────────

  async alarm(): Promise<void> {
    await this.ctx.storage.delete("draft");
  }
}
