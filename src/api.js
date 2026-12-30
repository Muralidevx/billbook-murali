import { all, get, run, insert, update, tx, settings, setSetting, today, backupBytes, restoreBytes, AppError } from './db.js';
import * as D from './docs.js';
import * as R from './reports.js';
import * as A from './auth.js';
import * as c from './check.js';
import { DOC_TYPES, financialYear } from '../public/js/gst.js';

const fail = (m, s) => { throw new AppError(m, s); };
const routes = [];
/** access: 'public' | 'staff' (any signed-in user) | 'admin' */
const on = (method, path, access, fn) => routes.push({ method, access, fn, re: new RegExp(`^${path.replace(/:id/g, '(\\d+)').replace(/:w/g, '([\\w-]+)')}$`) });
export function match(method, path) {
  for (const r of routes) { const m = r.method === method && r.re.exec(path); if (m) return { ...r, params: m.slice(1) }; }
}
const range = (q) => ({ from: q.from ? c.date(q.from, 'From date') : '2000-01-01', to: q.to ? c.date(q.to, 'To date') : '2099-12-31' });
const like = (s) => `%${String(s || '').slice(0, 80).replace(/[\\%_]/g, '\\$&')}%`;
const isAdmin = (x) => x.user.role === 'admin';
const staffType = (x, type) => { if (!isAdmin(x) && DOC_TYPES[type]?.side !== 'sale') fail('Only an admin can do this', 403); };

/* ---------- session ---------- */
on('GET', '/me', 'public', (x) => {
  if (!get('SELECT 1 x FROM users')) return { setup: true, needKey: !!process.env.SETUP_KEY };
  if (!x.user) return { user: null };
  const s = settings();
  return { user: x.user, settings: s, accounts: all('SELECT id,name,kind FROM accounts ORDER BY id'), today: today() };
});
on('POST', '/setup', 'public', async (x) => {
  if (get('SELECT 1 x FROM users')) fail('Setup is already done. Sign in.');
  A.checkSetupKey(x.body.key, x.ip);
  const biz = business(x.body.business || {}), pass = await A.hashPassword(x.body.password);
  const id = tx(() => {
    if (get('SELECT 1 x FROM users')) fail('Setup is already done. Sign in.');
    setSetting('business', biz);
    return insert('users', { name: c.str(x.body.name, 'Your name', 80, true), username: c.str(x.body.username, 'Username', 40, true), pass, role: 'admin' });
  });
  x.setSession(A.startSession(id));
  return { ok: true };
});
on('POST', '/login', 'public', async (x) => { x.setSession(await A.login(x.body.username, x.body.password, x.ip)); return { ok: true }; });
on('POST', '/logout', 'public', (x) => { A.endSession(x.token); x.setSession(''); return { ok: true }; });
on('POST', '/password', 'staff', async (x) => {
  await A.checkPassword(x.user.id, x.body.current, x.ip);
  const pass = await A.hashPassword(x.body.password);
  tx(() => { update('users', x.user.id, { pass }); run('DELETE FROM sessions WHERE user_id=?', x.user.id); });
  x.setSession(A.startSession(x.user.id));
  return { ok: true };
});

