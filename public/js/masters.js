import { $, $$, html, raw, app, api, GET, act, toast, rs, amt, qty, day, options, table, formDialog, confirmBox, periodBar, whatsapp, csv, parseCsv, download, paise, combo } from './ui.js';
import { STATES, GST_RATES, DOC_TYPES } from './gst.js';
import { paymentForm } from './money.js';
const admin = () => app.user.role === 'admin', again = () => dispatchEvent(new Event('reroute'));
export const balance = (b) => (b > 0 ? html`<span class="good">${rs(b)} to receive</span>` : b < 0 ? html`<span class="badc">${rs(-b)} to pay</span>` : 'Settled');

export function partyForm(v = {}) {
  const who = v.kind === 'supplier' ? 'supplier' : 'customer', open = v.opening || 0;
  const fields = [{ k: 'name', label: 'Name', required: 1, wide: 1 }, { k: 'phone', label: 'Phone' }, { k: 'gstin', label: 'GSTIN', max: 15, hint: 'Leave empty if not registered.' }, { k: 'state', label: 'State', type: 'select', options: [['', 'Choose a state'], ...Object.entries(STATES)], def: app.settings.business.state }, { k: 'email', label: 'Email' },
    { k: 'address', label: 'Address', type: 'textarea' }, { k: 'ship_address', label: 'Shipping address, if different', type: 'textarea' }, { k: 'credit_days', label: 'Days to pay', type: 'number', def: '' }, ...(admin() && who === 'customer' ? [{ k: 'price_type', label: 'Price for this customer', type: 'select', options: [['retail', 'Normal price'], ['trade', 'Contractor price']] }] : []),
    ...(admin() ? [{ k: 'credit_limit', label: 'Credit limit ₹', type: 'money' }, { k: 'opening', label: 'Opening balance ₹', type: 'money' }, { k: 'side', label: 'Opening balance is', type: 'select', options: [['1', 'To receive from them'], ['-1', 'To pay to them']] }] : [])];
  return formDialog({ title: v.id ? `Edit ${v.name}` : `New ${who}`, fields, values: { ...v, opening: Math.abs(open), side: open < 0 || (!open && who === 'supplier') ? '-1' : '1' },
    onOpen: (f) => { f.elements.gstin.oninput = (e) => { const s = e.target.value.slice(0, 2); if (STATES[s]) f.elements.state.value = s; }; },
    onSubmit: (o) => api(v.id ? 'PUT' : 'POST', v.id ? `/parties/${v.id}` : '/parties', { ...o, kind: who, opening: (o.opening || 0) * +(o.side || 1) }) });
}
export async function parties(root, [kind]) {
  const rows = (await GET('/parties')).filter((p) => p.kind === kind), one = kind;
  root.innerHTML = html`<div class="head"><h1>${kind === 'customer' ? 'Customers' : 'Suppliers'}</h1>${admin() ? html`<button class="btn" id="imp">Import from Excel</button>` : ''}<button class="btn main" id="add">New ${one}</button></div>
    <div class="filters"><input type="search" placeholder="Search name, phone or GSTIN" aria-label="Search"><label class="chk"><input type="checkbox">With a balance only</label></div><div class="scroll"></div>`;
  const draw = () => { const s = $('[type=search]', root).value.toLowerCase(), b = $('[type=checkbox]', root).checked;
    $('.scroll', root).innerHTML = table([['name', 'Name'], ['phone', 'Phone'], ['gstin', 'GSTIN'], ['state', 'State', '', (p) => STATES[p.state] || ''], ['balance', 'Balance', 'qty', (p) => balance(p.balance)]], rows.filter((p) => `${p.name} ${p.phone} ${p.gstin}`.toLowerCase().includes(s) && (!b || p.balance)).map((p) => ({ ...p, href: `#/party/${p.id}` })), { empty: rows.length ? 'Nothing matches.' : `No ${kind}s yet. Add one, or import your list.` }); };
  draw(); $('.filters', root).oninput = draw;
  $('#add', root).onclick = async () => { const p = await partyForm({ kind }); if (p) location.hash = `/party/${p.id}`; };
  if (admin()) $('#imp', root).onclick = () => importer('parties', kind);
}
export async function party(root, [id]) {
  root.innerHTML = html`<div id="top"></div><div class="filters"><h2 style="margin-right:auto">Statement</h2><div id="per"></div></div><div class="scroll"></div>`;
  let p;
  const load = async () => {
    p = await GET(`/parties/${id}`, { from: per.from, to: per.to }); const sup = p.kind === 'supplier';
    $('#top', root).innerHTML = html`<div class="head"><h1>${p.name}</h1><button class="btn" data-a="pay">${sup ? 'Pay' : 'Receive payment'}</button>${!sup && p.balance > 0 ? html`<button class="btn" data-a="remind">Remind on WhatsApp</button>` : ''}<button class="btn" data-a="print">Print statement</button>${admin() ? html`<button class="btn" data-a="edit">Edit</button><button class="btn bad" data-a="del">Remove</button>` : ''}<a class="btn main" href="#/new/${sup ? 'purchase' : 'sale'}?party=${id}">New ${sup ? 'purchase' : 'sale'}</a></div>
      <div class="kpis" style="margin-bottom:18px"><div><span>Balance</span><b>${balance(p.balance)}</b></div>${p.advance_in || p.advance_out ? html`<div><span>Unused advance</span><b>${rs(p.advance_in || p.advance_out)}</b></div>` : ''}${p.credit_limit ? html`<div><span>Credit limit</span><b class="${p.balance > p.credit_limit ? 'badc' : ''}">${rs(p.credit_limit)}</b></div>` : ''}<div><span>${p.gstin ? 'GSTIN' : 'Phone'}</span><b style="font-size:17px">${p.gstin || p.phone || '–'}</b></div></div>`;
    let run = p.before; const N = { payment_in: 'Payment received', payment_out: 'Payment made' };
    const rows = p.moves.map((m) => { run += m.amount; return { ...m, what: N[m.kind] || DOC_TYPES[m.kind].name, dr: Math.max(0, m.amount), cr: Math.max(0, -m.amount), run, href: N[m.kind] ? '' : `#/doc/${m.ref_id}` }; });
    const side = (v) => (v ? `${amt(Math.abs(v))} ${v > 0 ? 'Dr' : 'Cr'}` : '0.00');
    $('.scroll', root).innerHTML = table([['date', 'Date', 'date'], ['what', 'Entry'], ['number', 'Number'], ['dr', 'Debit', 'money'], ['cr', 'Credit', 'money'], ['run', 'Balance', 'moneyx', (r) => side(r.run)]], [{ what: 'Opening balance', run: p.before, strong: 1 }, ...rows]);
  };
  const per = periodBar($('#per', root), 'party', 'fy', () => load().catch((e) => toast(e.message, true)));
  $('#top', root).onclick = async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    if (b.dataset.a === 'pay') { if (await paymentForm({ dir: p.kind === 'supplier' ? 'out' : 'in', party: p })) load(); }
    if (b.dataset.a === 'edit' && (await partyForm(p))) load();
    if (b.dataset.a === 'print') print();
    if (b.dataset.a === 'remind') whatsapp(p.phone, `Dear ${p.name},\nThis is a reminder that ${rs(p.balance)} is due to ${app.settings.business.name}.${app.settings.bank.upi ? `\nPay by UPI: ${app.settings.bank.upi}` : ''}\nThank you.`);
    if (b.dataset.a === 'del' && (await confirmBox(`Remove ${p.name}?`, 'If they have past bills, those stay and the name is only hidden from lists.', 'Remove', () => api('DELETE', `/parties/${id}`)))) location.hash = `/parties/${p.kind}`;
  };
  await load();
}

