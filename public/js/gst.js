// GST rules shared by the server (which decides) and the browser (live preview).
// All money is in integer paise.

export const GST_RATES = [0, 0.25, 3, 5, 18, 40];      // current slabs
export const OLD_RATES = [12, 28];                      // ended 22 Sep 2025, kept for older bills
export const B2CL_LIMIT = 100000_00;                    // inter-state B2C "large" invoice, above Rs 1 lakh

export const STATES = {
  '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra & Nagar Haveli and Daman & Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
  '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman & Nicobar Islands',
  '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory',
};

export const DOC_TYPES = {
  sale:           { title: 'Tax Invoice',     name: 'Sale invoice',     plural: 'Sale invoices',     prefix: 'INV', side: 'sale',     stock: -1, ledger: 1 },
  estimate:       { title: 'Estimate',        name: 'Estimate',         plural: 'Estimates',         prefix: 'EST', side: 'sale',     stock: 0,  ledger: 0 },
  sale_order:     { title: 'Sale Order',      name: 'Sale order',       plural: 'Sale orders',       prefix: 'SO',  side: 'sale',     stock: 0,  ledger: 0 },
  challan:        { title: 'Delivery Challan', name: 'Delivery challan', plural: 'Delivery challans', prefix: 'DC', side: 'sale',     stock: -1, ledger: 0 },
  credit_note:    { title: 'Credit Note',     name: 'Sale return',      plural: 'Sale returns',      prefix: 'CN',  side: 'sale',     stock: 1,  ledger: -1 },
  purchase:       { title: 'Purchase Bill',   name: 'Purchase bill',    plural: 'Purchase bills',    prefix: 'PUR', side: 'purchase', stock: 1,  ledger: -1 },
  purchase_order: { title: 'Purchase Order',  name: 'Purchase order',   plural: 'Purchase orders',   prefix: 'PO',  side: 'purchase', stock: 0,  ledger: 0 },
  debit_note:     { title: 'Debit Note',      name: 'Purchase return',  plural: 'Purchase returns',  prefix: 'DN',  side: 'purchase', stock: -1, ledger: 1 },
};

// What each document can be turned into.
export const CONVERTS = {
  estimate: ['sale', 'sale_order', 'challan'], sale_order: ['sale', 'challan'], challan: ['sale'],
  purchase_order: ['purchase'], sale: ['credit_note'], purchase: ['debit_note'],
};

export const round = (n) => Math.sign(n) * Math.round(Math.abs(n) + 1e-7);

const GST_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function gstinChecksum(first14) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = GST_CHARS.indexOf(first14[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return GST_CHARS[(36 - (sum % 36)) % 36];
}
export function gstinError(value) {
  const g = String(value || '').toUpperCase();
  if (!/^\d{2}[A-Z0-9]{10}[A-Z0-9]{3}$/.test(g)) return 'GSTIN must be 15 letters and digits, starting with the state code';
  if (!STATES[g.slice(0, 2)]) return `GSTIN starts with an unknown state code (${g.slice(0, 2)})`;
  if (gstinChecksum(g) !== g[14]) return 'GSTIN has a typing mistake: its last character does not match the rest';
  return '';
}

export function financialYear(date) {
  const y = +date.slice(0, 4), start = +date.slice(5, 7) >= 4 ? y : y - 1;
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}

/**
 * Work out a document.
 * lines: [{qty, rate, incl, disc_pct, gst, cess_pct}], discount: extra pre-tax discount in paise.
 * taxed=false for bills of supply. rcm=true shows tax but leaves it out of the total.
 */
export function calcDoc({ lines, discount = 0, inter = false, taxed = true, rcm = false, roundOff = true }) {
  const base = lines.map((l) => {
    const gross = round(l.qty * l.rate);
    const net = gross - round((gross * (l.disc_pct || 0)) / 100);
    const g = taxed ? l.gst || 0 : 0, c = taxed ? l.cess_pct || 0 : 0;
    if (!l.incl || g + c === 0) return { net, g, c, taxable: net };
    // Price includes tax: take the tax out so the line still adds up to the price typed.
    const div = 100 + g + c;
    const tax = inter ? round((net * g) / div) : 2 * round((net * g) / div / 2);
    return { net, g, c, taxable: net - tax - round((net * c) / div) };
  });
  const subtotal = base.reduce((s, b) => s + b.taxable, 0);
  const disc = Math.min(Math.max(0, discount), subtotal);
  let left = disc;
  const out = base.map((b, i) => {
    let share = i === base.length - 1 ? left : Math.min(left, subtotal ? round((disc * b.taxable) / subtotal) : 0);
    share = Math.min(share, b.taxable);
    left -= share;
    return { b, taxable: b.taxable - share, share };
  });
  for (const o of out) { const x = Math.min(left, o.taxable); o.taxable -= x; o.share += x; left -= x; }

  const t = { subtotal, discount: disc, taxable: 0, cgst: 0, sgst: 0, igst: 0, cess: 0 };
  const result = out.map(({ b, taxable, share }, i) => {
    const l = lines[i];
    let igst = 0, half = 0, cess = round((taxable * b.c) / 100);
    if (inter) igst = round((taxable * b.g) / 100); else half = round((taxable * b.g) / 200);
    if (l.incl && share === 0 && b.g + b.c > 0) {
      // keep the exact split chosen above
      const div = 100 + b.g + b.c;
      cess = round((b.net * b.c) / div);
      if (inter) igst = round((b.net * b.g) / div); else half = round((b.net * b.g) / div / 2);
    }
    t.taxable += taxable; t.cgst += half; t.sgst += half; t.igst += igst; t.cess += cess;
    return { taxable, cgst: half, sgst: half, igst, cess, total: taxable + (rcm ? 0 : 2 * half + igst + cess) };
  });
  const exact = t.taxable + (rcm ? 0 : t.cgst + t.sgst + t.igst + t.cess);
  const total = roundOff ? round(exact / 100) * 100 : exact;
  return { lines: result, ...t, round_off: total - exact, total };
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen',
  'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function words(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return `${TENS[Math.floor(n / 10)]} ${ONES[n % 10]}`.trim();
  for (const [v, name] of [[10000000, 'Crore'], [100000, 'Lakh'], [1000, 'Thousand'], [100, 'Hundred']])
    if (n >= v) return `${words(Math.floor(n / v))} ${name} ${words(n % v)}`.trim();
}
export function amountInWords(paise) {
  const r = Math.floor(paise / 100), p = paise % 100;
  return `Rupees ${r ? words(r) : 'Zero'}${p ? ` and ${words(p)} Paise` : ''} Only`;
}
