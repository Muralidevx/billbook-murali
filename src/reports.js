// Every report returns { sections: [{ title, note, columns: [[key, label, type]], rows, total }] }.
// The browser draws them all with one table and exports them all with one CSV writer.
import { all, get, settings, today, AppError } from './db.js';
import { avgCost } from './docs.js';
import { STATES, DOC_TYPES, B2CL_LIMIT } from '../public/js/gst.js';

const TAX = [['taxable', 'Taxable value', 'money'], ['igst', 'IGST', 'money'], ['cgst', 'CGST', 'money'], ['sgst', 'SGST', 'money'], ['cess', 'Cess', 'money']];
const sum = (rows, k) => rows.reduce((s, r) => s + (r[k] || 0), 0);
const section = (title, columns, rows, { note = '', total = true } = {}) => {
  const t = {};
  if (total && rows.length) for (const [k, , type] of columns) if (type === 'money') t[k] = sum(rows, k);
  return { title, note, columns, rows, total: Object.keys(t).length ? t : null };
};
const pos = (c) => (c ? `${c}-${STATES[c] || ''}` : '');
const group = (rows, keyOf, seed, keys) => {
  const m = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (!m.has(k)) m.set(k, { ...seed(r), ...Object.fromEntries(keys.map((x) => [x, 0])) });
    const g = m.get(k), s = r.sign ?? 1;
    for (const x of keys) g[x] += s * (r[x] || 0);
  }
  return [...m.values()];
};
const T5 = TAX.map((t) => t[0]);
const LIVE = "d.status<>'cancelled'";

const docs = (types, f, t) => all(`SELECT d.*, x.paid, x.due FROM docs d JOIN doc_due x ON x.id=d.id WHERE d.type IN(${types.map((x) => `'${x}'`)}) AND ${LIVE} AND d.date BETWEEN ? AND ? ORDER BY d.date,d.id`, f, t);
// one row per document per GST rate
const rated = (types, f, t) => all(`SELECT d.id,d.type,d.number,d.date,d.party_name,d.party_gstin,d.pos,d.inter,d.rcm,d.total,d.tax_mode,d.ref_id,d.supplier_ref,l.gst rate,
  SUM(l.taxable) taxable,SUM(l.igst) igst,SUM(l.cgst) cgst,SUM(l.sgst) sgst,SUM(l.cess) cess
  FROM docs d JOIN doc_lines l ON l.doc_id=d.id WHERE d.type IN(${types.map((x) => `'${x}'`)}) AND ${LIVE} AND d.date BETWEEN ? AND ? GROUP BY d.id,l.gst ORDER BY d.date,d.id,l.gst`, f, t);

function register(types, ret) {
  return ({ from, to }) => {
    const sale = types[0] === 'sale';
    const cols = [['date', 'Date', 'date'], ['number', 'Number'], ...(sale ? [] : [['supplier_ref', 'Supplier bill']]), ['party_name', 'Party'], ['party_gstin', 'GSTIN'], ...TAX, ['total', 'Total', 'money']];
    const link = (r) => ({ ...r, href: `#/doc/${r.id}` });
    return [section(sale ? 'Sales' : 'Purchases', [...cols, ['due', 'Balance due', 'money']], docs(types, from, to).map(link)),
      section(sale ? 'Sale returns' : 'Purchase returns', cols, docs([ret], from, to).map(link))];
  };
}

