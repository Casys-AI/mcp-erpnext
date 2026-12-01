/**
 * ERPNext Sales Tools
 *
 * MCP tools for sales operations: customers, sales orders, invoices, quotations.
 *
 * @module lib/erpnext/tools/sales
 */

import type { FrappeFilter } from "../api/types.ts";
import type { ErpNextTool } from "./types.ts";
import {
  listPageOptions,
  OFFSET_INPUT_SCHEMA,
  stablePageOrder,
} from "./doc-list-query.ts";
import { createWithDiagnostics } from "./create-diagnostics.ts";
import { DOC_META, DOCLIST_META, INVOICE_META } from "./viewer-meta.ts";
import { resolveCustomer, resolveDynamicLink } from "../api/resolve.ts";
import {
  roundedTotalFallbackWarning,
  withRoundedTotalFallback,
} from "./submit-helpers.ts";
import {
  assertModifiedMatches,
  EXPECTED_MODIFIED_NOTE,
  EXPECTED_MODIFIED_PROPERTY,
  parseExpectedModified,
  verifyBeforeCancel,
} from "./expected-modified.ts";

interface LineItemInput {
  item_code: string;
  qty: number;
  rate: number;
  warehouse?: string;
}

interface MapLineItemsOptions {
  /** Tool name for error messages, e.g. "erpnext_sales_order_create". */
  toolName: string;
  /** Copied onto every line item (Sales Order semantics). Omit otherwise. */
  defaultDeliveryDate?: string;
  /** Pass per-line warehouse through. Default true; set false for Quotation. */
  includeWarehouse?: boolean;
}

function viewerDocument(
  value: unknown,
  doctype: string,
  name?: string,
): Record<string, unknown> {
  const record = typeof value === "object" && value !== null
    ? value as Record<string, unknown>
    : {};
  return {
    ...record,
    ...(typeof record.name === "string" || !name ? {} : { name }),
    doctype,
  };
}

/**
 * Validate and shape the `items` array shared across SO / SI / Quotation
 * create tools. Centralizes the "items must be a non-empty array" and
 * "each item needs item_code, qty, rate" checks plus the optional
 * warehouse / delivery_date passthrough.
 */
function mapLineItems(
  items: unknown,
  options: MapLineItemsOptions,
): Array<Record<string, unknown>> {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error(
      `[${options.toolName}] 'items' must be a non-empty array`,
    );
  }
  return (items as LineItemInput[]).map((item) => {
    if (!item.item_code || item.qty == null || item.rate == null) {
      throw new Error(
        `[${options.toolName}] Each item must have item_code, qty, and rate`,
      );
    }
    const mapped: Record<string, unknown> = {
      item_code: item.item_code,
      qty: item.qty,
      rate: item.rate,
    };
    if (options.defaultDeliveryDate !== undefined) {
      mapped.delivery_date = options.defaultDeliveryDate;
    }
    if (options.includeWarehouse !== false && item.warehouse) {
      mapped.warehouse = item.warehouse;
    }
    return mapped;
  });
}