/* ---------- dashboard ---------- */
on('GET', '/dashboard', 'admin', () => {
  const t = today(), month = `${t.slice(0, 7)}-01`;
  const n = (sql, ...p) => get(sql, ...p).v || 0;
  const bal = all('SELECT p.opening+COALESCE((SELECT SUM(amount) FROM party_moves WHERE party_id=p.id),0) b FROM parties p');
  const months = [];
  for (let i = 5; i >= 0; i--) { const d = new Date(Date.UTC(+t.slice(0, 4), +t.slice(5, 7) - 1 - i, 1)); months.push(d.toISOString().slice(0, 7)); }
  const net = (m) => n(`SELECT SUM(CASE type WHEN 'sale' THEN total ELSE -total END) v FROM docs WHERE type IN('sale','credit_note') AND status<>'cancelled' AND substr(date,1,7)=?`, m);
  const stock = R.stockList(), g = R.gst3b(month, t);
  return {
    receive: bal.reduce((s, x) => s + Math.max(0, x.b), 0), pay: bal.reduce((s, x) => s + Math.max(0, -x.b), 0),
    today: n(`SELECT SUM(total) v FROM docs WHERE type='sale' AND status<>'cancelled' AND date=?`, t),
    purchases: n(`SELECT SUM(total) v FROM docs WHERE type='purchase' AND status<>'cancelled' AND date BETWEEN ? AND ?`, month, t),
    profit: R.profit(month, t).net, gst: Object.values(g.payable).reduce((a, b) => a + b, 0), gstRegular: settings().business.regType === 'regular',
    accounts: accounts(), months: months.map((m) => ({ month: m, total: net(m) })), stockValue: stock.reduce((s, i) => s + i.value, 0),
    low: stock.filter((i) => i.min_qty > 0 && i.stock <= i.min_qty).slice(0, 8).map(({ id, name, stock: q, unit, min_qty }) => ({ id, name, stock: q, unit, min_qty })),
    overdue: all(`SELECT d.id,d.number,d.party_name,d.party_phone,d.due_date,x.due FROM docs d JOIN doc_due x ON x.id=d.id WHERE d.type='sale' AND x.due>0 AND d.due_date<>'' AND d.due_date<? ORDER BY d.due_date LIMIT 8`, t),
    recent: all(`SELECT d.id,d.type,d.number,d.party_name,d.date,d.total,d.status,x.due FROM docs d JOIN doc_due x ON x.id=d.id WHERE d.type IN('sale','purchase') ORDER BY d.id DESC LIMIT 8`),
  };
});

/* ---------- parties ---------- */
const PARTY = `SELECT p.*, p.opening+COALESCE((SELECT SUM(amount) FROM party_moves WHERE party_id=p.id),0) balance FROM parties p`;
const partyRow = (b) => {
  const g = c.gstin(b.gstin), st = c.state(b.state) || g.slice(0, 2);
  if (g && st !== g.slice(0, 2)) fail('State does not match the GSTIN');
  return { name: c.str(b.name, 'Name', 120, true), kind: c.oneOf(b.kind || 'customer', 'Type', ['customer', 'supplier']), phone: c.str(b.phone, 'Phone', 20), email: c.str(b.email, 'Email', 120), gstin: g, state: st,
    address: c.str(b.address, 'Address', 500), ship_address: c.str(b.ship_address, 'Shipping address', 500), opening: c.money(b.opening, 'Opening balance', { min: -1e13 }), credit_limit: c.money(b.credit_limit, 'Credit limit'), credit_days: c.num(b.credit_days, 'Credit days', 0, 365), price_type: c.oneOf(b.price_type || 'retail', 'Price', ['retail', 'trade']) };
};
on('GET', '/parties', 'staff', (x) => all(`${PARTY} WHERE p.archived=0 ORDER BY p.name COLLATE NOCASE`).filter((p) => isAdmin(x) || p.kind === 'customer'));
on('POST', '/parties', 'staff', (x) => {
  const row = partyRow(x.body);
  if (!isAdmin(x)) { if (row.kind !== 'customer') fail('Only an admin can add suppliers', 403); row.opening = 0; row.credit_limit = 0; row.price_type = 'retail'; }
  return { id: tx(() => insert('parties', row)) };
});
on('GET', '/parties/:id', 'staff', (x) => {
  const p = get(`${PARTY} WHERE p.id=?`, x.params[0]) || fail('Party not found', 404);
  if (!isAdmin(x) && p.kind !== 'customer') fail('Only an admin can do this', 403);
  const { from, to } = range(x.query);
  const before = p.opening + (get('SELECT SUM(amount) v FROM party_moves WHERE party_id=? AND date<?', p.id, from).v || 0);
  const free = (dir) => D.advances(p.id, dir).reduce((s, a) => s + a.free, 0);
  return { ...p, before, advance_in: free('in'), advance_out: free('out'), moves: all('SELECT * FROM party_moves WHERE party_id=? AND date BETWEEN ? AND ? ORDER BY date,ref_id', p.id, from, to) };
});
on('PUT', '/parties/:id', 'admin', (x) => { tx(() => update('parties', x.params[0], partyRow(x.body))); return { ok: true }; });
on('DELETE', '/parties/:id', 'admin', (x) => tx(() => {
  const id = x.params[0];
  if (get('SELECT 1 x FROM docs WHERE party_id=?1 UNION SELECT 1 FROM payments WHERE party_id=?1', id)) {
    if (get(`${PARTY} WHERE p.id=?`, id).balance) fail('This party still has a balance. Settle it first.');
    update('parties', id, { archived: 1 }); return { hidden: true };
  }
  run('DELETE FROM parties WHERE id=?', id); return { ok: true };
}));

