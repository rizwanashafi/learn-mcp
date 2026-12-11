import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";

// Called for every request, so no two requests ever share a server.
// function createServer() {
//   const server = new McpServer({ name: "learn-mcp-step-01", version: "0.1.0" });
//   // The tools are added here in the next part of the step.
//   return server;
// }

// // Created once: the handler holds no request data. It serves /mcp.
// const handler = createMcpHandler(createServer, { route: "/mcp" });

// export default {
//   fetch(request, env, ctx) {
//     return handler(request, env, ctx);
//   },
// } satisfies ExportedHandler<Env>;
import { z } from "zod";

// Called for every request, so no two requests ever share a server.
function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "0.1.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet a person",
      description:
        "Greet a person by name. Use when the user asks to greet or say hello to someone.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(100).describe("Name of the person to greet"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ name }) => ({
      content: [{ type: "text", text: `Hello, ${name}! Nice to meet you.` }],
    }),
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Get the current date and time. Use when the user asks what time or date it is, here or in another place.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(100)
          .optional()
          .describe("IANA timezone such as Asia/Tokyo, Asia/Karachi or Europe/London. Defaults to UTC."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ timezone = "UTC" }) => {
      try {
        const time = new Intl.DateTimeFormat("en-GB", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: timezone,
        }).format(new Date());
        return { content: [{ type: "text", text: `${time} (${timezone})` }] };
      } catch {
        // Intl throws on an unknown timezone. Tell the model how to fix its call.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown timezone "${timezone}". Use an IANA name such as Asia/Karachi.`,
            },
          ],
        };
      }
    },
  );

  return server;
}

// Created once: the handler holds no request data. It serves /mcp.
const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;