export const salesTools: ErpNextTool[] = [
  // ── Customers ─────────────────────────────────────────────────────────────

  {
    name: "erpnext_customer_list",
    annotations: { readOnlyHint: true },
    _meta: DOCLIST_META,
    description:
      "List ERPNext customers. Returns active customers by default. " +
      "Fields: name, customer_name, customer_group, territory, email_id, disabled.",
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 0,
          description: "Max results (default 20; 0 = all rows)",
        },
        offset: OFFSET_INPUT_SCHEMA,
        customer_group: {
          type: "string",
          description: "Filter by customer group",
        },
        territory: { type: "string", description: "Filter by territory" },
        include_disabled: {
          type: "boolean",
          description: "Include disabled customers (default false)",
        },
      },
    },
    handler: async (input, ctx) => {
      const pagination = listPageOptions("erpnext_customer_list", input, 20);
      const filters: FrappeFilter[] = [];
      if (!(input.include_disabled as boolean)) {
        filters.push(["disabled", "=", 0]);
      }
      if (input.customer_group) {
        filters.push(["customer_group", "=", input.customer_group as string]);
      }
      if (input.territory) {
        filters.push(["territory", "=", input.territory as string]);
      }

      const docs = await ctx.client.list("Customer", {
        fields: [
          "name",
          "customer_name",
          "customer_group",
          "territory",
          "email_id",
          "disabled",
        ],
        filters,
        ...pagination,
        order_by: stablePageOrder("modified desc"),
      });

      return {
        doctype: "Customer",
        count: docs.length,
        data: docs,
        _meta: DOCLIST_META,
      };
    },
  },

  {
    name: "erpnext_customer_get",
    annotations: { readOnlyHint: true },
    _meta: DOC_META,
    description:
      "Get a single ERPNext customer by name (ID). Returns all fields including contact details.",
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Customer name (ID)" },
      },
      required: ["name"],
    },
    handler: async (input, ctx) => {
      if (!input.name) {
        throw new Error("[erpnext_customer_get] 'name' is required");
      }
      const doc = await ctx.client.get("Customer", input.name as string);
      return { data: { ...doc, doctype: "Customer" } };
    },
  },

  {
    name: "erpnext_customer_create",
    description: "Create a new Customer. Requires customer_name. " +
      "Optionally set customer_group, territory, email_id.",
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        customer_name: { type: "string", description: "Full customer name" },
        customer_group: {
          type: "string",
          description: "Customer group (default: 'Commercial')",
        },
        territory: {
          type: "string",
          description: "Territory (default: 'All Territories')",
        },
        email_id: { type: "string", description: "Primary email address" },
        customer_type: {
          type: "string",
          description:
            "Customer type: Company or Individual (default: Company)",
          enum: ["Company", "Individual"],
        },
      },
      required: ["customer_name"],
    },
    handler: async (input, ctx) => {
      if (!input.customer_name) {
        throw new Error(
          "[erpnext_customer_create] 'customer_name' is required",
        );
      }

      const data: Record<string, unknown> = {
        customer_name: input.customer_name as string,
      };
      if (input.customer_group) {
        data.customer_group = input.customer_group as string;
      }
      if (input.territory) data.territory = input.territory as string;
      if (input.email_id) data.email_id = input.email_id as string;
      if (input.customer_type) {
        data.customer_type = input.customer_type as string;
      }

      const doc = await ctx.client.create("Customer", data);
      return {
        data: doc,
        message: `Customer ${doc.name} created successfully`,
      };
    },
  },

  {
    name: "erpnext_customer_update",
    description:
      "Update an existing Customer. Pass only the fields you want to change.",
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Customer name (ID)" },
        customer_name: { type: "string", description: "New customer name" },
        customer_group: { type: "string", description: "New customer group" },
        territory: { type: "string", description: "New territory" },
        email_id: { type: "string", description: "New email address" },
        disabled: {
          type: "boolean",
          description: "Set to true to disable the customer",
        },
      },
      required: ["name"],
    },
    handler: async (input, ctx) => {
      if (!input.name) {
        throw new Error("[erpnext_customer_update] 'name' is required");
      }

      const { name, ...rest } = input;
      const data: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rest)) {
        if (v !== undefined) data[k] = v;
      }

      if (Object.keys(data).length === 0) {
        throw new Error(
          "[erpnext_customer_update] At least one field to update is required",
        );
      }

      const doc = await ctx.client.update("Customer", name as string, data);
      return {
        data: doc,
        message: `Customer ${name} updated successfully`,
      };
    },
  },

  // ── Sales Orders ──────────────────────────────────────────────────────────

  {
    name: "erpnext_sales_order_list",
    annotations: { readOnlyHint: true },
    _meta: DOCLIST_META,
    description:
      "List Sales Orders. Filterable by customer, status, date range. " +
      "Fields: name, customer, transaction_date, status, grand_total, currency.",
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 0,
          description: "Max results (default 20; 0 = all rows)",
        },
        offset: OFFSET_INPUT_SCHEMA,
        customer: {
          type: "string",
          description:
            "Filter by customer ID or name (e.g. 'CUST-00001' or 'Acme Corp')",
        },
        status: {
          type: "string",
          description:
            "Filter by status (Draft, To Deliver and Bill, Completed, Cancelled, etc.)",
        },
        date_from: {
          type: "string",
          description: "Start date filter YYYY-MM-DD",
        },
        date_to: { type: "string", description: "End date filter YYYY-MM-DD" },
      },
    },
    handler: async (input, ctx) => {
      const pagination = listPageOptions("erpnext_sales_order_list", input, 20);
      const filters: FrappeFilter[] = [];
      if (input.customer) {
        filters.push([
          "customer",
          "=",
          await resolveCustomer(ctx.client, input.customer as string, {
            inputPath: "customer",
          }),
        ]);
      }
      if (input.status) {
        filters.push(["status", "=", input.status as string]);
      }
      if (input.date_from) {
        filters.push(["transaction_date", ">=", input.date_from as string]);
      }
      if (input.date_to) {
        filters.push(["transaction_date", "<=", input.date_to as string]);
      }

      const docs = await ctx.client.list("Sales Order", {
        fields: [
          "name",
          "customer",
          "transaction_date",
          "status",
          "grand_total",
          "currency",
        ],
        filters,
        ...pagination,
        order_by: stablePageOrder("modified desc"),
      });

      return {
        doctype: "Sales Order",
        count: docs.length,
        data: docs,
        _meta: DOCLIST_META,
      };
    },
  },

  {
    name: "erpnext_sales_order_get",
    annotations: { readOnlyHint: true },
    _meta: INVOICE_META,
    description:
      "Get a single Sales Order by name (e.g. SO-00001). Returns full document with line items.",
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Sales Order name (e.g. SO-00001)",
        },
      },
      required: ["name"],
    },
    handler: async (input, ctx) => {
      if (!input.name) {
        throw new Error("[erpnext_sales_order_get] 'name' is required");
      }
      const doc = await ctx.client.get("Sales Order", input.name as string);
      return { data: viewerDocument(doc, "Sales Order", input.name as string) };
    },
  },

  {
    name: "erpnext_sales_order_create",
    _meta: INVOICE_META,
    description:
      "Create a new Sales Order. Requires customer and at least one item with item_code, qty, rate. " +
      "On a fresh ERPNext instance, you may also need to set company, selling_price_list, and currency.",
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        customer: { type: "string", description: "Customer name (ID)" },
        items: {
          type: "array",
          description: "Line items: [{item_code, qty, rate, warehouse?}]",
          items: {
            type: "object",
            properties: {
              item_code: { type: "string" },
              qty: { type: "number" },
              rate: { type: "number" },
              warehouse: {
                type: "string",
                description: "Item warehouse (e.g. 'Stores - CI')",
              },
            },
            required: ["item_code", "qty", "rate"],
          },
        },
        delivery_date: {
          type: "string",
          description: "Delivery date YYYY-MM-DD (default: today + 7 days)",
        },
        company: {
          type: "string",
          description: "Company name. Required if multiple companies exist.",
        },
        selling_price_list: {
          type: "string",
          description:
            "Price list name (e.g. 'Standard Selling'). Required if no default is set.",
        },
        currency: {
          type: "string",
          description:
            "Transaction currency (e.g. 'EUR', 'USD'). Defaults to company currency.",
        },
        set_warehouse: {
          type: "string",
          description: "Default warehouse for all items (e.g. 'Stores - CI').",
        },
      },
      required: ["customer", "items"],
    },
    handler: async (input, ctx) => {
      if (!input.customer) {
        throw new Error("[erpnext_sales_order_create] 'customer' is required");
      }

      const items = mapLineItems(input.items, {
        toolName: "erpnext_sales_order_create",
        defaultDeliveryDate: input.delivery_date as string | undefined,
      });

      const data: Record<string, unknown> = {
        customer: input.customer as string,
        items,
      };
      if (input.delivery_date) {
        data.delivery_date = input.delivery_date as string;
      }
      if (input.company) data.company = input.company as string;
      if (input.selling_price_list) {
        data.selling_price_list = input.selling_price_list as string;
      }
      if (input.currency) {
        data.currency = input.currency as string;
        data.price_list_currency = input.currency as string;
        data.plc_conversion_rate = 1;
      }
      if (input.set_warehouse) {
        data.set_warehouse = input.set_warehouse as string;
      }

      const doc = await createWithDiagnostics(ctx.client, "Sales Order", data);

      return {
        data: viewerDocument(doc, "Sales Order"),
        message: `Sales Order ${doc.name} created successfully`,
        refreshRequest: {
          toolName: "erpnext_sales_order_get",
          arguments: { name: doc.name },
        },
      };
    },
  },

  {
    name: "erpnext_sales_order_update",
    description: "Update an existing Sales Order (only in Draft status). " +
      "Pass only the fields you want to change (e.g. delivery_date, items).",
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Sales Order name (e.g. SO-00001)",
        },
        delivery_date: {
          type: "string",
          description: "New delivery date YYYY-MM-DD",
        },
        items: {
          type: "array",
          description: "Replacement item list: [{item_code, qty, rate}]",
          items: {
            type: "object",
            properties: {
              item_code: { type: "string" },
              qty: { type: "number" },
              rate: { type: "number" },
            },
          },
        },
      },
      required: ["name"],
    },
    handler: async (input, ctx) => {
      if (!input.name) {
        throw new Error("[erpnext_sales_order_update] 'name' is required");
      }

      const data: Record<string, unknown> = {};
      if (input.delivery_date) {
        data.delivery_date = input.delivery_date as string;
      }
      if (input.items) data.items = input.items;

      if (Object.keys(data).length === 0) {
        throw new Error(
          "[erpnext_sales_order_update] At least one field to update is required",
        );
      }

      const doc = await ctx.client.update(
        "Sales Order",
        input.name as string,
        data,
      );
      return {
        data: doc,
        message: `Sales Order ${input.name} updated successfully`,
      };
    },
  },

  {
    name: "erpnext_sales_order_submit",
    annotations: { destructiveHint: true },
    _meta: INVOICE_META,
    description:
      "Submit a Draft Sales Order (changes status to 'To Deliver and Bill'). " +
      "Triggers stock reservation and fulfillment workflow." +
      EXPECTED_MODIFIED_NOTE,
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Sales Order name (e.g. SO-00001)",
        },
        expected_modified: EXPECTED_MODIFIED_PROPERTY,
      },
      required: ["name"],
    },
    handler: async (input, ctx) => {
      if (!input.name) {
        throw new Error("[erpnext_sales_order_submit] 'name' is required");
      }
      const expected = parseExpectedModified(
        "erpnext_sales_order_submit",
        input.expected_modified,
      );

      // Fetch fresh doc — frappe.client.submit requires `modified` for optimistic locking
      const doc = await ctx.client.get("Sales Order", input.name as string, {
        skipCache: true,
      });
      // The document compared is the document submitted: one read, so
      // ERPNext's own `modified` lock covers what follows.
      if (expected !== undefined) {
        assertModifiedMatches(
          "erpnext_sales_order_submit",
          "Sales Order",
          input.name as string,
          expected,
          doc,
        );
      }
      const docWithDoctype = { ...doc, doctype: "Sales Order" };
      const patchedDoc = withRoundedTotalFallback(docWithDoctype);
      const result = await ctx.client.callMethod("frappe.client.submit", {
        doc: patchedDoc,
      });
      ctx.client.invalidate("Sales Order", input.name as string);

      const warnings = roundedTotalFallbackWarning(docWithDoctype, patchedDoc);

      return {
        data: viewerDocument(
          result,
          "Sales Order",
          input.name as string,
        ),
        message: `Sales Order ${input.name} submitted successfully`,
        refreshRequest: {
          toolName: "erpnext_sales_order_get",
          arguments: { name: input.name },
        },
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
  },

  {
    name: "erpnext_sales_order_cancel",
    annotations: { destructiveHint: true },
    description:
      "Cancel a submitted Sales Order. Reverses stock reservation. " +
      "Only works on submitted (non-completed) Sales Orders." +
      EXPECTED_MODIFIED_NOTE,
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Sales Order name (e.g. SO-00001)",
        },
        expected_modified: EXPECTED_MODIFIED_PROPERTY,
      },
      required: ["name"],
    },
    handler: async (input, ctx) => {
      if (!input.name) {
        throw new Error("[erpnext_sales_order_cancel] 'name' is required");
      }
      const expected = parseExpectedModified(
        "erpnext_sales_order_cancel",
        input.expected_modified,
      );

      await verifyBeforeCancel(
        "erpnext_sales_order_cancel",
        ctx.client,
        "Sales Order",
        input.name as string,
        expected,
      );
      const result = await ctx.client.callMethod("frappe.client.cancel", {
        doctype: "Sales Order",
        name: input.name as string,
      });
      ctx.client.invalidate("Sales Order", input.name as string);

      return {
        data: result,
        message: `Sales Order ${input.name} cancelled successfully`,
      };
    },
  },

  // ── Sales Invoices ────────────────────────────────────────────────────────

  {
    name: "erpnext_sales_invoice_list",
    annotations: { readOnlyHint: true },
    _meta: DOCLIST_META,
    description:
      "List Sales Invoices. Filterable by customer, status, date range. " +
      "Fields: name, customer, posting_date, due_date, status, grand_total, outstanding_amount.",
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 0,
          description: "Max results (default 20; 0 = all rows)",
        },
        offset: OFFSET_INPUT_SCHEMA,
        customer: {
          type: "string",
          description:
            "Filter by customer ID or name (e.g. 'CUST-00001' or 'Acme Corp')",
        },
        status: {
          type: "string",
          description:
            "Filter by status (Draft, Unpaid, Paid, Overdue, Cancelled, etc.)",
        },
        date_from: {
          type: "string",
          description: "Start date filter YYYY-MM-DD",
        },
        date_to: { type: "string", description: "End date filter YYYY-MM-DD" },
      },
    },
    handler: async (input, ctx) => {
      const pagination = listPageOptions(
        "erpnext_sales_invoice_list",
        input,
        20,
      );
      const filters: FrappeFilter[] = [];
      if (input.customer) {
        filters.push([
          "customer",
          "=",
          await resolveCustomer(ctx.client, input.customer as string, {
            inputPath: "customer",
          }),
        ]);
      }
      if (input.status) {
        filters.push(["status", "=", input.status as string]);
      }
      if (input.date_from) {
        filters.push(["posting_date", ">=", input.date_from as string]);
      }
      if (input.date_to) {
        filters.push(["posting_date", "<=", input.date_to as string]);
      }

      const docs = await ctx.client.list("Sales Invoice", {
        fields: [
          "name",
          "customer",
          "posting_date",
          "due_date",
          "status",
          "grand_total",
          "outstanding_amount",
        ],
        filters,
        ...pagination,
        order_by: stablePageOrder("modified desc"),
      });

      return {
        doctype: "Sales Invoice",
        count: docs.length,
        data: docs,
        _meta: DOCLIST_META,
      };
    },
  },

  {
    name: "erpnext_sales_invoice_get",
    annotations: { readOnlyHint: true },
    _meta: INVOICE_META,
    description:
      "Get a single Sales Invoice by name (e.g. SINV-00001). Returns full document with line items.",
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Sales Invoice name (e.g. SINV-00001)",
        },
      },
      required: ["name"],
    },
    handler: async (input, ctx) => {
      if (!input.name) {
        throw new Error("[erpnext_sales_invoice_get] 'name' is required");
      }
      const doc = await ctx.client.get("Sales Invoice", input.name as string);
      return {
        data: viewerDocument(
          doc,
          "Sales Invoice",
          input.name as string,
        ),
        _meta: INVOICE_META,
      };
    },
  },

  {
    name: "erpnext_sales_invoice_create",
    description:
      "Create a new Sales Invoice. Requires customer and at least one item. " +
      "On a fresh ERPNext instance, you may also need to set company, selling_price_list, and currency. " +
      "To generate from a Sales Order, use erpnext_doc_update to set is_return etc.",
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        customer: { type: "string", description: "Customer name (ID)" },
        items: {
          type: "array",
          description: "Line items: [{item_code, qty, rate, warehouse?}]",
          items: {
            type: "object",
            properties: {
              item_code: { type: "string" },
              qty: { type: "number" },
              rate: { type: "number" },
              warehouse: {
                type: "string",
                description: "Item warehouse (e.g. 'Stores - CI')",
              },
            },
            required: ["item_code", "qty", "rate"],
          },
        },
        posting_date: {
          type: "string",
          description: "Invoice date YYYY-MM-DD (default: today)",
        },
        due_date: {
          type: "string",
          description: "Payment due date YYYY-MM-DD",
        },
        company: {
          type: "string",
          description: "Company name. Required if multiple companies exist.",
        },
        selling_price_list: {
          type: "string",
          description:
            "Price list name (e.g. 'Standard Selling'). Required if no default is set.",
        },
        currency: {
          type: "string",
          description:
            "Transaction currency (e.g. 'EUR', 'USD'). Defaults to company currency.",
        },
        set_warehouse: {
          type: "string",
          description: "Default warehouse for all items.",
        },
      },
      required: ["customer", "items"],
    },
    handler: async (input, ctx) => {
      if (!input.customer) {
        throw new Error(
          "[erpnext_sales_invoice_create] 'customer' is required",
        );
      }

      const items = mapLineItems(input.items, {
        toolName: "erpnext_sales_invoice_create",
      });

      const data: Record<string, unknown> = {
        customer: input.customer as string,
        items,
      };
      if (input.posting_date) data.posting_date = input.posting_date as string;
      if (input.due_date) data.due_date = input.due_date as string;
      if (input.company) data.company = input.company as string;
      if (input.selling_price_list) {
        data.selling_price_list = input.selling_price_list as string;
      }
      if (input.currency) {
        data.currency = input.currency as string;
        data.price_list_currency = input.currency as string;
        data.plc_conversion_rate = 1;
      }
      if (input.set_warehouse) {
        data.set_warehouse = input.set_warehouse as string;
      }

      const doc = await createWithDiagnostics(
        ctx.client,
        "Sales Invoice",
        data,
      );
      return {
        data: viewerDocument(doc, "Sales Invoice"),
        message: `Sales Invoice ${doc.name} created successfully`,
        _meta: INVOICE_META,
        refreshRequest: {
          toolName: "erpnext_sales_invoice_get",
          arguments: { name: doc.name },
        },
      };
    },
  },

  {
    name: "erpnext_sales_invoice_submit",
    annotations: { destructiveHint: true },
    description:
      "Submit a Draft Sales Invoice (posts it to the ledger, changes status to 'Unpaid'). " +
      "Once submitted, the invoice is visible to the customer and affects GL." +
      EXPECTED_MODIFIED_NOTE,
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Sales Invoice name (e.g. SINV-00001)",
        },
        expected_modified: EXPECTED_MODIFIED_PROPERTY,
      },
      required: ["name"],
    },
    handler: async (input, ctx) => {
      if (!input.name) {
        throw new Error("[erpnext_sales_invoice_submit] 'name' is required");
      }
      const expected = parseExpectedModified(
        "erpnext_sales_invoice_submit",
        input.expected_modified,
      );

      // Fetch fresh doc — frappe.client.submit requires `modified` for optimistic locking
      const doc = await ctx.client.get("Sales Invoice", input.name as string, {
        skipCache: true,
      });
      // The document compared is the document submitted: one read, so
      // ERPNext's own `modified` lock covers what follows.
      if (expected !== undefined) {
        assertModifiedMatches(
          "erpnext_sales_invoice_submit",
          "Sales Invoice",
          input.name as string,
          expected,
          doc,
        );
      }
      const docWithDoctype = { ...doc, doctype: "Sales Invoice" };
      const patchedDoc = withRoundedTotalFallback(docWithDoctype);
      const result = await ctx.client.callMethod("frappe.client.submit", {
        doc: patchedDoc,
      });
      ctx.client.invalidate("Sales Invoice", input.name as string);

      const warnings = roundedTotalFallbackWarning(docWithDoctype, patchedDoc);

      return {
        data: viewerDocument(
          result,
          "Sales Invoice",
          input.name as string,
        ),
        message: `Sales Invoice ${input.name} submitted successfully`,
        _meta: INVOICE_META,
        refreshRequest: {
          toolName: "erpnext_sales_invoice_get",
          arguments: { name: input.name },
        },
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
  },

  // ── Quotations ────────────────────────────────────────────────────────────

  {
    name: "erpnext_quotation_list",
    annotations: { readOnlyHint: true },
    _meta: DOCLIST_META,
    description: "List Quotations. Filterable by party_name, status. " +
      "Fields: name, party_name, transaction_date, status, grand_total.",
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 0,
          description: "Max results (default 20; 0 = all rows)",
        },
        offset: OFFSET_INPUT_SCHEMA,
        quotation_to: {
          type: "string",
          description:
            "Party type: Customer or Lead. Required when 'party_name' is set, " +
            "so the party name/ID can be resolved against the right doctype.",
          enum: ["Customer", "Lead"],
        },
        party_name: {
          type: "string",
          description:
            "Filter by party — ID or name (e.g. customer/lead name). Requires 'quotation_to'.",
        },
        status: {
          type: "string",
          description:
            "Filter by status (Draft, Open, Replied, Ordered, Lost, Cancelled)",
        },
        date_from: {
          type: "string",
          description: "Start date filter YYYY-MM-DD",
        },
        date_to: { type: "string", description: "End date filter YYYY-MM-DD" },
      },
    },
    handler: async (input, ctx) => {
      const pagination = listPageOptions("erpnext_quotation_list", input, 20);
      const filters: FrappeFilter[] = [];
      if (input.party_name) {
        if (!input.quotation_to) {
          throw new Error(
            "[erpnext_quotation_list] 'quotation_to' is required when filtering by 'party_name'",
          );
        }
        filters.push([
          "party_name",
          "=",
          await resolveDynamicLink(
            ctx.client,
            input.quotation_to as string,
            input.party_name as string,
            { inputPath: "party_name" },
          ),
        ]);
      }
      if (input.status) {
        filters.push(["status", "=", input.status as string]);
      }
      if (input.date_from) {
        filters.push(["transaction_date", ">=", input.date_from as string]);
      }
      if (input.date_to) {
        filters.push(["transaction_date", "<=", input.date_to as string]);
      }

      const docs = await ctx.client.list("Quotation", {
        fields: [
          "name",
          "party_name",
          "transaction_date",
          "status",
          "grand_total",
        ],
        filters,
        ...pagination,
        order_by: stablePageOrder("modified desc"),
      });

      return {
        doctype: "Quotation",
        count: docs.length,
        data: docs,
        _meta: DOCLIST_META,
      };
    },
  },

  {
    name: "erpnext_quotation_get",
    annotations: { readOnlyHint: true },
    _meta: INVOICE_META,
    description:
      "Get a single Quotation by name. Returns full document with line items and terms.",
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Quotation name (e.g. QTN-00001)",
        },
      },
      required: ["name"],
    },
    handler: async (input, ctx) => {
      if (!input.name) {
        throw new Error("[erpnext_quotation_get] 'name' is required");
      }
      const doc = await ctx.client.get("Quotation", input.name as string);
      return { data: viewerDocument(doc, "Quotation", input.name as string) };
    },
  },

  {
    name: "erpnext_quotation_create",
    _meta: INVOICE_META,
    description: "Create a new Quotation for a customer or lead. " +
      "Requires quotation_to (Customer or Lead), party_name, and at least one item.",
    category: "sales",
    inputSchema: {
      type: "object",
      properties: {
        quotation_to: {
          type: "string",
          description: "Party type: Customer or Lead",
          enum: ["Customer", "Lead"],
        },
        party_name: {
          type: "string",
          description: "Customer or Lead — ID or name",
        },
        items: {
          type: "array",
          description: "Line items: [{item_code, qty, rate}]",
          items: {
            type: "object",
            properties: {
              item_code: { type: "string" },
              qty: { type: "number" },
              rate: { type: "number" },
            },
            required: ["item_code", "qty", "rate"],
          },
        },
        transaction_date: {
          type: "string",
          description: "Quotation date YYYY-MM-DD (default: today)",
        },
        valid_till: {
          type: "string",
          description: "Validity date YYYY-MM-DD",
        },
        company: {
          type: "string",
          description: "Company name. Required if multiple companies exist.",
        },
        selling_price_list: {
          type: "string",
          description: "Price list name (e.g. 'Standard Selling').",
        },
        currency: {
          type: "string",
          description: "Transaction currency (e.g. 'EUR', 'USD').",
        },
      },
      required: ["quotation_to", "party_name", "items"],
    },
    handler: async (input, ctx) => {
      if (!input.quotation_to) {
        throw new Error(
          "[erpnext_quotation_create] 'quotation_to' is required",
        );
      }
      if (!input.party_name) {
        throw new Error("[erpnext_quotation_create] 'party_name' is required");
      }
      const items = mapLineItems(input.items, {
        toolName: "erpnext_quotation_create",
        includeWarehouse: false,
      });

      const data: Record<string, unknown> = {
        quotation_to: input.quotation_to as string,
        party_name: await resolveDynamicLink(
          ctx.client,
          input.quotation_to as string,
          input.party_name as string,
          { allowPartialMatch: false, inputPath: "party_name" },
        ),
        items,
      };
      if (input.transaction_date) {
        data.transaction_date = input.transaction_date as string;
      }
      if (input.valid_till) data.valid_till = input.valid_till as string;
      if (input.company) data.company = input.company as string;
      if (input.selling_price_list) {
        data.selling_price_list = input.selling_price_list as string;
      }
      if (input.currency) {
        data.currency = input.currency as string;
        data.price_list_currency = input.currency as string;
        data.plc_conversion_rate = 1;
      }

      const doc = await createWithDiagnostics(ctx.client, "Quotation", data);
      return {
        data: viewerDocument(doc, "Quotation"),
        message: `Quotation ${doc.name} created successfully`,
        refreshRequest: {
          toolName: "erpnext_quotation_get",
          arguments: { name: doc.name },
        },
      };
    },
  },
];