/* ---------- items ---------- */
const ITEM = `SELECT i.*, i.opening_qty+COALESCE(m.q,0) stock FROM items i LEFT JOIN (SELECT item_id,SUM(qty) q FROM stock_moves GROUP BY item_id) m ON m.item_id=i.id`;
const tidy = (x, i) => { i.stock = Math.round(i.stock * 1000) / 1000; if (!isAdmin(x)) delete i.purchase_price; return i; };
const itemRow = (b, id = 0) => {
  const hsn = c.str(b.hsn, 'HSN / SAC', 8), code = c.str(b.code, 'Item code', 40);
  if (hsn && !/^(\d{4}|\d{6}|\d{8})$/.test(hsn)) fail('HSN / SAC must be 4, 6 or 8 digits');
  if (code && get('SELECT 1 x FROM items WHERE code=? AND id<>?', code, id)) fail(`Another item already uses the code ${code}`);
  const unit = c.str(b.unit, 'Unit', 12) || 'PCS', alt = c.str(b.alt_unit, 'Second unit', 12), factor = alt ? c.num(b.alt_factor, 'Second unit size', 0, 1e6) : 0;
  if (alt && (alt === unit || factor <= 0)) fail('The second unit must be different from the main unit, and say how many it holds');
  return { name: c.str(b.name, 'Item name', 200, true), kind: c.oneOf(b.kind || 'goods', 'Type', ['goods', 'service']), code, hsn, unit, alt_unit: alt, alt_factor: factor, trade_price: c.money(b.trade_price, 'Contractor price'), category: c.str(b.category, 'Category', 60),
    sale_price: c.money(b.sale_price, 'Sale price'), sale_incl: c.bool(b.sale_incl), purchase_price: c.money(b.purchase_price, 'Purchase price'), gst: c.num(b.gst, 'GST', 0, 40), cess: c.num(b.cess, 'Cess', 0, 400),
    opening_qty: c.num(b.opening_qty, 'Opening stock'), min_qty: c.num(b.min_qty, 'Minimum stock') };
};
on('GET', '/items', 'staff', (x) => all(`${ITEM} WHERE i.archived=0 ORDER BY i.name COLLATE NOCASE`).map((i) => tidy(x, i)));
on('POST', '/items', 'admin', (x) => ({ id: tx(() => insert('items', itemRow(x.body))) }));
on('GET', '/items/:id', 'staff', (x) => {
  const i = get(`${ITEM} WHERE i.id=?`, x.params[0]) || fail('Item not found', 404);
  return { ...tidy(x, i), moves: isAdmin(x) ? all('SELECT * FROM stock_moves WHERE item_id=? ORDER BY date DESC, doc_id DESC LIMIT 500', i.id) : [] };
});
on('PUT', '/items/:id', 'admin', (x) => { tx(() => update('items', x.params[0], itemRow(x.body, +x.params[0]))); return { ok: true }; });
on('DELETE', '/items/:id', 'admin', (x) => tx(() => {
  const id = x.params[0];
  if (get('SELECT 1 x FROM doc_lines WHERE item_id=?1 UNION SELECT 1 FROM stock_adjust WHERE item_id=?1', id)) { update('items', id, { archived: 1, code: '' }); return { hidden: true }; }
  run('DELETE FROM items WHERE id=?', id); return { ok: true };
}));
on('POST', '/items/:id/adjust', 'admin', (x) => tx(() => {
  const i = get('SELECT * FROM items WHERE id=?', x.params[0]) || fail('Item not found', 404);
  if (i.kind !== 'goods') fail('Services have no stock');
  const qty = c.num(x.body.qty, 'Quantity', -1e9);
  if (!qty) fail('Quantity cannot be zero');
  insert('stock_adjust', { item_id: i.id, date: c.date(x.body.date), qty, cost: D.avgCost(i, settings().business.regType === 'regular'), reason: c.str(x.body.reason, 'Reason', 200) });
  return { stock: D.stockOf(i.id) };
}));
on('POST', '/import/:w', 'admin', (x) => {
  const kind = c.oneOf(x.params[0], 'Import', ['items', 'parties']), rows = x.body.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > 5000) fail('The file needs between 1 and 5,000 rows');
  return tx(() => { rows.forEach((r, i) => { try { insert(kind, (kind === 'items' ? itemRow : partyRow)(r)); } catch (e) { fail(`Row ${i + 2}: ${e.message}. Nothing was imported.`); } }); return { count: rows.length }; });
});

