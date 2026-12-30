// Fills an EMPTY data folder with sample data: npm run demo
import crypto from 'node:crypto';
import * as DB from './db.js';
import { saveDoc, savePayment } from './docs.js';
import { hashPassword } from './auth.js';
import { gstinChecksum } from '../public/js/gst.js';
await DB.init();
if (DB.get('SELECT 1 x FROM users')) { console.error('This data folder is already in use. Set DATA_DIR to a new folder.'); process.exit(1); }
const G = (s) => s + gstinChecksum(s), t = DB.today(), ago = (n) => new Date(Date.parse(t) - n * 864e5).toISOString().slice(0, 10), user = { name: 'Demo' };
const password = process.env.DEMO_PASSWORD || crypto.randomBytes(6).toString('base64url'), pass = await hashPassword(password);
DB.tx(() => {
  DB.insert('users', { name: 'Demo Owner', username: 'demo', pass, role: 'admin' });
  DB.setSetting('business', { name: 'Demo Hardware', gstin: G('33ABCDE1234F1Z'), state: '33', address: '14 Sample Street\nMadurai 625001', phone: '90000 00000', email: 'shop@example.com', regType: 'regular' });
  DB.setSetting('bank', { name: 'Sample Bank, Madurai', account: '000000000000', ifsc: 'SMPL0000001', upi: 'demo@example' });
  DB.setSetting('customFields', ['Vehicle no.', 'E-way bill no.', 'Site']);
  const P = (name, kind, gst, state, phone, price_type = 'retail') => DB.insert('parties', { name, kind, gstin: gst ? G(gst) : '', state, phone, address: 'Sample address', credit_days: 15, price_type });
  const c = [P('Anbu Constructions', 'customer', '33AAACA1111A1Z', '33', '9000000001', 'trade'), P('Bengaluru Builders', 'customer', '29AAACB2222B1Z', '29', '9000000002', 'trade'), P('Kavitha R', 'customer', '', '33', '9000000003')], s = P('Sample Building Supplies', 'supplier', '33AAACE3333E1Z', '33', '9000000004');
  // Prices and GST rates are samples. Check your own rates with your accountant.
  const I = (name, code, hsn, category, unit, sale, trade, buy, gst, open, min, alt_unit = '', alt_factor = 0) => ({ id: DB.insert('items', { name, code, hsn, category, unit, sale_price: Math.round(sale * 100), trade_price: Math.round(trade * 100), purchase_price: Math.round(buy * 100), gst, opening_qty: open, min_qty: min, alt_unit, alt_factor, kind: unit === 'NOS' ? 'service' : 'goods' }), name, hsn, unit, gst, trade: Math.round(trade * 100), sale: Math.round(sale * 100), buy: Math.round(buy * 100) });
  const i = [I('Cement OPC 53, 50 kg', '890001', '2523', 'Cement', 'BAG', 340, 325, 290, 18, 200, 100), I('TMT rod 12 mm', '890002', '7214', 'Steel', 'KG', 62, 59, 53, 18, 3000, 1000, 'TON', 1000), I('PVC pipe 1 inch, 10 ft', '890003', '3917', 'Pipes and fittings', 'PCS', 165, 150, 118, 18, 120, 40, 'BUNDLE', 10),
    I('Wood screw 1.5 inch', '890004', '7318', 'Fasteners', 'PCS', 2, 1.6, 0.9, 18, 5000, 1000, 'BOX', 100), I('Exterior emulsion white, 20 L', '890005', '3209', 'Paint', 'PCS', 4200, 3950, 3300, 18, 12, 15), I('Brass door hinge 4 inch', '890006', '8302', 'Door fittings', 'PCS', 95, 85, 58, 18, 150, 40, 'BOX', 12), I('River sand', '890007', '2505', 'Sand and jelly', 'CFT', 60, 56, 44, 5, 800, 200), I('Delivery to site', '', '9965', 'Services', 'NOS', 500, 500, 0, 18, 0, 0)];
  const L = (n, qty, how = 'trade') => ({ item_id: i[n].id, name: i[n].name, hsn: i[n].hsn, unit: i[n].unit, gst: i[n].gst, qty, rate: i[n][how] });
  DB.update('accounts', 2, { opening: 20000000 });
  for (let m = 5; m >= 0; m--) {
    saveDoc({ type: 'purchase', date: ago(m * 30 + 8), party_id: s, supplier_ref: `SB-${100 + m}`, lines: [L(0, 150, 'buy'), L(1, 900, 'buy'), L(2, 40, 'buy'), L(5, 24, 'buy')] }, user);
    saveDoc({ type: 'sale', date: ago(m * 30 + 5), due_date: ago(m * 30 - 10), party_id: c[0], custom: { Site: 'Sample site, Anna Nagar' }, lines: [L(0, 130 - m * 8), L(1, 600), { ...L(3, 4), unit: 'BOX', rate: 16000 }] }, user);
    saveDoc({ type: 'sale', date: ago(m * 30 + 3), due_date: ago(m * 30 - 12), party_id: c[1], custom: { 'Vehicle no.': 'TN 00 AB 0000' }, lines: [L(1, 500 - m * 30), L(2, 30), L(5, 20)] }, user);
    DB.insert('expenses', { date: ago(m * 30 + 2), category: 'Rent', amount: 1200000, account_id: 2 });
    if (m) { savePayment({ dir: 'in', date: ago(m * 30 - 6), party_id: c[0], account_id: 2, mode: 'UPI', amount: 7500000 }, user); savePayment({ dir: 'out', date: ago(m * 30 - 4), party_id: s, account_id: 2, mode: 'Bank transfer', amount: 9000000 }, user); savePayment({ dir: 'in', date: ago(m * 30 - 5), party_id: c[1], account_id: 2, mode: 'Bank transfer', amount: 3500000 }, user); }
  }
  saveDoc({ type: 'estimate', date: t, party_id: c[2], lines: [L(0, 20, 'sale'), L(6, 100, 'sale'), L(7, 1, 'sale')] }, user);
});
console.log(`Sample data is ready. Sign in as "demo" with password "${password}"`);
process.exit(0);
