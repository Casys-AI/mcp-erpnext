/**
 * The tools each viewer accepts to re-read the data on screen (view ADR 0007):
 * a refresh request naming any other tool is refused.
 *
 * A list holds the read-only, model-visible server tools that declare the viewer,
 * plus the read-back targets named by the results of that viewer's tools.
 * `viewer-refresh-tools_test.ts` derives the same sets from the server and fails
 * when they differ.
 */

export const INVOICE_REFRESH_TOOLS: readonly string[] = [
  "erpnext_quotation_get",
  "erpnext_sales_invoice_get",
  "erpnext_sales_order_get",
];

export const DOC_REFRESH_TOOLS: readonly string[] = [
  "erpnext_asset_get",
  "erpnext_asset_maintenance_get",
  "erpnext_asset_movement_get",
  "erpnext_bom_get",
  "erpnext_contact_get",
  "erpnext_customer_get",
  "erpnext_delivery_note_get",
  "erpnext_doc_get",
  "erpnext_employee_get",
  "erpnext_item_get",
  "erpnext_job_card_get",
  "erpnext_journal_entry_get",
  "erpnext_lead_get",
  "erpnext_leave_application_get",
  "erpnext_opportunity_get",
  "erpnext_payment_entry_get",
  "erpnext_project_get",
  "erpnext_purchase_invoice_get",
  "erpnext_purchase_order_get",
  "erpnext_purchase_receipt_get",
  "erpnext_salary_slip_get",
  "erpnext_shipment_get",
  "erpnext_stock_entry_get",
  "erpnext_supplier_get",
  "erpnext_task_get",
  "erpnext_timesheet_get",
  "erpnext_work_order_get",
];

export const DOCLIST_REFRESH_TOOLS: readonly string[] = [
  "erpnext_account_list",
  "erpnext_asset_category_list",
  "erpnext_asset_list",
  "erpnext_asset_maintenance_list",
  "erpnext_asset_movement_list",
  "erpnext_attendance_list",
  "erpnext_bom_list",
  "erpnext_campaign_list",
  "erpnext_company_list",
  "erpnext_contact_list",
  "erpnext_customer_list",
  "erpnext_delivery_note_list",
  "erpnext_doc_list",
  "erpnext_employee_list",
  "erpnext_expense_claim_list",
  "erpnext_item_list",
  "erpnext_job_card_list",
  "erpnext_journal_entry_list",
  "erpnext_lead_list",
  "erpnext_leave_application_list",
  "erpnext_leave_balance",
  "erpnext_opportunity_list",
  "erpnext_payment_entry_list",
  "erpnext_payroll_entry_list",
  "erpnext_project_list",
  "erpnext_purchase_invoice_list",
  "erpnext_purchase_order_list",
  "erpnext_purchase_receipt_list",
  "erpnext_quotation_list",
  "erpnext_salary_slip_list",
  "erpnext_sales_invoice_list",
  "erpnext_sales_order_list",
  "erpnext_shipment_list",
  "erpnext_stock_entry_list",
  "erpnext_supplier_list",
  "erpnext_supplier_quotation_list",
  "erpnext_task_list",
  "erpnext_timesheet_list",
  "erpnext_user_list",
  "erpnext_warehouse_list",
  "erpnext_work_order_list",
];

export const STOCK_REFRESH_TOOLS: readonly string[] = [
  "erpnext_stock_balance",
];

export const CHART_REFRESH_TOOLS: readonly string[] = [
  "erpnext_ar_aging",
  "erpnext_gross_profit",
  "erpnext_order_breakdown",
  "erpnext_price_vs_qty",
  "erpnext_product_radar",
  "erpnext_profit_loss",
  "erpnext_revenue_trend",
  "erpnext_revenue_vs_orders",
  "erpnext_sales_chart",
  "erpnext_stock_chart",
  "erpnext_stock_treemap",
];

export const KPI_REFRESH_TOOLS: readonly string[] = [
  "erpnext_kpi_gross_margin",
  "erpnext_kpi_orders",
  "erpnext_kpi_outstanding",
  "erpnext_kpi_overdue",
  "erpnext_kpi_revenue",
];

export const FUNNEL_REFRESH_TOOLS: readonly string[] = [
  "erpnext_sales_funnel",
];

export const KANBAN_REFRESH_TOOLS: readonly string[] = [
  "erpnext_kanban_get_board",
];