/* ---------- documents ---------- */
const hideCost = (x, d) => { if (!isAdmin(x)) d.lines.forEach((l) => delete l.cost); return d; };
on('GET', '/docs', 'staff', (x) => {
  const type = c.oneOf(x.query.type, 'Document type', Object.keys(DOC_TYPES)), { from, to } = range(x.query);
  staffType(x, type);
  return all(`SELECT d.id,d.type,d.number,d.date,d.due_date,d.party_name,d.party_phone,d.supplier_ref,d.total,d.status,d.ref_id,x.paid,x.due FROM docs d JOIN doc_due x ON x.id=d.id
    WHERE d.type=? AND d.date BETWEEN ? AND ? AND (d.number LIKE ? ESCAPE '\\' OR d.party_name LIKE ? ESCAPE '\\' OR d.supplier_ref LIKE ? ESCAPE '\\') ORDER BY d.date DESC,d.id DESC LIMIT 1000`, type, from, to, like(x.query.q), like(x.query.q), like(x.query.q));
});
on('GET', '/next-number', 'staff', (x) => D.nextNumber(c.oneOf(x.query.type, 'Document type', Object.keys(DOC_TYPES)), c.date(x.query.date)));
on('POST', '/docs', 'staff', (x) => { staffType(x, x.body.type); if (!isAdmin(x) && x.body.type === 'credit_note') fail('Only an admin can make returns', 403); return { id: D.saveDoc(x.body, x.user) }; });
on('GET', '/docs/:id', 'staff', (x) => { const d = D.getDoc(x.params[0]); staffType(x, d.type); if (d.party_id) { const dir = d.type === 'sale' ? 'in' : 'out'; d.advance = D.advances(d.party_id, dir).reduce((s, a) => s + a.free, 0); } return hideCost(x, d); });
on('PUT', '/docs/:id', 'admin', (x) => ({ id: D.saveDoc(x.body, x.user, +x.params[0]) }));
on('POST', '/docs/:id/cancel', 'admin', (x) => { D.cancelDoc(+x.params[0]); return { ok: true }; });
on('POST', '/docs/:id/advance', 'admin', (x) => ({ used: D.applyAdvance(+x.params[0]) }));
on('POST', '/docs/:id/share', 'staff', (x) => { staffType(x, D.getDoc(x.params[0]).type); return { token: D.shareToken(+x.params[0]) }; });
on('GET', '/public/:w', 'public', (x) => {
  const r = get('SELECT id FROM docs WHERE share_token=?', x.params[0]) || fail('This link is not valid', 404);
  const d = D.getDoc(r.id), s = settings();
  d.lines.forEach((l) => { delete l.cost; delete l.item_id; });
  for (const k of ['children', 'payments', 'created_by', 'share_token', 'party_id']) delete d[k];
  return { doc: d, settings: { business: s.business, bank: s.bank, invoice: s.invoice, customFields: s.customFields } };
});

/* ---------- money ---------- */
on('GET', '/payments', 'staff', (x) => { const { from, to } = range(x.query), dir = isAdmin(x) ? c.oneOf(x.query.dir, 'Payment type', ['in', 'out']) : 'in';
  return all(`SELECT p.*, COALESCE(t.name,'Walk-in') party_name, a.name account, (SELECT group_concat(d.number,', ') FROM allocations l JOIN docs d ON d.id=l.doc_id WHERE l.payment_id=p.id) bills,
    p.amount-COALESCE((SELECT SUM(amount) FROM allocations WHERE payment_id=p.id),0) free FROM payments p LEFT JOIN parties t ON t.id=p.party_id JOIN accounts a ON a.id=p.account_id WHERE p.dir=? AND p.date BETWEEN ? AND ? ORDER BY p.date DESC,p.id DESC LIMIT 1000`, dir, from, to); });
