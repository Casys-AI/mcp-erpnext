/**
 * Deterministic seed data for the fake ERPNext. Every date derives from an
 * explicit seed date and every `modified` from a logical clock, so two runs
 * with the same seed date hold identical documents.
 */

export type Doc = Record<string, unknown> & { name: string; doctype: string };

export const DEFAULT_SEED_DATE = "2026-06-15";
export const COMPANY = "Demo Company (fake)";
export const CURRENCY = "EUR";
/** The only credentials the fake accepts; they are made up and unrelated to any ERP. */
export const FAKE_API_KEY = "benchkey-0000";
export const FAKE_API_SECRET = "benchsecret-0000";

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

export function isoDate(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${
    pad(date.getUTCDate())
  }`;
}

/** Parse `YYYY-MM-DD` as a UTC date; `undefined` for anything else. */
export function parseSeedDate(value: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || isoDate(date) !== value
    ? undefined
    : date;
}

/**
 * Frappe-style `modified`: seed date, 09:00:00, plus one logical tick per
 * stamp. Strictly increasing; restarts at the same value after a reset.
 */
export function createClock(seedDate: string) {
  let tick = 0;
  return {
    stamp(): string {
      tick++;
      const seconds = 9 * 3600 + Math.floor(tick / 1000);
      return `${seedDate} ${pad(Math.floor(seconds / 3600) % 24)}:${
        pad(Math.floor(seconds / 60) % 60)
      }:${pad(seconds % 60)}.${pad(tick % 1000, 6)}`;
    },
    reset() {
      tick = 0;
    },
  };
}
export type Clock = ReturnType<typeof createClock>;

function dates(seedDate: string) {
  const seed = parseSeedDate(seedDate)!;
  const at = (build: (d: Date) => void) => {
    const d = new Date(seed);
    build(d);
    return isoDate(d);
  };
  return {
    offset: (days: number) => at((d) => d.setUTCDate(d.getUTCDate() + days)),
    /** A day of the seed month, `back` days before the seed date but never before the 1st. */
    thisMonth: (back: number) =>
      at((d) => d.setUTCDate(Math.max(1, d.getUTCDate() - back))),
    monthsAgo: (months: number, day = 10) =>
      at((d) => {
        d.setUTCDate(1);
        d.setUTCMonth(d.getUTCMonth() - months);
        d.setUTCDate(day);
      }),
  };
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const ITEMS: Record<string, [string, number]> = {
  "DEMO-CHAIR": ["Ergonomic chair", 189],
  "DEMO-DESK": ["Standing desk", 459],
  "DEMO-LAMP": ["Desk lamp", 39.9],
  "DEMO-SCREEN": ["27 inch monitor", 279],
  "DEMO-SERVICE": ["Installation service", 120],
};
type Lines = Array<[string, number]>;

function lines(parent: string, parentType: string, codes: Lines) {
  return codes.map(([code, qty], i) => {
    const [item_name, rate] = ITEMS[code];
    return {
      doctype: `${parentType} Item`,
      name: `${parent}-row${i + 1}`,
      parent,
      parenttype: parentType,
      parentfield: "items",
      idx: i + 1,
      item_code: code,
      item_name,
      qty,
      rate,
      amount: r2(qty * rate),
      uom: "Nos",
      warehouse: "Stores - DC",
    };
  });
}

/** Every document of the seed, in a stable order. */
export function buildSeed(seedDate: string, clock: Clock): Doc[] {
  const d = dates(seedDate);
  const docs: Doc[] = [];
  const add = (doc: Record<string, unknown> & { name: string }) =>
    docs.push(doc as Doc);

  const customers: Array<[string, string, string, string]> = [
    [
      "Northwind Demo Traders",
      "Commercial",
      "France",
      "contact@northwind.example.test",
    ],
    [
      "Blue Harbor Fake Studio",
      "Commercial",
      "Germany",
      "hello@blueharbor.example.test",
    ],
    [
      "Maple Leaf Imaginary Co",
      "Individual",
      "Canada",
      "accounts@mapleleaf.example.test",
    ],
    [
      "Sakura Pretend Labs",
      "Commercial",
      "Japan",
      "office@sakura.example.test",
    ],
    [
      "Cedar Make-Believe SARL",
      "Government",
      "France",
      "compta@cedar.example.test",
    ],
  ];
  customers.forEach(
    ([customer_name, customer_group, territory, email_id], i) => {
      const stamp = clock.stamp();
      add({
        doctype: "Customer",
        name: customer_name,
        customer_name,
        customer_group,
        territory,
        email_id,
        customer_type: customer_group === "Individual"
          ? "Individual"
          : "Company",
        default_currency: CURRENCY,
        disabled: 0,
        owner: "demo@example.test",
        creation: stamp,
        modified: stamp,
        docstatus: 0,
        idx: i + 1,
      });
    },
  );
  const [nw, bh, ml, sk, cd] = customers.map((c) => c[0]);

  const invoice = (
    name: string,
    customer: string,
    posting: string,
    due: string,
    docstatus: 0 | 1 | 2,
    paid: boolean,
    codes: Lines,
  ) => {
    const items = lines(name, "Sales Invoice", codes);
    const total = r2(items.reduce((sum, l) => sum + l.amount, 0));
    let status = "Draft";
    let outstanding = total;
    if (docstatus === 1) {
      if (paid) {
        status = "Paid";
        outstanding = 0;
      } else status = due < seedDate ? "Overdue" : "Unpaid";
    } else if (docstatus === 2) {
      status = "Cancelled";
      outstanding = 0;
    }
    const stamp = clock.stamp();
    add({
      doctype: "Sales Invoice",
      name,
      owner: "demo@example.test",
      creation: stamp,
      modified: stamp,
      modified_by: "demo@example.test",
      docstatus,
      status,
      customer,
      customer_name: customer,
      company: COMPANY,
      posting_date: posting,
      due_date: due,
      currency: CURRENCY,
      party_account_currency: CURRENCY,
      total,
      grand_total: total,
      rounded_total: total,
      base_grand_total: total,
      base_rounded_total: total,
      outstanding_amount: outstanding,
      is_return: 0,
      items,
    });
  };
  invoice("ACC-SINV-2026-00001", nw, d.monthsAgo(5), d.monthsAgo(4), 1, true, [[
    "DEMO-DESK",
    2,
  ]]);
  invoice("ACC-SINV-2026-00002", bh, d.monthsAgo(4), d.monthsAgo(3), 1, true, [[
    "DEMO-SCREEN",
    3,
  ], ["DEMO-SERVICE", 1]]);
  invoice("ACC-SINV-2026-00003", ml, d.monthsAgo(3), d.monthsAgo(2), 1, false, [
    ["DEMO-CHAIR", 4],
  ]);
  invoice("ACC-SINV-2026-00004", sk, d.monthsAgo(2), d.monthsAgo(1), 1, false, [
    ["DEMO-LAMP", 10],
    ["DEMO-SERVICE", 2],
  ]);
  invoice("ACC-SINV-2026-00005", nw, d.monthsAgo(1), d.thisMonth(0), 1, true, [[
    "DEMO-CHAIR",
    6,
  ]]);
  invoice("ACC-SINV-2026-00006", cd, d.thisMonth(6), d.offset(14), 1, false, [[
    "DEMO-DESK",
    1,
  ], ["DEMO-SCREEN", 2]]);
  // Drafts: the ones to submit.
  invoice("ACC-SINV-2026-00007", bh, d.thisMonth(3), d.offset(30), 0, false, [[
    "DEMO-LAMP",
    5,
  ]]);
  invoice("ACC-SINV-2026-00008", ml, d.thisMonth(2), d.offset(30), 0, false, [[
    "DEMO-CHAIR",
    2,
  ], ["DEMO-SERVICE", 1]]);
  invoice("ACC-SINV-2026-00009", sk, d.thisMonth(1), d.offset(30), 0, false, [[
    "DEMO-SCREEN",
    4,
  ]]);
  invoice(
    "ACC-SINV-2026-00010",
    cd,
    d.monthsAgo(1, 20),
    d.monthsAgo(0, 1),
    2,
    false,
    [["DEMO-LAMP", 3]],
  );

  const order = (
    name: string,
    customer: string,
    date: string,
    delivery: string,
    docstatus: 0 | 1 | 2,
    codes: Lines,
  ) => {
    const items = lines(name, "Sales Order", codes);
    const total = r2(items.reduce((sum, l) => sum + l.amount, 0));
    const stamp = clock.stamp();
    add({
      doctype: "Sales Order",
      name,
      owner: "demo@example.test",
      creation: stamp,
      modified: stamp,
      modified_by: "demo@example.test",
      docstatus,
      status: docstatus === 0
        ? "Draft"
        : docstatus === 2
        ? "Cancelled"
        : "To Deliver and Bill",
      customer,
      customer_name: customer,
      company: COMPANY,
      transaction_date: date,
      delivery_date: delivery,
      currency: CURRENCY,
      total,
      grand_total: total,
      rounded_total: total,
      base_grand_total: total,
      base_rounded_total: total,
      per_delivered: 0,
      per_billed: 0,
      items,
    });
  };
  order("SAL-ORD-2026-00001", nw, d.monthsAgo(5), d.monthsAgo(4), 1, [[
    "DEMO-DESK",
    2,
  ]]);
  order("SAL-ORD-2026-00002", bh, d.monthsAgo(3), d.monthsAgo(2), 1, [[
    "DEMO-SCREEN",
    3,
  ]]);
  order("SAL-ORD-2026-00007", sk, d.monthsAgo(4), d.monthsAgo(3), 1, [[
    "DEMO-LAMP",
    12,
  ]]);
  order("SAL-ORD-2026-00008", cd, d.monthsAgo(2), d.monthsAgo(1), 1, [[
    "DEMO-CHAIR",
    3,
  ], ["DEMO-SERVICE", 1]]);
  order("SAL-ORD-2026-00003", ml, d.monthsAgo(1), d.thisMonth(0), 1, [[
    "DEMO-CHAIR",
    4,
  ], ["DEMO-LAMP", 2]]);
  order("SAL-ORD-2026-00004", sk, d.thisMonth(5), d.offset(10), 1, [[
    "DEMO-DESK",
    3,
  ]]);
  order("SAL-ORD-2026-00005", cd, d.thisMonth(2), d.offset(20), 0, [[
    "DEMO-SCREEN",
    6,
  ], ["DEMO-SERVICE", 2]]);
  order("SAL-ORD-2026-00006", nw, d.thisMonth(1), d.offset(25), 0, [[
    "DEMO-CHAIR",
    8,
  ]]);

  const tasks: Array<[string, string, string, string, number]> = [
    ["Prepare the demo room", "Open", "High", d.offset(3), 0],
    ["Install the standing desks", "Working", "Medium", d.offset(5), 40],
    ["Review the quotation", "Pending Review", "Low", d.offset(7), 80],
    ["Send the late-payment reminder", "Overdue", "High", d.offset(-4), 20],
    ["Archive the 2025 invoices", "Completed", "Low", d.offset(-10), 100],
  ];
  tasks.forEach(([subject, status, priority, due, progress], i) => {
    const stamp = clock.stamp();
    add({
      doctype: "Task",
      name: `TASK-2026-${String(i + 1).padStart(5, "0")}`,
      subject,
      status,
      priority,
      exp_end_date: due,
      progress,
      project: null,
      owner: "demo@example.test",
      creation: stamp,
      modified: stamp,
      modified_by: "demo@example.test",
      docstatus: 0,
    });
  });

  return docs;
}
