/**
 * Documentation scenario for the README captures: a small machine shop that
 * sells machined parts. It feeds the repository's fake ERPNext (scripts/bench)
 * so `scripts/record-doc-fixtures.ts` can run the real server against it and
 * record the tool results in docs/fixtures/.
 *
 * Everything is deterministic: fixed dates, no randomness, no clock. The data
 * is synthetic and says so in docs/README.md; it is the input of the recorded
 * fixtures, committed next to them.
 */
import type { Clock, Doc } from "./bench/seed.ts";

export const DOC_SEED_DATE = "2026-06-15";
export const DOC_COMPANY = "Kestrel Precision";
const CURRENCY = "EUR";
const OWNER = "planner@kestrel.example";
const TAX_RATE = 0.2;

const r2 = (n: number) => Math.round(n * 100) / 100;

export const DOC_ITEMS: Record<string, { name: string; rate: number }> = {
  "BRKT-AL-40": { name: "Aluminium bracket 40 mm", rate: 18.5 },
  "HSNK-60": { name: "Heat sink 60 mm", rate: 24 },
  "PLATE-6": { name: "Mounting plate 6 mm", rate: 42 },
  "BOLT-M6-KIT": { name: "Stainless M6 bolt kit", rate: 9.8 },
  "ENCL-AN": { name: "Anodised enclosure", rate: 96 },
  "SHAFT-12": { name: "Ground shaft 12 mm", rate: 31.5 },
  // Stock-only items: not used by the invoice and order lines below.
  "FLANGE-80": { name: "Steel flange 80 mm", rate: 27 },
  "GEAR-24T": { name: "Spur gear 24 teeth", rate: 38 },
  "COVER-AL": { name: "Aluminium cover plate", rate: 14.2 },
};

export const DOC_CUSTOMERS = [
  "Meridian Robotics",
  "Halden Instruments",
  "Brightwater Energy",
  "Ostrava Tooling",
  "Lumen Optics",
  "Cobalt Automation",
  "Fjord Marine Systems",
  "Alder Medical Devices",
] as const;

type Lines = Array<[string, number]>;

function childRows(parent: string, parentType: string, codes: Lines) {
  return codes.map(([code, qty], i) => {
    const item = DOC_ITEMS[code];
    return {
      doctype: `${parentType} Item`,
      name: `${parent}-row${i + 1}`,
      parent,
      parenttype: parentType,
      parentfield: "items",
      idx: i + 1,
      item_code: code,
      item_name: item.name,
      qty,
      rate: item.rate,
      amount: r2(qty * item.rate),
      uom: "Nos",
      warehouse: "Stores - KP",
    };
  });
}

