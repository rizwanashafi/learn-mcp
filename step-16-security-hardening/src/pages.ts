// Two small pages. They hold no user data: the signed OAuth query stays in the
// address bar and is passed back to Better Auth, which verifies it.
const shell = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>body{font:16px system-ui;max-width:26rem;margin:4rem auto;padding:0 1rem}
label{display:block;margin:.8rem 0 .2rem}input{font:inherit;width:100%;padding:.5rem;box-sizing:border-box}
button{font:inherit;padding:.7rem 1rem;margin:1rem .3rem 0 0;cursor:pointer}p#msg{color:#b00}</style></head>
<body>${body}</body></html>`;

// Posts JSON, then follows the redirect Better Auth sends back (if any).
const postJson = `async function post(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (d.url) { location.href = d.url; return; }
  document.getElementById("msg").textContent = r.ok ? "Done. You can close this page." : (d.message || "Something went wrong. Please try again.");
}
const q = location.search.slice(1);
const val = (id) => document.getElementById(id).value;`;

export const signInPage = shell(
  "Sign in",
  `<h1>Sign in</h1><p>Sign in to connect your AI app to Stockroom.</p>
<label for="name">Name (only to create an account)</label><input id="name" autocomplete="name">
<label for="email">Email</label><input id="email" type="email" autocomplete="email">
<label for="password">Password (8 or more characters)</label><input id="password" type="password" autocomplete="current-password">
<button id="in">Sign in</button><button id="up">Create account</button><p id="msg"></p>
<script>${postJson}
document.getElementById("in").onclick = () => post("/api/auth/sign-in/email", { email: val("email"), password: val("password"), oauth_query: q });
document.getElementById("up").onclick = () => post("/api/auth/sign-up/email", { name: val("name") || val("email"), email: val("email"), password: val("password"), oauth_query: q });</script>`,
);

export const consentPage = shell(
  "Allow access",
  `<h1>Allow access?</h1><p id="who">An AI app wants to use your Stockroom notes.</p>
<button id="yes">Allow</button><button id="no">Deny</button><p id="msg"></p>
<script>${postJson}
const client = new URLSearchParams(q).get("client_id");
if (client) document.getElementById("who").textContent = "The app " + client + " wants to use your Stockroom notes.";
document.getElementById("yes").onclick = () => post("/api/auth/oauth2/consent", { accept: true, oauth_query: q });
document.getElementById("no").onclick = () => post("/api/auth/oauth2/consent", { accept: false, oauth_query: q });</script>`,
);
