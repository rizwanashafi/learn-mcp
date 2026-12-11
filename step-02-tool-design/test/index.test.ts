import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

// What every 2026-07-28 request carries, because there is no handshake.
const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

async function greet(id: number, name: string) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "greet", arguments: { name }, _meta: meta },
    }),
  });
  expect(response.status).toBe(200);
  return response.json<{ id: number; result: { content: { text: string }[] } }>();
}

it("gives each of 20 concurrent callers their own greeting", async () => {
  const names = Array.from({ length: 20 }, (_, i) => `User-${i}`);
  // Promise.all starts every request before any of them has finished.
  const replies = await Promise.all(names.map((name, i) => greet(i, name)));

  replies.forEach((reply, i) => {
    expect(reply.id).toBe(i);
    expect(reply.result.content[0]?.text).toBe(`Hello, ${names[i]}! Nice to meet you.`);
  });
});

// Older clients (2025-11-25 spec) send no _meta. This case fails if one
// McpServer is shared between requests.
it("also keeps 20 concurrent older-style callers apart", async () => {
  const names = Array.from({ length: 20 }, (_, i) => `User-${i}`);

  const replies = await Promise.all(
    names.map(async (name, id) => {
      const response = await exports.default.fetch("http://localhost/mcp", {
        method: "POST",
        headers: {
          host: "localhost",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-11-25",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name: "greet", arguments: { name } },
        }),
      });
      expect(response.status).toBe(200);
      return response.text();
    }),
  );

  replies.forEach((reply, i) => {
    expect(reply).toContain(`Hello, ${names[i]}!`);
  });
});