function gstr1({ from, to }) {
  const rows = rated(['sale'], from, to).filter((r) => r.tax_mode === 'regular');
  const cn = rated(['credit_note'], from, to).filter((r) => r.tax_mode === 'regular');
  const large = (r) => !r.party_gstin && r.inter && r.total > B2CL_LIMIT;
  const fmt = (r) => ({ ...r, pos: pos(r.pos), rcm: r.rcm ? 'Y' : 'N', href: `#/doc/${r.id}` });
  const taxedRows = rows.filter((r) => r.rate > 0), taxedCn = cn.filter((r) => r.rate > 0);
  const refLarge = (r) => { const o = r.ref_id && get('SELECT party_gstin,inter,total FROM docs WHERE id=?', r.ref_id); return o && large(o); };
  const b2csRows = [...taxedRows.filter((r) => !r.party_gstin && !large(r)), ...taxedCn.filter((r) => !r.party_gstin && !refLarge(r)).map((r) => ({ ...r, sign: -1 }))];
  const inv = [['party_gstin', 'GSTIN'], ['party_name', 'Customer'], ['number', 'Number'], ['date', 'Date', 'date'], ['total', 'Invoice value', 'moneyx'], ['pos', 'Place of supply'], ['rcm', 'Reverse charge'], ['rate', 'Rate', 'pct'], ...TAX];
  const noGstin = inv.filter((c) => c[0] !== 'party_gstin' && c[0] !== 'rcm');
  const nil = [...rows, ...cn.map((r) => ({ ...r, sign: -1 }))].filter((r) => r.rate === 0);
  const hsn = (b2b) => {
    const l = all(`SELECT l.hsn,CASE WHEN l.factor<>1 THEN i.unit ELSE l.unit END unit,l.gst rate,CASE d.type WHEN 'credit_note' THEN -1 ELSE 1 END sign,l.qty*l.factor qty,l.taxable,l.igst,l.cgst,l.sgst,l.cess
      FROM doc_lines l JOIN docs d ON d.id=l.doc_id LEFT JOIN items i ON i.id=l.item_id WHERE d.type IN('sale','credit_note') AND ${LIVE} AND d.tax_mode='regular' AND d.date BETWEEN ? AND ? AND (d.party_gstin<>'')=?`, from, to, b2b);
    return group(l, (r) => `${r.hsn}|${r.unit}|${r.rate}`, (r) => ({ hsn: r.hsn || '(missing)', unit: r.unit, rate: r.rate }), ['qty', ...T5]).sort((a, b) => a.hsn.localeCompare(b.hsn));
  };
  const hsnCols = [['hsn', 'HSN / SAC'], ['unit', 'Unit'], ['qty', 'Quantity', 'qty'], ['rate', 'Rate', 'pct'], ...TAX];
  const issued = ['sale', 'credit_note', 'challan'].map((t) => {
    const r = get(`SELECT COUNT(*) n, COALESCE(SUM(status='cancelled'),0) c FROM docs WHERE type=? AND date BETWEEN ? AND ?`, t, from, to);
    const e = (o) => get(`SELECT number FROM docs WHERE type=? AND date BETWEEN ? AND ? ORDER BY fy ${o}, seq ${o} LIMIT 1`, t, from, to)?.number;
    return { doc: DOC_TYPES[t].name, first: e('ASC'), last: e('DESC'), n: r.n, c: r.c, net: r.n - r.c };
  }).filter((r) => r.n);
  return [
    section('Table 4: B2B, customers with GSTIN', inv, taxedRows.filter((r) => r.party_gstin).map(fmt)),
    section('Table 5: B2C large, other-state invoices above ₹1 lakh', noGstin, taxedRows.filter(large).map(fmt)),
    section('Table 7: B2C small, all other customers', [['pos', 'Place of supply'], ['rate', 'Rate', 'pct'], ...TAX], group(b2csRows, (r) => `${r.pos}|${r.rate}`, (r) => ({ pos: pos(r.pos), rate: r.rate }), T5), { note: 'Returns from customers without GSTIN are already subtracted.' }),
    section('Table 8: nil rated and exempt', [['kind', 'Supply'], ['taxable', 'Value', 'money']], group(nil, (r) => `${r.inter}|${!!r.party_gstin}`, (r) => ({ kind: `${r.inter ? 'Other state' : 'Same state'}, ${r.party_gstin ? 'with' : 'without'} GSTIN` }), ['taxable'])),
    section('Table 9B: credit notes, customers with GSTIN', inv, taxedCn.filter((r) => r.party_gstin).map(fmt)),
    section('Table 9B: credit notes against B2C large', noGstin, taxedCn.filter((r) => !r.party_gstin && refLarge(r)).map(fmt)),
    section('Table 12: HSN summary, B2B', hsnCols, hsn(1)),
    section('Table 12: HSN summary, B2C', hsnCols, hsn(0)),
    section('Table 13: documents issued', [['doc', 'Document'], ['first', 'From'], ['last', 'To'], ['n', 'Total', 'qty'], ['c', 'Cancelled', 'qty'], ['net', 'Net issued', 'qty']], issued, { total: false }),
  ];
}

