import { $, $$, html, app, GET, toast, rs, rs0, qty, day, table, periodBar, csv, download } from './ui.js';
import { statusTag } from './docpages.js';

const NAMES = {
  GST: { gstr1: ['GSTR-1', 'Sales return, table by table'], gstr3b: ['GSTR-3B', 'Monthly summary and tax to pay'], gstr2: ['Purchase register', 'To match with GSTR-2B'] },
  Business: { profit: ['Profit and loss', ''], sales: ['Sales', ''], purchases: ['Purchases', ''], daybook: ['Day book', 'Every entry, day by day'], expenses: ['Expenses', ''] },
  Parties: { outstanding: ['Unpaid bills by age', ''], parties: ['Party balances', ''] },
  Stock: { stock: ['Stock value', ''], lowstock: ['Low stock', ''], items: ['Item-wise profit', ''] },
};
const NOW = ['outstanding', 'parties', 'stock', 'lowstock'];
const nameOf = (k) => Object.values(NAMES).find((g) => g[k])?.[k][0];
export async function index(root) {
  root.innerHTML = html`<div class="head"><h1>Reports</h1></div><div class="cols" style="margin-top:0">${Object.entries(NAMES).map(([g, r]) => html`<div class="card"><h2>${g}</h2><div class="list">${Object.entries(r).map(([k, [n, d]]) => html`<a href="#/report/${k}"><b style="font-weight:500">${n}</b><span class="sub small">${d}</span></a>`)}</div></div>`)}</div>`;
}
export async function page(root, [key]) {
  const title = nameOf(key); if (!title) throw new Error('That report does not exist.');
  root.innerHTML = html`<div class="head"><h1>${title}</h1><button class="btn" id="csv">Download for Excel</button><button class="btn" id="print">Print</button></div><div class="filters"><div id="per"></div></div><div id="out"></div>`;
  let data, per = { from: '', to: '' };
  const load = async () => {
    data = await GET(`/reports/${key}`, per.from ? { from: per.from, to: per.to } : undefined);
    $('#out', root).innerHTML = html`${data.sections.map((s) => html`<div style="margin-bottom:22px"><h2 style="margin-bottom:8px">${s.title}</h2>${s.note ? html`<p class="sub small" style="margin:-4px 0 8px">${s.note}</p>` : ''}<div class="scroll">${table(s.columns, s.rows, { total: s.total, empty: 'Nothing to show.' })}</div></div>`)}`;
  };
  if (!NOW.includes(key)) per = periodBar($('#per', root), key.startsWith('gst') ? 'gst' : 'report', key.startsWith('gst') ? 'last' : 'month', () => load().catch((e) => toast(e.message, true)));
  const plain = (v, t) => (v == null ? '' : t === 'money' || t === 'moneyx' ? v / 100 : v);
  $('#csv', root).onclick = () => download(`${key}${per.from ? `-${per.from}-to-${per.to}` : ''}.csv`, csv([[app.settings.business.name, app.settings.business.gstin], [title, per.from && `${per.from} to ${per.to}`], ...data.sections.flatMap((s) => [[], [s.title], s.columns.map((c) => c[1]), ...s.rows.map((r) => s.columns.map((c) => plain(r[c[0]], c[2]))), ...(s.total ? [s.columns.map((c, i) => (s.total[c[0]] !== undefined ? s.total[c[0]] / 100 : i ? '' : 'Total'))] : [])])]));
  $('#print', root).onclick = () => print();
  await load();
}

