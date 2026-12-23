# Step 18 Notes

## Live server URL

https://learn-mcp-step-18.rizwanashafi.workers.dev/mcp

## Practice questions

Practice: 1 C, 2 A, 3 B, 4 C, 5 B, 6 A, 7 D, 8 C, 9 D, 10 A, 11 A, 12 B, 13 D, 14 B, 15 D

**1.** A team deploys straight to production from a laptop with `wrangler deploy`. A broken release reaches every client. Which pipeline change prevents this?

- A. Deploy at a quiet time of day, so fewer customers meet a broken release
- B. Ask a second developer to watch the logs for ten minutes after every deploy
- **C. Deploy from CI only after the checks pass, to staging first, then production ✓**
- D. Deploy from the laptop, but run the tests locally just before each deploy

**2.** A learner tells a thread: "Remember that my Neon project is in the Singapore region and staging uses the branch `step-18-staging`." A week later, a new cloud thread needs those facts. Where does it find them?

- **A. In project memory, whose `MEMORY.md` index each new cloud thread reads at the start ✓**
- B. In the old thread's own notes, which stay with that thread and aren't shared
- C. In the repo's `CLAUDE.md`, which the thread edited and then committed on its own
- D. In the old thread's transcript, which every new thread reads in full when it starts

**3.** A new release breaks `create_order` for half of users. What is the fastest safe response?

- A. Write a hotfix and send it through the full pipeline before anything else
- **B. Roll back to the previous version, then fix the bug through the pipeline ✓**
- C. Disable the `create_order` tool for everyone until the bug is found
- D. Deploy the last commit again with a cache purge, in case a stale build was served

**4.** The server works in Claude. In ChatGPT, one widget shows no data and a tool is never chosen. What does this tell the team?

- A. ChatGPT needs its own server build, kept on a separate branch for its users
- B. ChatGPT caches tool lists, so reconnecting the app will fix both problems
- **C. Each AI app must be tested separately, with a written test plan for each ✓**
- D. The tool's annotations are wrong, since annotations decide what ChatGPT calls

**5.** A teammate stores the Stripe secret key as a plain variable in `wrangler.jsonc`, separate for staging and production. What should change?

- A. Nothing, because the file has separate sections for each environment
- **B. Store it as a Wrangler secret per environment, not in a committed file ✓**
- C. Store it in the source code, behind an `if` statement for each environment
- D. Store it in KV, so it can be changed without redeploying the server

**6.** A new release changes `list_orders` from returning `customer` to `customer_name`. A client's saved prompts start failing. What release practice would have helped?

- **A. Keep the old field for a while, and announce the change ✓**
- B. Bump the server version, so clients see a release
- C. Rename the field back after users complain, and keep both names forever
- D. Update the tool description, so the model uses the new name

**7.** After each release, the team watches the error rate and tool-call durations for an hour. What is this for?

- A. To tune the autoscaling limits for the new release
- B. To set the alert thresholds for the next release
- C. To find the slowest tool so it can be optimised in the next sprint
- **D. To decide early whether to roll back the release ✓**

**8.** A custom domain is added for production. A client still sends tokens issued for the old `workers.dev` URL. What happens, and what does the team need to do?

- A. Nothing; tokens work on any URL that reaches the same Worker
- B. The server must accept both audiences forever, so old tokens keep working
- **C. Clients reconnect, because the token audience changed with the URL ✓**
- D. The server must issue new tokens itself and push them to each connected client

**9.** A staging deploy runs the eval set through the Claude API's MCP connector. The API key used is the team lead's personal admin key. What should the team use instead?

- A. The lead's key, stored as an encrypted CI secret and rotated each month
- B. A shared team admin key, kept in the company's password manager vault
- C. A key in a git-ignored `.env` file, which the CI job reads at build time
- **D. A key scoped to the eval workspace, stored as a CI secret and rotated ✓**

**10.** A team's release checklist for deploying and testing the server should be used the same way by every developer in Claude Code, and updated through review. Where should it live?

- **A. As a skill in the repository's `.claude/skills/` folder, reviewed like any other change ✓**
- B. In each developer's `~/.claude/skills/` folder, synced from a team template
- C. In a wiki page the team links from `CLAUDE.md`, edited by whoever releases
- D. In a hook that prints the checklist whenever a session in this repository starts

**11.** Staging and production share one KV namespace and one Neon branch. A staging test overwrote production settings. What should change?

- **A. Wrangler environments, each with its own bindings and secrets, pointing at its own Neon branch ✓**
- B. Prefix every staging key with `staging:`, so both environments can keep sharing the same namespace
- C. Run the staging tests only at night, when production has few users and little of its data changes
- D. Deploy staging to a second Cloudflare account, and copy production's resource IDs into it

**12.** A team wants a new version to reach 10 percent of requests first, then everyone if it behaves. What does Cloudflare offer?

- A. Deploy to a second Worker with a different name and ask 10 percent of users to switch connectors
- **B. Upload the new version, deploy it gradually beside the old one, then raise it or roll back ✓**
- C. Deploy to everyone and turn on the new code for 10 percent of users with a flag in Workers KV
- D. Deploy at night, when about 10 percent of users are active, and check the logs in the morning

**13.** What should the manual cross-client test plan record for each release?

- A. A single run in Claude, as the other clients use the same model and will choose the same tools
- B. Only the prompts that failed in the last release, so that the plan stays short and quick to run
- C. A note that the automated eval passed, as it already runs the prompts against the server
- **D. The same prompts in claude.ai, Claude Desktop and ChatGPT, with the tool, the widget and screenshots ✓**

**14.** Right after a production deploy, what quick check shows the server really works?

- A. Opening the Worker's URL in a browser and checking that the page doesn't return a 500 error
- **B. A smoke test on production's `/mcp`: list tools, then make one read call as a test user ✓**
- C. Checking that `wrangler deploy` printed a success message and a new version ID at the end
- D. Waiting for a user to report a problem, as real use is the best test of production

**15.** A release needs a new `customer_email` column. The team deploys the code first, and it fails until the migration runs. What order is safer?

- A. Deploy the code and the migration at the same moment, so neither runs for long without the other
- B. Deploy the code first, but catch the database error in each tool until the column exists
- C. Stop the Worker, run the migration, then deploy the code and start the Worker up again afterwards
- **D. Run a backward-compatible migration first, deploy the code, then remove old parts later ✓**

## Reflection

- What I learned: how to set up separate environments, CI/CD pipelines, and safe rollbacks for a production MCP server across Claude.ai and ChatGPT
- What was hard: the Hyperdrive 10-config limit and getting the step-18 Neon branch wired up correctly
- What I will learn next on my own: Cloudflare's gradual deployment (versions) feature and how to set alert thresholds in Workers Analytics