const HEADS = ['igst', 'cgst', 'sgst', 'cess'];
/** Set input credit against output tax in the order the law asks: IGST credit first, CGST and SGST never against each other. */
export function setOff(out, itc) {
  const due = {}, cr = {}, used = {};
  for (const h of HEADS) { due[h] = Math.max(0, out[h]); cr[h] = Math.max(0, itc[h]); used[h] = 0; }
  const use = (from, to) => { const x = Math.min(cr[from], due[to]); cr[from] -= x; due[to] -= x; used[to] += x; };
  use('igst', 'igst'); use('igst', 'cgst'); use('igst', 'sgst');
  use('cgst', 'cgst'); use('cgst', 'igst'); use('sgst', 'sgst'); use('sgst', 'igst'); use('cess', 'cess');
  return { due, left: cr, used };
}
export function gst3b(from, to) {
  const sales = [...rated(['sale'], from, to), ...rated(['credit_note'], from, to).map((r) => ({ ...r, sign: -1 }))].filter((r) => r.tax_mode === 'regular');
  const buys = [...rated(['purchase'], from, to), ...rated(['debit_note'], from, to).map((r) => ({ ...r, sign: -1 }))];
  const tot = (rows) => { const o = Object.fromEntries(T5.map((k) => [k, 0])); for (const r of rows) for (const k of T5) o[k] += (r.sign ?? 1) * r[k]; return o; };
  const zero = { igst: 0, cgst: 0, sgst: 0, cess: 0 };
  const taxed = tot(sales.filter((r) => r.rate > 0 && !r.rcm)), nil = { ...tot(sales.filter((r) => r.rate === 0)), ...zero };
  const rcmOut = { ...tot(sales.filter((r) => r.rate > 0 && r.rcm)), ...zero };
  const rcm = tot(buys.filter((r) => r.rcm)), itc = tot(buys.filter((r) => !r.rcm && r.party_gstin));
  const noGstin = tot(buys.filter((r) => !r.rcm && !r.party_gstin));
  const credit = Object.fromEntries(HEADS.map((h) => [h, itc[h] + rcm[h]]));
  const so = setOff(taxed, credit);
  return { sales, taxed, nil, rcmOut, rcm, itc, noGstin, credit, so, payable: Object.fromEntries(HEADS.map((h) => [h, so.due[h] + rcm[h]])) };
}
function gstr3b({ from, to }) {
  const r = gst3b(from, to), head = [['name', ''], ...TAX], noVal = [['name', ''], ...TAX.slice(1)];
  const inter = group(r.sales.filter((x) => x.inter && !x.party_gstin && x.rate > 0), (x) => x.pos, (x) => ({ pos: pos(x.pos) }), ['taxable', 'igst']);
  const lost = sum(HEADS.map((h) => ({ v: r.noGstin[h] })), 'v');
  return [
    section('3.1 Tax on sales and reverse-charge purchases', head, [
      { name: '(a) Taxable sales', ...r.taxed }, { name: '(c) Nil rated and exempt sales', ...r.nil }, { name: '(d) Purchases under reverse charge', ...r.rcm }], { total: false, note: r.rcmOut.taxable ? `Sales where the customer pays the tax (reverse charge): ₹${(r.rcmOut.taxable / 100).toLocaleString('en-IN')}. Check with your accountant where to report these.` : '' }),
    section('3.2 Sales to other-state customers without GSTIN', [['pos', 'Place of supply'], ['taxable', 'Taxable value', 'money'], ['igst', 'IGST', 'money']], inter),
    section('4 Input tax credit', noVal, [{ name: '(3) Reverse charge', ...r.rcm }, { name: '(5) All other credit', ...r.itc }], { note: lost ? `Tax of ₹${(lost / 100).toLocaleString('en-IN')} is not counted because those suppliers have no GSTIN saved.` : 'Match this with GSTR-2B before you claim it.' }),
    section('6.1 Payment of tax', noVal, [
      { name: 'Tax on sales', ...r.taxed }, { name: 'Paid with input credit', ...r.so.used }, { name: 'Reverse charge, cash only', ...r.rcm }, { name: 'To pay in cash', ...r.payable }, { name: 'Credit carried forward', ...r.so.left }], { total: false, note: 'Credit brought forward from earlier months is not included.' }),
  ];
}