/* ---------- home ---------- */
function bars(box, rows) {
  const W = 560, H = 210, top = 26, base = H - 26, max = Math.max(...rows.map((r) => r.total), 1), slot = W / rows.length, bw = 36;
  const short = (p) => { const r = p / 100; return r >= 1e7 ? `${(r / 1e7).toFixed(1)} Cr` : r >= 1e5 ? `${(r / 1e5).toFixed(1)} L` : r >= 1e3 ? `${(r / 1e3).toFixed(1)}K` : String(Math.round(r)); };
  const name = (m, o) => new Date(`${m}-01T00:00`).toLocaleDateString('en-IN', o);
  box.innerHTML = html`<svg viewBox="0 0 ${W} ${H}" role="group" aria-label="Sales by month"><line x1="0" x2="${W}" y1="${base}" y2="${base}" stroke="#cfc7cb"/>
    ${rows.map((r, i) => { const h = Math.max(0, (r.total / max) * (base - top)), x = i * slot + (slot - bw) / 2, y = base - h, k = Math.min(4, h); return html`<g tabindex="0" data-i="${i}" role="img" aria-label="${name(r.month, { month: 'long', year: 'numeric' })}: ${rs(r.total)}"><rect x="${i * slot}" y="0" width="${slot}" height="${H}" fill="transparent"/>${h > 0 ? html`<path class="bar" d="M${x},${base}V${y + k}Q${x},${y} ${x + k},${y}H${x + bw - k}Q${x + bw},${y} ${x + bw},${y + k}V${base}Z"/>` : ''}<text class="v" x="${x + bw / 2}" y="${y - 7}" text-anchor="middle">${r.total > 0 ? short(r.total) : ''}</text><text x="${x + bw / 2}" y="${H - 7}" text-anchor="middle">${name(r.month, { month: 'short' })}</text></g>`; })}</svg><div class="tip" hidden></div>`;
  const tip = $('.tip', box), hide = () => { tip.hidden = true; };
  $$('g', box).forEach((g) => { const show = () => { const r = rows[g.dataset.i], b = ($('.bar', g) || g).getBoundingClientRect(), o = box.getBoundingClientRect(); tip.textContent = `${name(r.month, { month: 'long', year: 'numeric' })}: ${rs(r.total)}`; tip.hidden = false; tip.style.left = `${Math.min(o.width - 90, Math.max(90, b.left - o.left + b.width / 2))}px`; tip.style.top = `${Math.max(30, b.top - o.top - 24)}px`; }; g.onmouseenter = g.onfocus = show; g.onmouseleave = g.onblur = hide; });
}
export async function dashboard(root) {
  const d = await GET('/dashboard'), k = (href, label, v, cls = '') => html`<a href="${href}"><span>${label}</span><b class="${cls}">${rs0(v)}</b></a>`;
  const fresh = !d.recent.length;
  root.innerHTML = html`<div class="head"><h1>Home</h1><a class="btn" href="#/new/purchase">New purchase</a><a class="btn main" href="#/new/sale">New sale</a></div>
    ${fresh ? html`<div class="card" style="margin-bottom:16px"><h2>Get your books ready</h2><div class="list"><a href="#/settings">Add your address, logo, bank and UPI details<span>Settings</span></a><a href="#/items">Add your items, or import them from Excel<span>Items</span></a><a href="#/parties/customer">Add customers and what they owe you<span>Customers</span></a><a href="#/new/sale">Make your first bill<span>New sale</span></a></div></div>` : ''}
    <div class="kpis">${k('#/report/parties', 'To receive', d.receive, 'good')}${k('#/report/parties', 'To pay', d.pay, d.pay ? 'badc' : '')}${k('#/docs/sale', 'Sales today', d.today)}${k('#/report/profit', 'Profit this month', d.profit, d.profit < 0 ? 'badc' : '')}${k('#/docs/purchase', 'Purchases this month', d.purchases)}${d.gstRegular ? k('#/report/gstr3b', 'GST to pay, this month so far', d.gst) : ''}${k('#/report/stock', 'Stock value', d.stockValue)}${d.accounts.map((a) => k(`#/account/${a.id}`, a.name, a.balance, a.balance < 0 ? 'badc' : ''))}</div>
    <div class="cols"><div class="card"><h2>Sales in the last 6 months</h2><p class="sub small">₹, including tax, less returns</p><div class="chart"></div></div>
      <div class="card"><h2>Overdue from customers</h2>${d.overdue.length ? html`<div class="list">${d.overdue.map((o) => html`<a href="#/doc/${o.id}"><span>${o.party_name}<br><span class="sub small">${o.number}, was due ${day(o.due_date)}</span></span><b>${rs(o.due)}</b></a>`)}</div>` : html`<p class="sub">Nothing is overdue.</p>`}</div>
      <div class="card"><h2>Low stock</h2>${d.low.length ? html`<div class="list">${d.low.map((i) => html`<a href="#/item/${i.id}"><span>${i.name}</span><span class="badc">${qty(i.stock)} of ${qty(i.min_qty)} ${i.unit}</span></a>`)}</div>` : html`<p class="sub">No item is below its minimum.</p>`}</div>
      <div class="card"><h2>Latest bills</h2>${d.recent.length ? html`<div class="scroll" style="margin-top:0">${table([['number', 'Number'], ['party_name', 'Party'], ['total', 'Total', 'money'], ['s', '', '', statusTag]], d.recent.map((r) => ({ ...r, href: `#/doc/${r.id}` })))}</div>` : html`<p class="sub">Your bills will appear here.</p>`}</div></div>`;
  bars($('.chart', root), d.months);
}
