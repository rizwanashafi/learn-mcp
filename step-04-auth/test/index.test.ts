import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";

const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

type Result = {
  isError?: boolean;
  content: { text: string }[];
  structuredContent?: { id: string; title: string; notes: { id: string }[] };
};

async function call(name: string, args: object) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args, _meta: meta },
    }),
  });
  expect(response.status).toBe(200);
  return (await response.json<{ result: Result }>()).result;
}

it("creates, reads, lists and deletes a note", async () => {
  const made = await call("create_note", { title: "Karachi Foods", body: "Wants a price list" });
  const id = made.structuredContent!.id;

  expect((await call("get_note", { id })).structuredContent!.title).toBe("Karachi Foods");
  expect((await call("list_notes", {})).structuredContent!.notes.map((n) => n.id)).toContain(id);
  expect((await call("delete_note", { id })).isError).toBeFalsy();

  const gone = await call("get_note", { id });
  expect(gone.isError).toBe(true);
  expect(gone.content[0]?.text).toContain("list_notes");
});

it("rejects bad input", async () => {
  expect((await call("create_note", { title: "", body: "x" })).isError).toBe(true);
  expect((await call("get_note", { id: "abc" })).isError).toBe(true);
});

it("keeps 20 concurrent callers apart", async () => {
  const titles = Array.from({ length: 20 }, (_, i) => `Customer-${i}`);
  const replies = await Promise.all(titles.map((title) => call("create_note", { title, body: "x" })));
  replies.forEach((r, i) => expect(r.structuredContent!.title).toBe(titles[i]));
});

// A general helper for any method, such as resources/read or prompts/get.
async function rpc(method: string, params: object, name?: string) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(name ? { "mcp-name": name } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta } }),
  });
  expect(response.status).toBe(200);
  return response.json<{
    result?: { resources?: { uri: string }[]; contents?: { text: string }[]; messages?: { content: { text: string } }[] };
    error?: { message: string };
  }>();
}

it("lists each note as a resource and reads its text", async () => {
  const made = await call("create_note", { title: "Lahore Traders", body: "Order next month" });
  const uri = `note://${made.structuredContent!.id}`;

  const listed = await rpc("resources/list", {});
  expect(listed.result!.resources!.map((r) => r.uri)).toContain(uri);

  const read = await rpc("resources/read", { uri }, uri);
  expect(read.result!.contents![0]!.text).toContain("Order next month");
});

it("answers a missing resource with an error", async () => {
  const missing = await rpc("resources/read", { uri: "note://nope" }, "note://nope");
  expect(missing.error!.message).toContain("not found");
});

it("builds the summarize_notes prompt with the tag filled in", async () => {
  const got = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "call" } }, "summarize_notes");
  expect(got.result!.messages![0]!.content.text).toContain('tagged "call"');
});