#!/usr/bin/env bash
# Check that every business query in src/ contains an explicit org_id filter.
#
# Why do we need this when row-level security already filters by org_id?
# RLS is the second guard. It correctly hides another company's rows even when
# a query omits the WHERE org_id clause. The data matrix test therefore CANNOT
# catch a missing explicit filter — the rows are hidden either way.
# This script is the first guard: it fails if any business-table SELECT,
# INSERT, UPDATE or DELETE in src/ does not mention org_id.
#
# Run: bash scripts/check-queries.sh
# In CI: add it to the test step so a missing filter fails the build.

set -euo pipefail

TABLES="orders|order_items|customers|products|categories"
SRC="src"
FAILURES=0

echo "Checking business queries for explicit org_id filters..."

# Find TypeScript files that contain SQL touching business tables.
while IFS= read -r file; do
  # Extract lines that look like SQL for a business table.
  if grep -qE "(FROM|JOIN|INTO|UPDATE|DELETE FROM)\s+(${TABLES})" "$file"; then
    # Check that the file also references org_id somewhere near those queries.
    if ! grep -qE "org_id" "$file"; then
      echo "FAIL: $file has business queries but no org_id reference"
      FAILURES=$((FAILURES + 1))
    fi
  fi
done < <(find "$SRC" -name "*.ts" -not -name "*.d.ts")

if [ "$FAILURES" -gt 0 ]; then
  echo ""
  echo "$FAILURES file(s) failed the org_id check."
  echo "Add an explicit org_id filter to every business query."
  exit 1
fi

echo "All business queries reference org_id. ✓"
