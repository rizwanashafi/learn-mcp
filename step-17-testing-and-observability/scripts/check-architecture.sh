#!/usr/bin/env bash
# Architecture boundary check for step-17 (see ARCHITECTURE.md).
#
# WHAT THIS CANNOT CATCH:
#   - Semantic violations (tool calls another tool that uses the DB)
#   - Runtime secrets in logs
#   - Cross-tenant SQL leaks (covered by RLS + isolation tests)
#   - Changes to ARCHITECTURE.md itself
#
# Run from the step folder: bash scripts/check-architecture.sh
# Exit 0 = all boundaries hold. Exit 1 = at least one violation.

set -euo pipefail
PASS=0
FAIL=1
EXIT=0
SRC="src"

# ── B1: Only db.ts and tenant-router.ts import postgres ──────────────────────
echo "B1: Only db.ts and tenant-router.ts may import 'postgres'"
VIOLATIONS=$(grep -rn "from ['\"]postgres['\"]" "$SRC" \
  --include="*.ts" --include="*.tsx" \
  | grep -v "^$SRC/db\.ts:" \
  | grep -v "^$SRC/tenant-router\.ts:" || true)
if [ -n "$VIOLATIONS" ]; then
  echo "  FAIL — postgres imported outside db.ts:"
  echo "$VIOLATIONS" | sed 's/^/    /'
  EXIT=$FAIL
else
  echo "  PASS"
fi

# ── B2: Only tenant.ts builds org: prefixed keys ──────────────────────────────
echo "B2: Only tenant.ts may build 'org:' prefixed keys"
VIOLATIONS=$(grep -rn '"org:' "$SRC" \
  --include="*.ts" --include="*.tsx" \
  | grep -v "^$SRC/tenant\.ts:" || true)
if [ -n "$VIOLATIONS" ]; then
  echo "  FAIL — 'org:' literal outside tenant.ts:"
  echo "$VIOLATIONS" | sed 's/^/    /'
  EXIT=$FAIL
else
  echo "  PASS"
fi

# ── B4: No tool input schema has orgId/userId supplied by the caller ──────────
# Heuristic: check for orgId: z.string() or org_id: z.string() inside inputSchema shapes.
echo "B4: Tool input schemas must not expose orgId/userId fields to callers"
VIOLATIONS=$(grep -rn "orgId\s*:\s*z\." "$SRC/index.ts" || true)
if [ -n "$VIOLATIONS" ]; then
  echo "  FAIL — orgId found in a tool input schema:"
  echo "$VIOLATIONS" | sed 's/^/    /'
  EXIT=$FAIL
else
  echo "  PASS"
fi

# ── B5: Widgets never import postgres or db ───────────────────────────────────
echo "B5: Widgets must not import postgres or db"
if [ -d "$SRC/widgets" ]; then
  VIOLATIONS=$(grep -rn "from ['\"]postgres['\"]" "$SRC/widgets" \
    --include="*.ts" --include="*.tsx" || true)
  VIOLATIONS2=$(grep -rn "from ['\"].*db['\"]" "$SRC/widgets" \
    --include="*.ts" --include="*.tsx" || true)
  COMBINED="$VIOLATIONS$VIOLATIONS2"
  if [ -n "$COMBINED" ]; then
    echo "  FAIL — widget imports postgres or db:"
    echo "$COMBINED" | sed 's/^/    /'
    EXIT=$FAIL
  else
    echo "  PASS"
  fi
else
  echo "  SKIP — no widgets directory"
fi

# ── Summary ───────────────────────────────────────────────────────────────────
echo ""
if [ $EXIT -eq 0 ]; then
  echo "All architecture boundaries hold."
else
  echo "One or more boundaries violated — see output above."
fi
exit $EXIT