/* ---------- items ---------- */
export async function itemForm(v = {}) {
  const L = app.settings.lists, rates = [...new Set([...GST_RATES, v.gst ?? 18])].sort((a, b) => a - b);
  return formDialog({ title: v.id ? `Edit ${v.name}` : 'New item', values: v, fields: [{ k: 'name', label: 'Item name', required: 1, wide: 1 }, { k: 'kind', label: 'Type', type: 'select', options: [['goods', 'Goods, with stock'], ['service', 'Service, no stock']] }, { k: 'category', label: 'Category', list: app.categories || [] },
    { k: 'code', label: 'Item code or barcode' }, { k: 'hsn', label: 'HSN / SAC', max: 8 }, { k: 'unit', label: 'Unit', type: 'select', options: [...new Set([...L.units, ...(v.unit ? [v.unit] : [])])] }, { k: 'alt_unit', label: 'Also sold by', type: 'select', options: [['', 'No second unit'], ...new Set([...L.units, ...(v.alt_unit ? [v.alt_unit] : [])])], hint: 'For example BOX or BUNDLE.' }, { k: 'alt_factor', label: 'Main units in one of those', type: 'number', def: '', hint: '100 if a box holds 100 pieces.' }, { k: 'gst', label: 'GST rate', type: 'select', def: 18, options: rates.map((r) => [r, `${r}%`]) },
    { k: 'sale_price', label: 'Sale price ₹', type: 'money' }, { k: 'trade_price', label: 'Contractor price ₹', type: 'money', hint: 'Used for customers marked as contractors.' }, { k: 'sale_incl', label: 'Sale prices include GST', type: 'check' }, { k: 'purchase_price', label: 'Purchase price, before GST ₹', type: 'money' }, { k: 'cess', label: 'Cess %', type: 'number', def: '' }, { k: 'opening_qty', label: 'Opening stock', type: 'number', def: '' }, { k: 'min_qty', label: 'Warn when stock falls to', type: 'number', def: '' }],
    onSubmit: (o) => api(v.id ? 'PUT' : 'POST', v.id ? `/items/${v.id}` : '/items', { ...o, gst: +o.gst }) });
}
export async function items(root) {
  const rows = await GET('/items'); app.categories = [...new Set(rows.map((i) => i.category).filter(Boolean))].sort();
  root.innerHTML = html`<div class="head"><h1>Items and stock</h1>${admin() ? html`<a class="btn" href="#/labels">Barcode labels</a><button class="btn" id="imp">Import from Excel</button><button class="btn main" id="add">New item</button>` : ''}</div>
    <div class="filters"><input type="search" placeholder="Search name, code or HSN" aria-label="Search"><select aria-label="Category">${options([['', 'All categories'], ...app.categories])}</select><label class="chk"><input type="checkbox">Low stock only</label></div><div class="scroll"></div>`;
  const low = (i) => i.kind === 'goods' && (i.stock < 0 || (i.min_qty > 0 && i.stock <= i.min_qty));
  const draw = () => { const s = $('[type=search]', root).value.toLowerCase(), c = $('select', root).value, l = $('[type=checkbox]', root).checked;
    $('.scroll', root).innerHTML = table([['name', 'Item'], ['code', 'Code'], ['hsn', 'HSN/SAC'], ['gst', 'GST', 'pct'], ['sale_price', 'Sale price', 'money', (i) => html`${amt(i.sale_price)}${i.sale_incl ? html`<br><span class="sub small">incl. GST</span>` : ''}`], ...(admin() ? [['purchase_price', 'Purchase price', 'money']] : []), ['stock', 'Stock', 'qty', (i) => (i.kind === 'service' ? 'Service' : html`<span class="${low(i) ? 'badc' : ''}">${qty(i.stock)} ${i.unit}${low(i) ? html`<br><span class="small">Low</span>` : ''}</span>`)]],
      rows.filter((i) => `${i.name} ${i.code} ${i.hsn}`.toLowerCase().includes(s) && (!c || i.category === c) && (!l || low(i))).map((i) => ({ ...i, href: `#/item/${i.id}` })), { empty: rows.length ? 'Nothing matches.' : 'No items yet. Add one, or import your list.' }); };
  draw(); $('.filters', root).oninput = draw;
  if (admin()) { $('#imp', root).onclick = () => importer('items'); $('#add', root).onclick = async () => { if (await itemForm()) again(); }; }
}
export async function item(root, [id]) {
  const i = await GET(`/items/${id}`);
  root.innerHTML = html`<div class="head"><h1>${i.name}</h1>${admin() ? html`${i.kind === 'goods' ? html`<button class="btn" id="adj">Adjust stock</button>` : ''}<button class="btn bad" id="del">Remove</button><button class="btn main" id="edit">Edit</button>` : ''}</div>
    <div class="kpis"><div><span>Stock</span><b class="${i.stock < 0 ? 'badc' : ''}">${i.kind === 'service' ? 'Service' : `${qty(i.stock)} ${i.unit}`}</b>${i.alt_unit ? html`<div class="small sub">${qty(i.stock / i.alt_factor)} ${i.alt_unit}, ${qty(i.alt_factor)} ${i.unit} each</div>` : ''}</div><div><span>Sale price${i.sale_incl ? ', incl. GST' : ''}</span><b>${rs(i.sale_price)}</b></div>${i.trade_price ? html`<div><span>Contractor price</span><b>${rs(i.trade_price)}</b></div>` : ''}${admin() ? html`<div><span>Purchase price</span><b>${rs(i.purchase_price)}</b></div>` : ''}<div><span>GST</span><b>${i.gst}%</b></div><div><span>HSN / SAC</span><b>${i.hsn || '–'}</b></div></div>
    ${admin() && i.kind === 'goods' ? html`<h2 style="margin:22px 0 10px">Stock history</h2><div class="scroll">${table([['date', 'Date', 'date'], ['type', 'Entry', '', (m) => DOC_TYPES[m.type]?.name || 'Adjustment'], ['ref', 'Details'], ['party', 'Party'], ['qty', 'Change', 'qty', (m) => html`<span class="${m.qty < 0 ? 'badc' : 'good'}">${m.qty > 0 ? '+' : ''}${qty(m.qty)}</span>`]], i.moves.map((m) => ({ ...m, href: m.doc_id && `#/doc/${m.doc_id}` })), { empty: `Opening stock was ${qty(i.opening_qty)}. No movement since.` })}</div>` : ''}`;
  if (!admin()) return;
  $('#edit', root).onclick = async () => { if (await itemForm(i)) again(); };
  $('#del', root).onclick = async () => { if (await confirmBox(`Remove ${i.name}?`, 'If it is on past bills, those stay and the item is only hidden from lists.', 'Remove', () => api('DELETE', `/items/${id}`))) location.hash = '/items'; };
  if ($('#adj', root)) $('#adj', root).onclick = async () => { if (await formDialog({ title: 'Adjust stock', fields: [{ k: 'dir', label: 'Change', type: 'select', options: [['-1', 'Remove stock'], ['1', 'Add stock']] }, { k: 'qty', label: `Quantity (${i.unit})`, type: 'number', required: 1, def: '' }, { k: 'date', label: 'Date', type: 'date', def: app.today }, { k: 'reason', label: 'Reason', list: ['Damaged', 'Lost', 'Own use', 'Stock count correction'] }], onSubmit: (o) => api('POST', `/items/${id}/adjust`, { ...o, qty: Math.abs(o.qty) * +o.dir }) })) again(); };
}

