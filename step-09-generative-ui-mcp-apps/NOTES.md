# Step 09: Generative UI with MCP Apps — Notes

## Live server URL

`https://learn-mcp-step-09.rizwanashafi.workers.dev/mcp`

## What I built

Three React widgets served as `ui://` resources via the MCP Apps extension:

| Widget | Tool | What it shows |
|---|---|---|
| OrdersTable | `list_orders` | Paginated orders table; click a row to ask for details |
| SalesChart | `get_sales_summary` | SVG bar chart of revenue by month, product or customer |
| OrderForm | `open_order_form` | Product picker + quantity form; sends a natural-language order request |

### How it works

1. **Build** (`npm run build:widgets`): esbuild bundles each React TSX file + `@modelcontextprotocol/ext-apps` into a self-contained IIFE. The build script wraps the JS in HTML and exports it as a TypeScript string from `src/widgets/generated/*.ts`.

2. **Register**: `src/index.ts` imports those HTML strings and registers them as MCP resources with `mimeType: "text/html;profile=mcp-app"` (the `RESOURCE_MIME_TYPE` constant from ext-apps).

3. **Link**: The three tools return `_meta: { [RESOURCE_URI_META_KEY]: "ui://widgets/<name>" }` alongside their normal text summary. Hosts that support MCP Apps render the widget; others fall back to the text.

4. **Communication**: Widgets use `app.ontoolresult` (the setter shorthand) to receive tool data, and `app.sendMessage` to inject the user's selection back into the conversation.

### Key decisions

- **No `/server` subpackage**: `@modelcontextprotocol/ext-apps` v0.1.0 has no `registerAppTool`/`registerAppResource` helpers — these are added manually using `server.registerTool` + `server.registerResource` from SDK v2 with `_meta` in the return value.
- **Separate tsconfig.widgets.json**: Widget TSX files use DOM APIs and JSX, incompatible with the Worker tsconfig. A separate config covers `src/widgets/` while the main tsconfig excludes it.
- **SVG chart, no library**: The SalesChart widget draws plain SVG to stay small and pass the iframe CSP.
- **`open_order_form` tool**: A read-only tool that fetches the product list and opens the form widget. The form then sends a natural-language message so Claude calls `create_order` with structured arguments.

## Resources provisioned

| Resource | Name / ID |
|---|---|
| Cloudflare Worker | `learn-mcp-step-09` |
| D1 auth database | `learn-mcp-step-09-auth` (`438c416d-d05f-4d6c-9ce7-c18bae4e3266`) |
| KV settings | `1a49ff893dbd4b518f7feb33fc9ee7f5` |
| Hyperdrive | `b2154ca2d77c46b99bfc5edc09368ee9` |
| Neon branch | `step-09` (from `step-08`) |

## What was hard

The ext-apps SDK (v0.1.0) differs from the `build-mcp-app` skill's scaffold:
- No `/server` subpackage → register resources manually with `server.registerResource`
- `setNotificationHandler` has a Zod 3/4 mismatch → use `app.ontoolresult` setter instead
- Widget code needs its own tsconfig with `"jsx": "react"` and DOM lib (not the Worker tsconfig)
- esbuild version conflict with Vite prevented adding esbuild as a devDependency → use the already-pinned version via `node_modules/.bin/esbuild` via `build` API in the script

## Reflection

**What I learned:** MCP Apps widgets are additive — the tool's text content works in any client, and the widget is a progressive enhancement for hosts that support it. The design rule "one widget per tool" keeps things focused.

**What was hard:** Adapting the skill's Express/Node scaffold to Cloudflare Workers. The key insight is that widget HTML must be bundled at build time (not read from disk at runtime) because Workers have no `readFileSync`.

**What I will learn next on my own:** How the MCP Apps host renders the iframe — especially the sandbox attributes and CSP headers — and how `autoResize` works to match the iframe height to the content.