on('POST', '/payments', 'staff', (x) => { if (!isAdmin(x) && x.body.dir !== 'in') fail('Only an admin can do this', 403); return { id: D.savePayment(x.body, x.user) }; });
on('POST', '/payments/:id/cancel', 'admin', (x) => { D.cancelPayment(+x.params[0]); return { ok: true }; });

const expenseRow = (b) => ({ date: c.date(b.date), category: c.str(b.category, 'Category', 60, true), amount: c.money(b.amount, 'Amount', { min: 1 }), account_id: acc(b.account_id), notes: c.str(b.notes, 'Notes', 300) });
const acc = (id) => get('SELECT id FROM accounts WHERE id=?', id || 0)?.id || fail('Choose the cash or bank account');
on('GET', '/expenses', 'admin', (x) => { const { from, to } = range(x.query); return all('SELECT e.*,a.name account FROM expenses e JOIN accounts a ON a.id=e.account_id WHERE date BETWEEN ? AND ? ORDER BY date DESC,e.id DESC LIMIT 1000', from, to); });
on('POST', '/expenses', 'admin', (x) => ({ id: tx(() => insert('expenses', expenseRow(x.body))) }));
on('PUT', '/expenses/:id', 'admin', (x) => { tx(() => update('expenses', x.params[0], expenseRow(x.body))); return { ok: true }; });
on('DELETE', '/expenses/:id', 'admin', (x) => { tx(() => run('DELETE FROM expenses WHERE id=?', x.params[0])); return { ok: true }; });

const accounts = () => all('SELECT a.*, a.opening+COALESCE((SELECT SUM(amount) FROM account_moves WHERE account_id=a.id),0) balance FROM accounts a ORDER BY a.id');
const accRow = (b) => ({ name: c.str(b.name, 'Name', 60, true), kind: c.oneOf(b.kind || 'bank', 'Type', ['cash', 'bank']), opening: c.money(b.opening, 'Opening balance', { min: -1e13 }) });
on('GET', '/accounts', 'admin', accounts);
on('GET', '/accounts/:id', 'admin', (x) => ({ ...(accounts().find((a) => a.id === +x.params[0]) || fail('Account not found', 404)), moves: all('SELECT * FROM account_moves WHERE account_id=? ORDER BY date', x.params[0]) }));
on('POST', '/accounts', 'admin', (x) => ({ id: tx(() => insert('accounts', accRow(x.body))) }));
on('PUT', '/accounts/:id', 'admin', (x) => { tx(() => update('accounts', x.params[0], accRow(x.body))); return { ok: true }; });
on('POST', '/transfers', 'admin', (x) => {
  const b = x.body, from = b.from_id ? acc(b.from_id) : null, to = b.to_id ? acc(b.to_id) : null;
  if (!from && !to || from === to) fail('Choose two different accounts');
  return { id: tx(() => insert('transfers', { date: c.date(b.date), from_id: from, to_id: to, amount: c.money(b.amount, 'Amount', { min: 1 }), notes: c.str(b.notes, 'Notes', 200) })) };
});

on('GET', '/reports/:w', 'admin', (x) => R.report(x.params[0], range(x.query)));