/* ---------- import ---------- */
const SHEETS = {
  items: { head: ['Name', 'Type (goods/service)', 'Code', 'HSN', 'Unit', 'Category', 'GST %', 'Sale price', 'Price includes GST (yes/no)', 'Purchase price', 'Opening stock', 'Minimum stock', 'Contractor price', 'Second unit', 'Main units in second unit'], sample: ['Wood screw 1.5 inch', 'goods', 'WS-15', '7318', 'PCS', 'Fasteners', '18', '2', 'yes', '0.90', '2000', '500', '1.60', 'BOX', '100'],
    row: (c) => ({ name: c[0], kind: /^s/i.test(c[1]) ? 'service' : 'goods', code: c[2], hsn: c[3], unit: (c[4] || 'PCS').toUpperCase(), category: c[5], gst: +String(c[6]).replace('%', '') || 0, sale_price: paise(c[7]), sale_incl: /^y/i.test(c[8]), purchase_price: paise(c[9]), opening_qty: +c[10] || 0, min_qty: +c[11] || 0, trade_price: paise(c[12]), alt_unit: (c[13] || '').toUpperCase(), alt_factor: +c[14] || 0 }) },
  parties: { head: ['Name', 'Phone', 'GSTIN', 'State code', 'Address', 'Email', 'They owe you', 'You owe them'], sample: ['Sri Murugan Stores', '9876543210', '', '33', '12 Bazaar Street, Madurai', '', '1500', ''],
    row: (c, kind) => ({ name: c[0], phone: c[1], gstin: c[2], state: c[3] ? String(c[3]).padStart(2, '0') : '', address: c[4], email: c[5], opening: paise(c[6]) - paise(c[7]), kind }) },
};
async function importer(what, kind) {
  const S = SHEETS[what];
  const r = await formDialog({ title: `Import ${what === 'items' ? 'items' : `${kind}s`}`, submit: 'Import', body: html`<p>1. <button type="button" class="link" id="tpl">Download the template</button> and fill it in Excel or Google Sheets.<br>2. Save it as CSV and choose it here.</p><label class="f">CSV file<input type="file" accept=".csv,text/csv"></label>`,
    onOpen: (f) => { $('#tpl', f).onclick = () => download(`${what}-template.csv`, csv([S.head, S.sample])); },
    onSubmit: async (_, f) => { const file = $('[type=file]', f).files[0]; if (!file) throw new Error('Choose a CSV file'); const [head, ...rows] = parseCsv(await file.text()); if (head?.length < S.head.length || head[0].trim() !== S.head[0]) throw new Error('The columns do not match the template'); return api('POST', `/import/${what}`, { rows: rows.map((c) => S.row(c.map((x) => x.trim()), kind)) }); } });
  if (r) { toast(`${r.count} imported`); again(); }
}