const goods = () => all(`SELECT i.*, i.opening_qty+COALESCE(m.q,0) stock FROM items i LEFT JOIN (SELECT item_id,SUM(qty) q FROM stock_moves GROUP BY item_id) m ON m.item_id=i.id WHERE i.kind='goods' AND i.archived=0 ORDER BY i.name`);
export const stockList = () => { const reg = settings().business.regType === 'regular'; return goods().map((i) => { const cost = avgCost(i, reg); return { ...i, cost, value: Math.round(Math.max(0, i.stock) * cost) }; }); };

export function profit(from, to) {
  const reg = settings().business.regType === 'regular';
  const n = (sql, ...p) => get(sql, ...p).v || 0;
  const tot = (type, col) => n(`SELECT SUM(${col}) v FROM docs d WHERE d.type=? AND ${LIVE} AND d.date BETWEEN ? AND ?`, type, from, to);
  const cogs = (type) => n(`SELECT SUM(ROUND(l.qty*l.cost)) v FROM doc_lines l JOIN docs d ON d.id=l.doc_id WHERE d.type=? AND ${LIVE} AND d.date BETWEEN ? AND ?`, type, from, to);
  const svc = (type) => n(`SELECT SUM(l.taxable${reg ? '' : '+l.igst+l.cgst+l.sgst+l.cess'}) v FROM doc_lines l JOIN docs d ON d.id=l.doc_id LEFT JOIN items i ON i.id=l.item_id WHERE d.type=? AND (i.id IS NULL OR i.kind='service') AND ${LIVE} AND d.date BETWEEN ? AND ?`, type, from, to);
  const expenses = all('SELECT category name, SUM(amount) amount FROM expenses WHERE date BETWEEN ? AND ? GROUP BY category ORDER BY amount DESC', from, to);
  const r = { sales: tot('sale', 'taxable'), returns: tot('credit_note', 'taxable'), roundOff: tot('sale', 'round_off') - tot('credit_note', 'round_off') - tot('purchase', 'round_off') + tot('debit_note', 'round_off'),
    cogs: cogs('sale') - cogs('credit_note'), services: svc('purchase') - svc('debit_note'), stockLoss: -n('SELECT SUM(ROUND(qty*cost)) v FROM stock_adjust WHERE date BETWEEN ? AND ?', from, to), expenses, expenseTotal: sum(expenses, 'amount') };
  r.gross = r.sales - r.returns - r.cogs;
  r.net = r.gross + r.roundOff - r.services - r.stockLoss - r.expenseTotal;
  return r;
}