/** Every document of the documentation scenario, in a stable order. */
export function buildDocSeed(_seedDate: string, clock: Clock): Doc[] {
  const docs: Doc[] = [];
  const add = (doc: Record<string, unknown> & { name: string }) =>
    docs.push(doc as Doc);
  const base = (doctype: string, name: string) => {
    const stamp = clock.stamp();
    return {
      doctype,
      name,
      owner: OWNER,
      creation: stamp,
      modified: stamp,
      modified_by: OWNER,
    };
  };

  DOC_CUSTOMERS.forEach((customer, i) => {
    add({
      ...base("Customer", customer),
      customer_name: customer,
      customer_group: "Commercial",
      territory: i % 2 === 0 ? "Germany" : "France",
      customer_type: "Company",
      default_currency: CURRENCY,
      disabled: 0,
      docstatus: 0,
    });
  });

  for (const [code, item] of Object.entries(DOC_ITEMS)) {
    add({
      ...base("Item", code),
      item_code: code,
      item_name: item.name,
      item_group: "Machined parts",
      stock_uom: "Nos",
      standard_rate: item.rate,
      docstatus: 0,
    });
  }

  // ── Sales Invoices ────────────────────────────────────────────────────────
  const invoice = (
    n: number,
    customer: string,
    posting: string,
    due: string,
    status: "Paid" | "Unpaid" | "Overdue",
    codes: Lines,
  ) => {
    const name = `ACC-SINV-2026-${String(n).padStart(5, "0")}`;
    const items = childRows(name, "Sales Invoice", codes);
    const net = r2(items.reduce((sum, row) => sum + row.amount, 0));
    const taxes = r2(net * TAX_RATE);
    const total = r2(net + taxes);
    add({
      ...base("Sales Invoice", name),
      docstatus: 1,
      status,
      customer,
      customer_name: customer,
      company: DOC_COMPANY,
      posting_date: posting,
      due_date: due,
      currency: CURRENCY,
      party_account_currency: CURRENCY,
      net_total: net,
      total,
      total_taxes_and_charges: taxes,
      grand_total: total,
      rounded_total: total,
      base_grand_total: total,
      base_rounded_total: total,
      outstanding_amount: status === "Paid" ? 0 : total,
      is_return: 0,
      items,
    });
  };
  invoice(
    31,
    "Meridian Robotics",
    "2026-03-04",
    "2026-04-03",
    "Paid",
    [["ENCL-AN", 12], ["PLATE-6", 24]],
  );
  invoice(
    32,
    "Halden Instruments",
    "2026-03-19",
    "2026-04-18",
    "Paid",
    [["SHAFT-12", 40], ["BOLT-M6-KIT", 40]],
  );
  invoice(
    33,
    "Brightwater Energy",
    "2026-04-08",
    "2026-05-08",
    "Overdue",
    [["HSNK-60", 150], ["BOLT-M6-KIT", 60]],
  );
  invoice(
    34,
    "Ostrava Tooling",
    "2026-04-22",
    "2026-05-22",
    "Overdue",
    [["PLATE-6", 30], ["BRKT-AL-40", 60]],
  );
  invoice(
    35,
    "Lumen Optics",
    "2026-05-06",
    "2026-06-05",
    "Paid",
    [["ENCL-AN", 8], ["BRKT-AL-40", 80]],
  );
  invoice(
    36,
    "Cobalt Automation",
    "2026-05-27",
    "2026-06-26",
    "Unpaid",
    [["BRKT-AL-40", 120], ["PLATE-6", 40], ["BOLT-M6-KIT", 120], [
      "SHAFT-12",
      16,
    ]],
  );
  invoice(
    37,
    "Fjord Marine Systems",
    "2026-06-02",
    "2026-07-02",
    "Unpaid",
    [["ENCL-AN", 10], ["HSNK-60", 40]],
  );
  invoice(
    38,
    "Meridian Robotics",
    "2026-06-11",
    "2026-07-11",
    "Unpaid",
    [["SHAFT-12", 60], ["PLATE-6", 20]],
  );

  // ── Sales Orders ──────────────────────────────────────────────────────────
  const codes = Object.keys(DOC_ITEMS).slice(0, 6);
  const orderPlan: Array<[string, string]> = [
    ["Meridian Robotics", "2026-01-12"],
    ["Meridian Robotics", "2026-03-02"],
    ["Meridian Robotics", "2026-05-18"],
    ["Halden Instruments", "2026-02-09"],
    ["Halden Instruments", "2026-04-14"],
    ["Brightwater Energy", "2026-03-23"],
    ["Brightwater Energy", "2026-05-11"],
    ["Ostrava Tooling", "2026-04-06"],
    ["Lumen Optics", "2026-04-27"],
  ];
  orderPlan.forEach(([customer, date], i) => {
    const name = `SAL-ORD-2026-${String(i + 1).padStart(5, "0")}`;
    const lines: Lines = [
      [codes[i % codes.length], 3 * (20 + (i * 17) % 90)],
      [codes[(i + 2) % codes.length], 3 * (10 + (i * 11) % 60)],
    ];
    const items = childRows(name, "Sales Order", lines);
    const net = r2(items.reduce((sum, row) => sum + row.amount, 0));
    const total = r2(net * (1 + TAX_RATE));
    add({
      ...base("Sales Order", name),
      docstatus: 1,
      status: "To Deliver and Bill",
      customer,
      customer_name: customer,
      company: DOC_COMPANY,
      transaction_date: date,
      delivery_date: date,
      currency: CURRENCY,
      total: net,
      grand_total: total,
      rounded_total: total,
      per_delivered: 0,
      per_billed: 0,
      items,
    });
  });

  // ── Funnel: leads, opportunities, quotations ──────────────────────────────
  const monthOf = (i: number, count: number) =>
    `2026-0${1 + Math.floor((i * 5) / count)}-${
      String(1 + (i * 7) % 27).padStart(2, "0")
    }`;
  for (let i = 0; i < 40; i++) {
    add({
      ...base("Lead", `CRM-LEAD-2026-${String(i + 1).padStart(5, "0")}`),
      lead_name: `Lead ${i + 1}`,
      status: i % 3 === 0 ? "Open" : "Replied",
      docstatus: 0,
    });
  }
  for (let i = 0; i < 28; i++) {
    add({
      ...base("Opportunity", `CRM-OPP-2026-${String(i + 1).padStart(5, "0")}`),
      status: "Open",
      transaction_date: monthOf(i, 28),
      opportunity_amount: 4000 + ((i * 3700) % 21000),
      currency: CURRENCY,
      docstatus: 0,
    });
  }
  for (let i = 0; i < 20; i++) {
    const total = 5200 + ((i * 4100) % 17500);
    add({
      ...base("Quotation", `SAL-QTN-2026-${String(i + 1).padStart(5, "0")}`),
      status: "Open",
      docstatus: 1,
      transaction_date: monthOf(i, 20),
      grand_total: total,
      currency: CURRENCY,
    });
  }

  // ── Stock ─────────────────────────────────────────────────────────────────
  const bins: Array<[string, string, number, number]> = [
    ["BRKT-AL-40", "Stores - KP", 1840, 320],
    ["HSNK-60", "Stores - KP", 960, 190],
    ["PLATE-6", "Stores - KP", 410, 450],
    ["BOLT-M6-KIT", "Stores - KP", 2650, 400],
    ["ENCL-AN", "Finished Goods - KP", 0, 12],
    ["SHAFT-12", "Finished Goods - KP", 9, 6],
    ["FLANGE-80", "Stores - KP", 520, 80],
    ["GEAR-24T", "Stores - KP", 230, 40],
    ["COVER-AL", "Stores - KP", 1380, 150],
  ];
  for (const [code, warehouse, actual, reserved] of bins) {
    const rate = DOC_ITEMS[code].rate;
    add({
      ...base("Bin", `${code}-${warehouse}`),
      item_code: code,
      warehouse,
      actual_qty: actual,
      reserved_qty: reserved,
      projected_qty: actual - reserved,
      valuation_rate: r2(rate * 0.62),
      stock_value: r2(actual * rate * 0.62),
      docstatus: 0,
    });
  }

  // ── Tasks (kanban) ────────────────────────────────────────────────────────
  type TaskPlan = [
    string,
    string,
    string,
    string,
    number,
    string,
    string,
    number,
    number,
  ];
  const tasks: TaskPlan[] = [
    [
      "Quote the heat sink batch",
      "Open",
      "High",
      "Brightwater Energy",
      10,
      "2027-03-12",
      "lena.ortiz",
      0,
      6,
    ],
    [
      "Order 6 mm plate stock",
      "Open",
      "Medium",
      "Ostrava Tooling",
      0,
      "2027-03-19",
      "tom.becker",
      0,
      4,
    ],
    [
      "Programme the bracket fixture",
      "Working",
      "Urgent",
      "Meridian Robotics",
      55,
      "2027-03-09",
      "ana.silva",
      9,
      16,
    ],
    [
      "Anodise the enclosure run",
      "Working",
      "Medium",
      "Lumen Optics",
      30,
      "2027-03-16",
      "tom.becker",
      5,
      12,
    ],
    [
      "Inspect the ground shafts",
      "Working",
      "High",
      "Halden Instruments",
      70,
      "2027-03-10",
      "lena.ortiz",
      7,
      10,
    ],
    [
      "First-article report",
      "Pending Review",
      "Medium",
      "Cobalt Automation",
      90,
      "2027-03-08",
      "ana.silva",
      11,
      12,
    ],
    [
      "Packing list for Fjord",
      "Pending Review",
      "Low",
      "Fjord Marine Systems",
      95,
      "2027-03-11",
      "tom.becker",
      3,
      3,
    ],
    [
      "Chase the late bolt-kit payment",
      "Overdue",
      "High",
      "Brightwater Energy",
      20,
      "2026-06-05",
      "lena.ortiz",
      2,
      3,
    ],
    [
      "Re-quote the plate order",
      "Overdue",
      "Medium",
      "Ostrava Tooling",
      40,
      "2026-05-28",
      "tom.becker",
      3,
      6,
    ],
    [
      "Cancel the duplicate shaft order",
      "Cancelled",
      "Low",
      "Halden Instruments",
      0,
      "2026-06-10",
      "ana.silva",
      0,
      1,
    ],
    [
      "Deburr the M6 bolt kits",
      "Completed",
      "Low",
      "Meridian Robotics",
      100,
      "2027-02-26",
      "lena.ortiz",
      8,
      8,
    ],
    [
      "Calibrate the CMM probe",
      "Completed",
      "Medium",
      "Halden Instruments",
      100,
      "2027-02-24",
      "ana.silva",
      4,
      4,
    ],
  ];
  tasks.forEach(
    (
      [subject, status, priority, project, progress, due, who, actual, est],
      i,
    ) => {
      add({
        ...base("Task", `TASK-2026-${String(i + 1).padStart(5, "0")}`),
        subject,
        status,
        priority,
        project,
        progress,
        exp_end_date: due,
        expected_time: est,
        actual_time: actual,
        is_milestone: i === 2 ? 1 : 0,
        _assign: JSON.stringify([`${who}@kestrel.example`]),
        docstatus: 0,
      });
    },
  );

  return docs;
}