/* ---------- settings, users, backup ---------- */
const image = (v, label) => { const s = String(v || ''); if (s && (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s) || s.length > 400_000)) fail(`${label} must be a PNG, JPG or WebP picture under 300 KB`); return s; };
function business(b) {
  const g = c.gstin(b.gstin), regType = c.oneOf(b.regType || 'regular', 'GST registration', ['regular', 'composition', 'unregistered']), st = c.state(b.state || g.slice(0, 2), 'State', true);
  if (regType !== 'unregistered' && !g) fail('Enter your GSTIN, or choose “Not registered for GST”');
  if (g && st !== g.slice(0, 2)) fail('State does not match the GSTIN');
  return { name: c.str(b.name, 'Business name', 120, true), gstin: regType === 'unregistered' ? '' : g, state: st, regType, address: c.str(b.address, 'Address', 500), phone: c.str(b.phone, 'Phone', 40), email: c.str(b.email, 'Email', 120), logo: image(b.logo, 'Logo'), signature: image(b.signature, 'Signature') };
}
const list = (v, label) => { if (!Array.isArray(v)) fail(`${label} is not valid`); return [...new Set(v.map((s) => c.str(s, label, 40)).filter(Boolean))].slice(0, 60); };
const savers = {
  business,
  bank: (b) => { const upi = c.str(b.upi, 'UPI ID', 80); if (upi && !/^[\w.-]+@[\w.-]+$/.test(upi)) fail('UPI ID should look like name@bank'); return { name: c.str(b.name, 'Bank name', 80), account: c.str(b.account, 'Account number', 30), ifsc: c.str(b.ifsc, 'IFSC', 11).toUpperCase(), upi }; },
  invoice: (b) => ({ theme: c.oneOf(b.theme, 'Layout', ['classic', 'modern', 'thermal']), color: /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : fail('Colour is not valid'), terms: c.str(b.terms, 'Terms', 1000), footer: c.str(b.footer, 'Footer', 200), showBank: !!b.showBank, showQr: !!b.showQr, roundOff: !!b.roundOff }),
  numbering: (b) => { const o = {}, seen = new Set(); for (const t of Object.keys(DOC_TYPES)) { const v = b[t] || {}, prefix = c.str(v.prefix, 'Prefix', 4).toUpperCase() || DOC_TYPES[t].prefix;
    if (!/^[A-Z0-9-]+$/.test(prefix)) fail('Prefixes can only use letters, digits and -'); if (seen.has(prefix)) fail(`Prefix ${prefix} is used twice`); seen.add(prefix); o[t] = { prefix, start: Math.max(1, c.num(v.start, 'Next number', 0, 99999)), startFy: financialYear(today()) }; } return o; },
  customFields: (b) => list(b, 'Extra field').slice(0, 8),
  stock: (b) => ({ blockNegative: !!b.blockNegative }),
  lists: (b) => ({ units: list(b.units, 'Unit').map((u) => u.slice(0, 12)), expenses: list(b.expenses, 'Expense category'), modes: list(b.modes, 'Payment mode').map((m) => m.slice(0, 30)) }),
};
on('PUT', '/settings/:w', 'admin', (x) => { const k = x.params[0]; if (!Object.hasOwn(savers, k)) fail('Unknown setting'); tx(() => setSetting(k, savers[k](x.body.value))); return settings()[k]; });
on('GET', '/users', 'admin', () => all('SELECT id,name,username,role,active FROM users ORDER BY id'));
on('POST', '/users', 'admin', async (x) => {
  const b = x.body, row = { name: c.str(b.name, 'Name', 80, true), username: c.str(b.username, 'Username', 40, true), role: c.oneOf(b.role, 'Role', ['admin', 'staff']), pass: await A.hashPassword(b.password) };
  if (get('SELECT 1 x FROM users WHERE username=?', row.username)) fail('That username is taken');
  return { id: tx(() => insert('users', row)) };
});
on('PUT', '/users/:id', 'admin', async (x) => {
  const id = +x.params[0], b = x.body, row = { name: c.str(b.name, 'Name', 80, true), role: c.oneOf(b.role, 'Role', ['admin', 'staff']), active: c.bool(b.active) };
  if (id === x.user.id && (row.role !== 'admin' || !row.active)) fail('You cannot remove your own admin access');
  if (b.password) row.pass = await A.hashPassword(b.password);
  tx(() => { update('users', id, row); if ((b.password || !row.active) && id !== x.user.id) run('DELETE FROM sessions WHERE user_id=?', id); });
  return { ok: true };
});
on('GET', '/backup', 'admin', (x) => { x.file(`billing-backup-${today()}.db`, backupBytes()); });
on('POST', '/restore', 'admin', (x) => { restoreBytes(x.raw); x.setSession(''); return { ok: true }; });