/* ---------- barcode labels (Code 128 B) ---------- */
const C128 = '212222222122222221121223121322131222122213122312132212221213221312231212112232122132122231113222123122123221223211221132221231213212223112312131311222321122321221312212322112322211212123212321232121111323131123131321112313132113132311211313231113231311112133112331132131113123113321133121313121211331231131213113213311213131311123311321331121312113312311332111314111221411431111111224111422121124121421141122141221112214112412122114122411142112142211241211221114413111241112134111111242121142121241114212124112124211411212421112421211212141214121412121111143111341131141114113114311411113411311113141114131311141411131211412211214211232';
export function barcode(text) {
  const v = [...text].map((c) => c.charCodeAt(0) - 32); if (!text || v.some((x) => x < 0 || x > 94)) return html`<span class="badc">Code cannot be printed</span>`;
  const codes = [104, ...v, (104 + v.reduce((s, x, i) => s + x * (i + 1), 0)) % 103]; let x = 10, bars = '';
  for (const p of [...codes.map((c) => C128.substr(c * 6, 6)), '2331112']) [...p].forEach((w, i) => { if (i % 2 === 0) bars += `<rect x="${x}" width="${w}" height="40"/>`; x += +w; });
  return raw(`<svg viewBox="0 0 ${x + 10} 40" preserveAspectRatio="none" shape-rendering="crispEdges">${bars}</svg>`);
}
export async function labels(root) {
  const all = (await GET('/items')).filter((i) => i.code), pick = [];
  root.innerHTML = html`<div class="head"><h1>Barcode labels</h1><button class="btn main" id="print">Print</button></div><div class="card noprint"><div id="add" style="max-width:460px"><input data-focus placeholder="Add an item that has a code" aria-label="Add an item"></div><div id="rows" class="list" style="margin-top:10px;max-width:460px"></div></div><div class="labels" style="margin-top:18px"></div>`;
  const draw = () => {
    $('#rows', root).innerHTML = html`${pick.map((p, i) => html`<div><span>${p.i.name}</span><span><input type="number" min="1" max="500" value="${p.n}" data-i="${i}" style="width:80px" aria-label="Labels for ${p.i.name}"> labels</span></div>`)}`;
    $('.labels', root).innerHTML = html`${pick.flatMap((p) => Array.from({ length: p.n }, () => html`<div>${p.i.name.slice(0, 34)}${barcode(p.i.code)}${p.i.code}<br><b>${rs(p.i.sale_price)}</b></div>`))}`;
  };
  combo($('#add', root), { source: () => all, text: (i) => `${i.name} ${i.code}`, label: (i) => ({ main: i.name, side: i.code }), clear: true, onPick: (i) => { pick.push({ i, n: 10 }); draw(); } });
  $('#rows', root).onchange = (e) => { const n = Math.min(500, Math.floor(+e.target.value)); if (n > 0) pick[e.target.dataset.i].n = n; else pick.splice(e.target.dataset.i, 1); draw(); };
  $('#print', root).onclick = () => print();
}