const reports = {
  sales: register(['sale'], 'credit_note'),
  purchases: register(['purchase'], 'debit_note'),
  profit: ({ from, to }) => {
    const p = profit(from, to), c = [['name', ''], ['amount', 'Amount', 'money']];
    return [section('Trading', c, [{ name: 'Sales, before tax', amount: p.sales }, { name: 'Less: sale returns', amount: -p.returns }, { name: 'Less: cost of goods sold', amount: -p.cogs }, { name: 'Gross profit', amount: p.gross, strong: 1 }], { total: false }),
      section('Other costs', c, [...p.expenses.map((e) => ({ ...e, amount: -e.amount })), { name: 'Services bought', amount: -p.services }, { name: 'Stock adjustments', amount: -p.stockLoss }, { name: 'Round-off', amount: p.roundOff }].filter((x) => x.amount), { total: true }),
      section('Result', c, [{ name: p.net < 0 ? 'Net loss' : 'Net profit', amount: p.net, strong: 1 }], { total: false, note: 'Cost of goods uses the average purchase price on the day of each sale.' })];
  },
  daybook: ({ from, to }) => {
    const rows = [...all(`SELECT id,date,type,number,party_name party,total FROM docs d WHERE ${LIVE} AND type NOT IN('estimate','sale_order','purchase_order','challan') AND date BETWEEN ? AND ?`, from, to).map((r) => ({ ...r, kind: DOC_TYPES[r.type].name, bill: r.total, href: `#/doc/${r.id}` })),
      ...all(`SELECT m.date,m.kind,m.descr number,a.name party,m.amount FROM account_moves m JOIN accounts a ON a.id=m.account_id WHERE m.date BETWEEN ? AND ?`, from, to).map((r) => ({ ...r, kind: { payment_in: 'Payment received', payment_out: 'Payment made', expense: 'Expense', transfer: 'Transfer' }[r.kind], in: Math.max(0, r.amount), out: Math.max(0, -r.amount) }))];
    return [section('Day book', [['date', 'Date', 'date'], ['kind', 'Entry'], ['number', 'Details'], ['party', 'Party / account'], ['bill', 'Bill value', 'money'], ['in', 'Money in', 'money'], ['out', 'Money out', 'money']], rows.sort((a, b) => a.date.localeCompare(b.date)))];
  },
  outstanding: () => {
    const now = Date.parse(today());
    const make = (type, title) => {
      const rows = all(`SELECT d.party_name party, d.party_phone phone, d.party_id, COALESCE(NULLIF(d.due_date,''),d.date) since, x.due FROM docs d JOIN doc_due x ON x.id=d.id WHERE d.type=? AND x.due>0`, type)
        .map((r) => { const days = Math.round((now - Date.parse(r.since)) / 864e5); return { ...r, [days <= 0 ? 'b0' : days <= 30 ? 'b30' : days <= 60 ? 'b60' : days <= 90 ? 'b90' : 'b99']: r.due }; });
      return section(title, [['party', 'Party'], ['phone', 'Phone'], ['b0', 'Not yet due', 'money'], ['b30', '1–30 days', 'money'], ['b60', '31–60 days', 'money'], ['b90', '61–90 days', 'money'], ['b99', 'Over 90 days', 'money'], ['due', 'Total', 'money']],
        group(rows, (r) => r.party_id, (r) => ({ party: r.party, phone: r.phone, href: `#/party/${r.party_id}` }), ['b0', 'b30', 'b60', 'b90', 'b99', 'due']).sort((a, b) => b.due - a.due), { note: 'Unpaid bills by days past the due date. Opening balances and advances are on each party’s page.' });
    };
    return [make('sale', 'To receive from customers'), make('purchase', 'To pay to suppliers')];
  },
  parties: () => [section('Party balances', [['name', 'Party'], ['phone', 'Phone'], ['gstin', 'GSTIN'], ['receive', 'To receive', 'money'], ['pay', 'To pay', 'money']],
    all(`SELECT p.*, p.opening+COALESCE((SELECT SUM(amount) FROM party_moves WHERE party_id=p.id),0) bal FROM parties p ORDER BY name`).filter((p) => p.bal).map((p) => ({ ...p, receive: Math.max(0, p.bal), pay: Math.max(0, -p.bal), href: `#/party/${p.id}` })))],
  stock: () => [section('Stock on hand today', [['name', 'Item'], ['category', 'Category'], ['stock', 'Quantity', 'qty'], ['unit', 'Unit'], ['cost', 'Average cost', 'moneyx'], ['value', 'Stock value', 'money']], stockList().map((i) => ({ ...i, href: `#/item/${i.id}` })))],
  lowstock: () => [section('Items at or below their minimum', [['name', 'Item'], ['stock', 'In stock', 'qty'], ['min_qty', 'Minimum', 'qty'], ['unit', 'Unit']], goods().filter((i) => i.min_qty > 0 && i.stock <= i.min_qty).map((i) => ({ ...i, href: `#/item/${i.id}` })))],
  items: ({ from, to }) => [section('Sales and profit by item', [['name', 'Item'], ['qty', 'Quantity sold', 'qty'], ['taxable', 'Sales before tax', 'money'], ['cost', 'Cost', 'money'], ['profit', 'Gross profit', 'money'], ['margin', 'Margin', 'pct']],
    group(all(`SELECT l.item_id,l.name,CASE d.type WHEN 'sale' THEN 1 ELSE -1 END sign,l.qty*l.factor qty,l.taxable,ROUND(l.qty*l.cost) cost FROM doc_lines l JOIN docs d ON d.id=l.doc_id WHERE d.type IN('sale','credit_note') AND ${LIVE} AND d.date BETWEEN ? AND ?`, from, to), (r) => r.item_id ?? r.name, (r) => ({ name: r.name, href: r.item_id && `#/item/${r.item_id}` }), ['qty', 'taxable', 'cost'])
      .map((r) => ({ ...r, profit: r.taxable - r.cost, margin: r.taxable ? Math.round(((r.taxable - r.cost) / r.taxable) * 1000) / 10 : 0 })).sort((a, b) => b.profit - a.profit))],
  expenses: ({ from, to }) => [section('By category', [['name', 'Category'], ['amount', 'Amount', 'money']], profit(from, to).expenses),
    section('All expenses', [['date', 'Date', 'date'], ['category', 'Category'], ['notes', 'Notes'], ['account', 'Paid from'], ['amount', 'Amount', 'money']], all('SELECT e.*,a.name account FROM expenses e JOIN accounts a ON a.id=e.account_id WHERE date BETWEEN ? AND ? ORDER BY date', from, to))],
  gstr1, gstr3b,
  gstr2: ({ from, to }) => [section('Purchases by supplier and rate', [['party_gstin', 'GSTIN'], ['party_name', 'Supplier'], ['supplier_ref', 'Supplier bill'], ['date', 'Date', 'date'], ['rcm', 'Reverse charge'], ['rate', 'Rate', 'pct'], ...TAX],
    rated(['purchase'], from, to).map((r) => ({ ...r, rcm: r.rcm ? 'Y' : 'N', href: `#/doc/${r.id}` })), { note: 'Compare with GSTR-2B from the GST portal.' }),
  section('Purchase returns', [['party_gstin', 'GSTIN'], ['party_name', 'Supplier'], ['number', 'Debit note'], ['date', 'Date', 'date'], ['rate', 'Rate', 'pct'], ...TAX], rated(['debit_note'], from, to))],
};
export function report(name, params) {
  if (!Object.hasOwn(reports, name)) throw new AppError('Report not found', 404);
  // Only send what the table shows.
  return { sections: reports[name](params).map((s) => ({ ...s, rows: s.rows.map((r) => Object.fromEntries([...s.columns.map(([k]) => [k, r[k]]), ['href', r.href], ['strong', r.strong]].filter(([, v]) => v !== undefined))) })) };
}
