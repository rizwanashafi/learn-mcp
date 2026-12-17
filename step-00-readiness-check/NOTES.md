# Step 00 — Readiness Check

## Environment

| Tool | Version / Status |
|---|---|
| Operating System | Windows |
| Git | 2.47.1.windows.1 |
| Node.js | v26.15.0 — Update required |
| npm | 10.9.2 |
| Wrangler | 4.172.1 (via npx) |
| Repository | `rizwanashafi/learn-mcp` |
| Working branch | `main` |

## Readiness Checks

| # | Skill | Result | Notes |
|---|---|---|---|
| 1 | Git & GitHub | Pending | Fork and clone are set up. GitHub Desktop commit, tag and push still need practical verification. |
| 2 | Terminal | Pending | Basic terminal commands and Wrangler tested. Node.js must be updated to 24.22.1 or later. Environment variable persistence test needs verification. |
| 3 | TypeScript | Passed | Understood Zod validation, positive integer checks, async/await, fetch, HTTP error handling and response parsing. |
| 4 | HTTP & JSON | Passed | Tested GitHub API using curl. Received `200 OK`, JSON content type and `default_branch: main`. Understood 404 and 401 status codes. |
| 5 | SQL Basics | Passed | Understood SELECT, WHERE, JOIN, GROUP BY, SUM, Primary Key and Foreign Key. Correctly identified the query result as Karachi Foods — 500. |
| 6 | Secrets | Passed | Understood `.gitignore`, `.dev.vars`, production secrets and why leaked API keys must be revoked and rotated. |
| 7 | Claude Project | Pending verification | Understood the project workflow, plan-first approach, reviewing changes and avoiding automatic commits/pushes. Project setup and deployment-model verification remain to be checked. |

## Important Commands

### Version checks

```powershell
node --version
npm --version
git --version
npx wrangler --version
```

### Environment variable in PowerShell

```powershell
$env:STOCKROOM_ENV = "dev"
echo $env:STOCKROOM_ENV
```

This variable is session-specific. A new terminal session will not automatically inherit it.

### GitHub API test

```powershell
curl.exe -i https://api.github.com/repos/panaversity/learn-mcp
```

Expected successful response: `200 OK`.

### Secrets

Development secrets should be stored in `.dev.vars`, which must be excluded through `.gitignore`.

Production secrets should be configured securely using:

```bash
npx wrangler secret put NEON_URL
```

Never commit API keys or credentials to GitHub.

## Reflection

**What did I learn?**

I learned the basics of TypeScript validation, HTTP responses, SQL queries, environment variables and secret management.

**What was difficult, and how did I overcome it?**

Understanding TypeScript validation and terminal commands was challenging initially. I worked through the examples step by step and tested my understanding with questions.

**What do I want to learn next?**

I want to learn how to build, test and deploy a secure remote MCP server and understand how MCP Apps work.

## Remaining Tasks

- [ ] Update Node.js to version 24.22.1 or later.
- [ ] Verify the terminal and environment variable tests.
- [ ] Complete GitHub Desktop commit, tag and push.
- [ ] Verify Claude Project setup and its instructions.
- [ ] Review this file and update pending results after completing the practical checks.
- [ ] Commit with summary: `step-00: readiness check`
- [ ] Create tag: `step-00-done`
- [ ] Push to my GitHub fork.
