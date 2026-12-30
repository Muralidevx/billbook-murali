import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gstinChecksum } from '../public/js/gst.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gst-'));
process.env.DATA_DIR = dir; process.env.PORT = '0'; process.env.SETUP_KEY = 'k';
const { server } = await import('../server.js');
if (!server.listening) await new Promise((r) => server.once('listening', r));
const base = `http://localhost:${server.address().port}/api`;
const G = (p) => p + gstinChecksum(p);
const jar = { admin: '', staff: '' };
async function call(method, url, body, { as = 'admin', header = true } = {}) {
  const r = await fetch(base + url, { method, headers: { ...(header && { 'x-app': '1' }), cookie: jar[as] || '' }, body: body instanceof Uint8Array ? body : body && JSON.stringify(body) });
  const set = r.headers.get('set-cookie'); if (set) jar[as] = set.split(';')[0];
  const buf = Buffer.from(await r.arrayBuffer()); let data; try { data = JSON.parse(buf); } catch { data = buf; }
  return { status: r.status, data };
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const no = async (re, ...a) => { const r = await call(...a); assert.ok(r.status >= 400, 'should be refused'); assert.match(r.data.error, re); };
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

const id = {}, date = '2026-06-10';
const line = (item, qty, rate, extra = {}) => ({ item_id: id[item], name: item, hsn: '6109', unit: 'PCS', qty, rate, gst: 18, ...extra });
const biz = { name: 'Test Traders', gstin: G('33ABCDE1234F1Z'), state: '33', regType: 'regular' };

before(async () => {
  assert.equal((await ok('GET', '/me')).setup, true);
  const user = { name: 'Owner', username: 'owner', password: 'test-pass-1', business: biz };
  await no(/Setup key/, 'POST', '/setup', { ...user, key: 'x' });
  await no(/Setup key/, 'POST', '/setup', { ...user, key: '' });
  for (let i = 0; i < 12; i++) await no(/state/i, 'POST', '/setup', { key: 'k', business: {} });
  await ok('POST', '/setup', { ...user, key: ' `K` ' });
  await no(/already done/, 'POST', '/setup', { ...user, key: 'k' });
  id.shirt = (await ok('POST', '/items', { name: 'Shirt', hsn: '6109', gst: 18, sale_price: 10000, purchase_price: 6000, opening_qty: 10, min_qty: 5, code: 'S1' })).id;
  id.local = (await ok('POST', '/parties', { name: 'Local Shop', gstin: G('33AAAAA1111A1Z') })).id;
  id.far = (await ok('POST', '/parties', { name: 'Mumbai Buyer', state: '27' })).id;
  id.sup = (await ok('POST', '/parties', { name: 'Supplier', kind: 'supplier', gstin: G('33BBBBB2222B1Z') })).id;
});

test('purchase raises stock, payable and average cost', async () => {
  id.pur = (await ok('POST', '/docs', { type: 'purchase', date: '2026-06-01', party_id: id.sup, supplier_ref: 'B1', lines: [line('shirt', 10, 8000)] })).id;
  assert.equal((await ok('GET', `/items/${id.shirt}`)).stock, 20);
  assert.equal((await ok('GET', `/parties/${id.sup}`)).balance, -94400);
  await no(/already entered/, 'POST', '/docs', { type: 'purchase', date, party_id: id.sup, supplier_ref: 'B1', lines: [line('shirt', 1, 1000)] });
});
test('estimate to challan to invoice moves stock once', async () => {
  const est = (await ok('POST', '/docs', { type: 'estimate', date, party_id: id.local, lines: [line('shirt', 4, 10000)] })).id;
  assert.equal((await ok('GET', `/items/${id.shirt}`)).stock, 20);
  const ch = (await ok('POST', '/docs', { type: 'challan', ref_id: est, date, party_id: id.local, lines: [line('shirt', 4, 10000)] })).id;
  assert.equal((await ok('GET', `/items/${id.shirt}`)).stock, 16);
  id.inv = (await ok('POST', '/docs', { type: 'sale', ref_id: ch, date, party_id: id.local, lines: [line('shirt', 4, 10000)] })).id;
  assert.equal((await ok('GET', `/items/${id.shirt}`)).stock, 16);
  await no(/already converted/, 'POST', '/docs', { type: 'sale', ref_id: ch, date, party_id: id.local, lines: [line('shirt', 4, 10000)] });
  const d = await ok('GET', `/docs/${id.inv}`);
  assert.equal(d.number, 'INV/26-27/0001'); assert.equal(d.total, 47200); assert.equal(d.cgst, 3600); assert.equal(d.lines[0].cost, 7000);
});
test('payments: oldest first, no overpaying, advance and cancel', async () => {
  const pay = { dir: 'in', date, account_id: 1, party_id: id.local };
  await no(/Only/, 'POST', '/payments', { ...pay, amount: 99999, allocations: [{ doc_id: id.inv, amount: 99999 }] });
  const p = (await ok('POST', '/payments', { ...pay, amount: 50000 })).id;
  assert.equal((await ok('GET', `/docs/${id.inv}`)).due, 0);
  assert.equal((await ok('GET', `/parties/${id.local}`)).balance, -2800);
  const inv2 = (await ok('POST', '/docs', { type: 'sale', date, party_id: id.local, lines: [line('shirt', 1, 10000)] })).id;
  assert.equal((await ok('POST', `/docs/${inv2}/advance`)).used, 2800);
  assert.equal((await ok('GET', `/docs/${inv2}`)).due, 9000);
  await no(/cannot go below/, 'PUT', `/docs/${inv2}`, { date, party_id: id.local, lines: [line('shirt', 1, 1000)] });
  await ok('POST', `/docs/${inv2}/cancel`);
  await ok('POST', `/payments/${p}/cancel`);
  assert.equal((await ok('GET', `/docs/${id.inv}`)).due, 47200);
  assert.equal((await ok('GET', `/parties/${id.local}`)).balance, 47200);
});
test('returns are limited and lower the invoice balance', async () => {
  const b = { type: 'credit_note', ref_id: id.inv, date, party_id: id.local };
  await no(/more than/, 'POST', '/docs', { ...b, lines: [line('shirt', 9, 10000)] });
  await ok('POST', '/docs', { ...b, lines: [line('shirt', 1, 10000)] });
  assert.equal((await ok('GET', `/docs/${id.inv}`)).due, 35400);
  assert.equal((await ok('GET', `/items/${id.shirt}`)).stock, 17);
  await no(/first/, 'POST', `/docs/${id.inv}/cancel`);
});
test('walk-in sale must be paid in full and reaches the cash account', async () => {
  const b = { type: 'sale', date, lines: [line('shirt', 1, 11800, { incl: true })] };
  await no(/walk-in/i, 'POST', '/docs', b);
  await ok('POST', '/docs', { ...b, payment: { amount: 11800, account_id: 1, mode: 'Cash' } });
  assert.equal((await ok('GET', '/accounts'))[0].balance, 11800);
});
test('GST reports', async () => {
  await ok('POST', '/docs', { type: 'sale', date, party_id: id.far, lines: [line('shirt', 10, 1000000)] });
  const r1 = (await ok('GET', '/reports/gstr1?from=2026-06-01&to=2026-06-30')).sections, t = (re) => r1.find((s) => re.test(s.title));
  assert.equal(t(/B2B, customers/).total.taxable, 40000);
  assert.equal(t(/B2C large, other/).total.igst, 1800000);
  assert.equal(t(/B2C small/).total.taxable, 10000);
  assert.equal(t(/customers with GSTIN$/).rows.length + t(/9B: credit notes, customers/).rows.length, 2);
  const r3 = (await ok('GET', '/reports/gstr3b?from=2026-06-01&to=2026-06-30')).sections, pay = r3.at(-1).rows;
  assert.equal(r3[0].rows[0].taxable, 10040000);
  const cash = pay.find((r) => /cash$/.test(r.name) && /^To pay/.test(r.name));
  // output CGST/SGST 36.00 each is covered by credit of 72.00 each; the 36.00 left in each then reduces IGST of 18,000
  assert.deepEqual([cash.igst, cash.cgst, cash.sgst], [1800000 - 3600 - 3600, 0, 0]);
});
test('every report loads', async () => {
  for (const r of ['sales', 'purchases', 'profit', 'daybook', 'outstanding', 'parties', 'stock', 'lowstock', 'items', 'expenses', 'gstr1', 'gstr2', 'gstr3b']) await ok('GET', `/reports/${r}?from=2026-04-01&to=2027-03-31`);
  await ok('GET', '/dashboard');
});
test('profit uses the cost on the day of sale', async () => {
  const s = (await ok('GET', '/reports/profit?from=2026-06-10&to=2026-06-10')).sections;
  // sold 4-1 to local, 1 walk-in, 10 far = 14 at cost 70.00
  assert.equal(s[0].rows[2].amount, -98000);
});
test('share link shows the bill but not cost', async () => {
  const { token } = await ok('POST', `/docs/${id.inv}/share`);
  const r = await ok('GET', `/public/${token}`, null, { as: 'nobody' });
  assert.equal(r.doc.total, 47200); assert.equal(JSON.stringify(r).includes('"cost"'), false);
  assert.equal((await call('GET', '/public/nope', null, { as: 'nobody' })).status, 404);
});
test('staff limits, sign-in needed, cross-site blocked', async () => {
  await ok('POST', '/users', { name: 'Biller', username: 'biller', password: 'test-pass-2', role: 'staff' });
  await ok('POST', '/login', { username: 'biller', password: 'test-pass-2' }, { as: 'staff' });
  for (const u of ['/dashboard', '/reports/profit', '/accounts', `/docs/${id.pur}`, `/parties/${id.sup}`, '/backup']) assert.equal((await call('GET', u, null, { as: 'staff' })).status, 403, u);
  assert.equal((await ok('GET', '/items', null, { as: 'staff' }))[0].purchase_price, undefined);
  assert.equal((await call('GET', '/items', null, { as: 'nobody' })).status, 401);
  assert.equal((await call('POST', '/docs', {}, { header: false })).status, 403);
});
test('loose and box sales share one stock count', async () => {
  const item = { name: 'Screw', hsn: '7318', gst: 18, unit: 'PCS', alt_unit: 'BOX', alt_factor: 100, sale_price: 200, purchase_price: 100, opening_qty: 50 };
  await no(/second unit/i, 'POST', '/items', { ...item, alt_unit: 'PCS' });
  id.screw = (await ok('POST', '/items', item)).id;
  const L = (unit, qty, rate) => ({ ...line('screw', qty, rate), hsn: '7318', unit }), stock = async () => (await ok('GET', `/items/${id.screw}`)).stock;
  await ok('POST', '/docs', { type: 'purchase', date: '2026-07-01', party_id: id.sup, lines: [L('BOX', 2, 10000)] });
  assert.equal(await stock(), 250);
  const inv = (await ok('POST', '/docs', { type: 'sale', date: '2026-07-02', party_id: id.local, lines: [L('BOX', 1, 18000), L('PCS', 30, 200)] })).id;
  assert.equal(await stock(), 120);
  assert.deepEqual((await ok('GET', `/docs/${inv}`)).lines.map((l) => l.cost), [10000, 100]);
  await ok('POST', '/docs', { type: 'credit_note', ref_id: inv, date: '2026-07-03', party_id: id.local, lines: [L('PCS', 10, 180)] });
  assert.equal(await stock(), 130);
  const p = (await ok('GET', '/reports/items?from=2026-07-01&to=2026-07-31')).sections[0].rows[0];
  assert.deepEqual([p.qty, p.cost], [120, 12000]);
  const h = (await ok('GET', '/reports/gstr1?from=2026-07-01&to=2026-07-31')).sections.find((s) => /HSN summary, B2B/.test(s.title)).rows;
  assert.deepEqual(h.map((r) => [r.unit, r.qty]), [['PCS', 120]]);
});
test('composition dealer issues a bill of supply without tax', async () => {
  await ok('PUT', '/settings/business', { value: { ...biz, regType: 'composition' } });
  const d = await ok('GET', `/docs/${(await ok('POST', '/docs', { type: 'sale', date, party_id: id.local, lines: [line('shirt', 1, 10000)] })).id}`);
  assert.deepEqual([d.total, d.cgst, d.tax_mode], [10000, 0, 'composition']);
  await ok('PUT', '/settings/business', { value: biz });
});
test('backup and restore', async () => {
  const file = new Uint8Array(await ok('GET', '/backup'));
  await ok('POST', '/parties', { name: 'Added later' });
  await no(/not a backup/, 'POST', '/restore', new Uint8Array(100));
  await ok('POST', '/restore', file);
  await ok('POST', '/login', { username: 'owner', password: 'test-pass-1' });
  assert.equal((await ok('GET', '/parties')).some((p) => p.name === 'Added later'), false);
});
test('repeated wrong passwords are blocked', async () => {
  let last; for (let i = 0; i < 10; i++) last = await call('POST', '/login', { username: 'owner', password: 'nope' }, { as: 'x' });
  assert.equal(last.status, 429);
});
