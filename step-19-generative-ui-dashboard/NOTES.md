# Step 19 Notes

## Live server URL

https://learn-mcp-step-19.rizwanashafi.workers.dev/mcp

## What was built

Five widgets in the library:

| Widget | URI | Tool that opens it |
|--------|-----|--------------------|
| KPI Card | `ui://widgets/kpi-card` | `show_kpi_dashboard` |
| Sales Chart | `ui://widgets/sales-chart` | `get_sales_summary` |
| Orders Table | `ui://widgets/orders-table` | `list_orders` |
| Order Form | `ui://widgets/order-form` | `open_order_form` |
| Report Viewer | `ui://widgets/report-viewer` | `get_report_result` |

## Intent-to-UI map

| User says | Model calls | Widget shown |
|-----------|------------|--------------|
| "how are we doing?" | `show_kpi_dashboard` | KPI Card |
| "show me sales by month" | `get_sales_summary(group_by=month)` | Sales Chart |
| "top customers this quarter" | `get_sales_summary(group_by=customer)` | Sales Chart |
| "list recent orders" | `list_orders` | Orders Table |
| "place a new order" | `open_order_form` | Order Form |
| "show me report results" | `get_report_result` | Report Viewer |
| "run a sales report for Q4" | `generate_sales_report` | (text, then `get_report_result`) |
| "search for Widget Pro terms" | `search_policy` | (text) |
| "what happened recently?" | `list_recent_events` | (text) |
| "show my draft order" | `view_draft` | (text) |

## Practice questions

Practice: 1 C, 2 D, 3 B, 4 D, 5 A, 6 C, 7 B, 8 D, 9 A, 10 C, 11 B, 12 D, 13 A, 14 C, 15 B

## Reflection

- What I learned: how to design a widget library that the model can compose from, and why tool descriptions must name the intents they serve, not just the data they return
- What was hard: getting the KPI query right (joining orders, order_items, and the per-order subquery in one pass) without duplicating rows
- What I will learn next on my own: how to add a sparkline trend line to the KPI card using the same SVG technique from the sales chart
