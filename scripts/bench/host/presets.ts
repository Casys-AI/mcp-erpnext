/**
 * Programs the host page can run through the real `execute` tool, chosen with
 * `?preset=<name>`. `params` are read from the page URL (`&name=...`), with the
 * defaults below, and reach the program as `erp.params`.
 */
export interface Preset {
  description: string;
  code: string;
  params?: Record<string, string>;
}

export const PRESETS: Record<string, Preset> = {
  invoices: {
    description: "The first 20 Sales Invoices, as an interactive list",
    code: `return await erp.call("erpnext_sales_invoice_list", { limit: 20 });`,
  },
  invoice: {
    description: "One Sales Invoice (default: the draft ACC-SINV-2026-00007)",
    params: { name: "ACC-SINV-2026-00007" },
    code:
      `return await erp.call("erpnext_sales_invoice_get", { name: erp.params.name });`,
  },
  board: {
    description:
      "The invoice list next to one invoice; clicking a row opens it in the detail panel",
    params: { name: "ACC-SINV-2026-00007" },
    code: [
      `const rows = await erp.call("erpnext_sales_invoice_list", { limit: 20 });`,
      `const invoice = await erp.call("erpnext_sales_invoice_get", { name: erp.params.name });`,
      `erp.panel(rows, "Invoices");`,
      `erp.panel(invoice, "Invoice details");`,
      `erp.sync({ from: rows, event: "invoice.selected", to: invoice, action: "invoice.focus" });`,
      `return { invoice: erp.params.name };`,
    ].join("\n"),
  },
};
