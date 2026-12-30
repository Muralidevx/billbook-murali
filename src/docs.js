import crypto from 'node:crypto';
import { all, get, run, insert, update, tx, settings, AppError } from './db.js';
import { calcDoc, DOC_TYPES, CONVERTS, financialYear } from '../public/js/gst.js';
import * as c from './check.js';

const fail = (m, s) => { throw new AppError(m, s); };
const rupees = (p) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
export const NOTES = ['credit_note', 'debit_note'];

export function nextNumber(type, date, s = settings()) {
  const fy = financialYear(date), cfg = s.numbering[type] || {};
  const max = get('SELECT MAX(seq) m FROM docs WHERE type=? AND fy=?', type, fy).m || 0;
  const seq = Math.max(max + 1, cfg.startFy === fy ? cfg.start || 1 : 1);
  return { fy, seq, number: `${cfg.prefix || DOC_TYPES[type].prefix}/${fy}/${String(seq).padStart(4, '0')}` };
}

export const stockOf = (id) => {
  const r = get('SELECT i.opening_qty + COALESCE((SELECT SUM(qty) FROM stock_moves WHERE item_id=i.id),0) q FROM items i WHERE i.id=?', id);
  return r ? Math.round(r.q * 1000) / 1000 : 0;
};

/** Average cost of one unit in paise. Without input credit (not a regular GST dealer) the tax paid is part of the cost. */
export function avgCost(item, regular) {
  const p = get(`SELECT COALESCE(SUM(l.qty*l.factor),0) q, COALESCE(SUM(l.taxable),0) t, COALESCE(SUM(l.cgst+l.sgst+l.igst+l.cess),0) x
    FROM doc_lines l JOIN docs d ON d.id=l.doc_id WHERE l.item_id=? AND d.type='purchase' AND d.status<>'cancelled'`, item.id);
  const open = Math.max(0, item.opening_qty), qty = open + p.q;
  return qty > 0 ? Math.round((open * item.purchase_price + p.t + (regular ? 0 : p.x)) / qty) : item.purchase_price;
}

export function getDoc(id) {
  const d = get('SELECT d.*, x.paid, x.due FROM docs d JOIN doc_due x ON x.id=d.id WHERE d.id=?', id) || fail('Document not found', 404);
  d.custom = JSON.parse(d.custom);
  d.lines = all('SELECT * FROM doc_lines WHERE doc_id=? ORDER BY id', id);
  d.ref = d.ref_id ? get('SELECT id,type,number,date FROM docs WHERE id=?', d.ref_id) : null;
  d.children = all('SELECT id,type,number,date,total,status FROM docs WHERE ref_id=? ORDER BY id', id);
  d.payments = all(`SELECT p.id,p.number,p.date,p.mode,p.ref,a.amount FROM allocations a JOIN payments p ON p.id=a.payment_id WHERE a.doc_id=? AND p.status='ok'`, id);
  return d;
}

export function saveDoc(b, user, id = null) {
  return tx(() => {
    const s = settings(), biz = s.business;
    const old = id ? getDoc(id) : null;
    const type = old ? old.type : c.oneOf(b.type, 'Document type', Object.keys(DOC_TYPES));
    const T = DOC_TYPES[type], selling = T.side === 'sale';
    if (old && old.status !== 'open') fail(`This document is ${old.status} and cannot be changed`);
    if (!biz.state) fail('Set your business state in Settings first. It decides CGST/SGST or IGST.');

    const date = c.date(b.date);
    const due = c.date(b.due_date, 'Due date', false);
    if (due && due < date) fail('Due date is before the document date');
    const party = b.party_id ? get('SELECT * FROM parties WHERE id=?', b.party_id) || fail('Party not found') : null;
    if (!party && type !== 'sale' && type !== 'estimate') fail(selling ? 'Choose a customer' : 'Choose a supplier');
    if (old && old.party_id !== (party?.id ?? null) && (old.paid || old.children.length)) fail('The party cannot be changed after a payment or return is recorded');

    // Link to the source document
    let ref = null;
    const refId = old ? old.ref_id : b.ref_id;
    if (refId) {
      ref = getDoc(refId);
      if (!CONVERTS[ref.type]?.includes(type)) fail(`A ${DOC_TYPES[ref.type].name.toLowerCase()} cannot become a ${T.name.toLowerCase()}`);
      if (!old && ref.status !== 'open') fail(`${ref.number} is already ${ref.status}`);
      if (NOTES.includes(type) && ref.party_id !== (party?.id ?? null)) fail(`A return must be for the same party as ${ref.number}`);
      if (NOTES.includes(type) && date < ref.date) fail(`A return cannot be dated before ${ref.number}`);
    }

    const partyState = party ? party.state || biz.state : c.state(b.pos) || biz.state;
    const pos = selling ? c.state(b.pos) || partyState : biz.state;
    const inter = selling ? pos !== biz.state : partyState !== biz.state;
    const taxed = !selling || biz.regType === 'regular';
    const rcm = c.bool(b.rcm);

    if (!Array.isArray(b.lines) || !b.lines.length) fail('Add at least one item');
    if (b.lines.length > 300) fail('Too many lines on one document (300 at most)');
    const lines = b.lines.map((l, i) => {
      const n = `Line ${i + 1}`;
      const item = l.item_id ? get('SELECT * FROM items WHERE id=?', l.item_id) || fail(`${n}: item not found`) : null;
      const qty = c.num(l.qty, `${n} quantity`);
      if (qty <= 0) fail(`${n}: quantity must be more than zero`);
      return {
        item, item_id: item?.id ?? null, name: c.str(l.name, `${n} name`, 200, true), descr: c.str(l.descr, `${n} description`, 500), hsn: c.str(l.hsn, `${n} HSN`, 8),
        unit: c.str(l.unit, `${n} unit`, 12), factor: item?.alt_unit && l.unit === item.alt_unit ? item.alt_factor : 1, qty, rate: c.money(l.rate, `${n} rate`), incl: c.bool(l.incl), disc_pct: c.num(l.disc_pct, `${n} discount`, 0, 100),
        gst: taxed ? c.num(l.gst, `${n} GST`, 0, 40) : 0, cess_pct: taxed ? c.num(l.cess_pct, `${n} cess`, 0, 400) : 0,
      };
    });
    const discount = c.money(b.discount, 'Discount');
    const r = calcDoc({ lines, discount, inter, taxed, rcm: !!rcm, roundOff: b.round_off !== false });
    if (discount > r.subtotal) fail('Discount is more than the bill amount');
    if (r.total <= 0 && type !== 'challan') fail('The total must be more than zero');

    if (old && r.total < old.paid) fail(`${rupees(old.paid)} is already paid on this document, so the total cannot go below that`);
    if (ref && NOTES.includes(type)) {
      const returned = ref.children.filter((x) => x.id !== id && x.status !== 'cancelled').reduce((a, x) => a + x.total, 0);
      if (returned + r.total > ref.total + 100) fail(`Returns would be more than ${ref.number} (${rupees(ref.total)}, ${rupees(returned)} already returned)`);
    }
    if (old) {
      const returned = old.children.filter((x) => NOTES.includes(x.type) && x.status !== 'cancelled').reduce((a, x) => a + x.total, 0);
      if (returned > r.total) fail('The total cannot go below the returns already made');
    }

    const custom = {};
    for (const f of s.customFields) { const v = c.str(b.custom?.[f], f, 200); if (v) custom[f] = v; }
    const num = old ? { fy: old.fy, seq: old.seq, number: old.number } : nextNumber(type, date, s);
    if (old && financialYear(date) !== old.fy) fail(`Date must stay in financial year ${old.fy}, because ${old.number} belongs to it`);
    const supplierRef = c.str(b.supplier_ref, 'Supplier bill no.', 40);
    if (type === 'purchase' && supplierRef && get(`SELECT 1 x FROM docs WHERE type='purchase' AND party_id=? AND supplier_ref=? AND fy=? AND status<>'cancelled' AND id<>?`, party.id, supplierRef, num.fy, id ?? 0))
      fail(`Bill ${supplierRef} from ${party.name} is already entered`);

    const row = {
      type, ...num, date, due_date: due, party_id: party?.id ?? null, party_name: party?.name || c.str(b.party_name, 'Customer name') || 'Cash sale',
      party_phone: party?.phone ?? c.str(b.party_phone, 'Phone', 20), party_gstin: party?.gstin || '', party_state: partyState, party_address: party?.address || '',
      ship_address: c.str(b.ship_address, 'Shipping address', 500), pos, inter: inter ? 1 : 0, supplier_ref: supplierRef, ref_id: ref?.id ?? null,
      tax_mode: taxed ? 'regular' : biz.regType, rcm, subtotal: r.subtotal, discount: r.discount, taxable: r.taxable, cgst: r.cgst, sgst: r.sgst, igst: r.igst,
      cess: r.cess, round_off: r.round_off, total: r.total, notes: c.str(b.notes, 'Notes', 1000), custom: JSON.stringify(custom),
    };
    // Cost is fixed at the time of sale so later purchases do not change past profit.
    const oldCost = new Map((old?.lines || ref?.type === 'sale' && ref.lines || []).map((l) => [l.item_id, l.cost / l.factor]));
    if (old) { update('docs', id, row); run('DELETE FROM doc_lines WHERE doc_id=?', id); }
    else id = insert('docs', { ...row, created_by: user.name });
    lines.forEach(({ item, ...l }, i) => {
      const cost = item?.kind === 'goods' && selling ? Math.round((oldCost.get(item.id) ?? avgCost(item, biz.regType === 'regular')) * l.factor) : 0;
      insert('doc_lines', { doc_id: id, ...l, ...r.lines[i], cost });
    });
    if (ref && !old && !NOTES.includes(type)) update('docs', ref.id, { status: 'converted' });

    if (s.stock.blockNegative && T.stock < 0)
      for (const { item } of lines) if (item?.kind === 'goods' && stockOf(item.id) < 0) fail(`Not enough stock of ${item.name}`);

    if (!old && b.payment?.amount) {
      const dir = { sale: 'in', debit_note: 'in', purchase: 'out', credit_note: 'out' }[type] || fail('Payments cannot be added to this document');
      savePayment({ ...b.payment, dir, date, party_id: party?.id, allocations: [{ doc_id: id, amount: b.payment.amount }] }, user, id);
    }
    if (type === 'sale' && !party) {
      if (get('SELECT due FROM doc_due WHERE id=?', id).due > 0) fail('A walk-in sale must be fully paid. Choose a customer to sell on credit.');
    }
    return id;
  });
}

export function cancelDoc(id) {
  tx(() => {
    const d = getDoc(id);
    if (d.status === 'cancelled') fail('Already cancelled');
    const live = d.children.filter((x) => x.status !== 'cancelled');
    if (live.length) fail(`Cancel ${live.map((x) => x.number).join(', ')} first`);
    // Money taken with the bill is undone. Other payments stay on the party's account as an advance.
    run(`UPDATE payments SET status='cancelled' WHERE with_doc=?`, id);
    run('DELETE FROM allocations WHERE doc_id=?', id);
    update('docs', id, { status: 'cancelled' });
    if (d.ref_id && !NOTES.includes(d.type)) run(`UPDATE docs SET status='open' WHERE id=? AND status='converted'`, d.ref_id);
  });
}

const paysFor = { in: ['sale', 'debit_note'], out: ['purchase', 'credit_note'] };

/** Leave out `allocations` to settle the oldest unpaid bills first. */
export function savePayment(b, user, withDoc = null) {
  return tx(() => {
    const dir = c.oneOf(b.dir, 'Payment type', ['in', 'out']);
    const date = c.date(b.date), amount = c.money(b.amount, 'Amount', { min: 1 });
    const party = b.party_id ? get('SELECT * FROM parties WHERE id=?', b.party_id) || fail('Party not found') : null;
    if (!party && !withDoc) fail('Choose a party');
    const account = get('SELECT id FROM accounts WHERE id=?', b.account_id ?? 0) || fail('Choose the cash or bank account');
    const fy = financialYear(date);
    const seq = (get('SELECT MAX(seq) m FROM payments WHERE dir=? AND fy=?', dir, fy).m || 0) + 1;
    const id = insert('payments', {
      dir, number: `${dir === 'in' ? 'REC' : 'PAY'}/${fy}/${String(seq).padStart(4, '0')}`, fy, seq, date, party_id: party?.id ?? null, account_id: account.id,
      mode: c.str(b.mode, 'Mode', 30) || 'Cash', ref: c.str(b.ref, 'Reference', 60), amount, notes: c.str(b.notes, 'Notes', 500), with_doc: withDoc, created_by: user.name,
    });
    let left = amount;
    const put = (doc, amt) => { insert('allocations', { payment_id: id, doc_id: doc, amount: amt }); left -= amt; };
    if (b.allocations) {
      for (const a of b.allocations) {
        const amt = c.money(a.amount, 'Amount', { min: 1 });
        const d = get('SELECT d.type,d.party_id,d.number,d.status,d.ref_id,d.total,x.due,x.paid FROM docs d JOIN doc_due x ON x.id=d.id WHERE d.id=?', a.doc_id) || fail('Bill not found');
        if (!paysFor[dir].includes(d.type) || d.status === 'cancelled' || d.party_id !== (party?.id ?? null)) fail(`${d.number} cannot be settled with this payment`);
        // Refund of a linked return: limited by the return itself.
        const max = NOTES.includes(d.type) && d.ref_id ? d.total - d.paid : d.due;
        if (amt > max) fail(`Only ${rupees(max)} is due on ${d.number}`);
        if (amt > left) fail('More is settled than was paid');
        put(a.doc_id, amt);
      }
    } else {
      for (const d of all(`SELECT d.id,x.due FROM docs d JOIN doc_due x ON x.id=d.id WHERE d.party_id=? AND d.type IN(${paysFor[dir].map((t) => `'${t}'`)}) AND x.due>0 ORDER BY d.date,d.id`, party.id)) {
        if (left <= 0) break;
        put(d.id, Math.min(left, d.due));
      }
    }
    return id;
  });
}

/** Use money the party already paid in advance to settle this bill. */
export function applyAdvance(docId) {
  return tx(() => {
    const d = getDoc(docId);
    const dir = d.type === 'sale' ? 'in' : d.type === 'purchase' ? 'out' : fail('Only invoices and bills can use an advance');
    let due = d.due, used = 0;
    if (d.party_id) for (const p of advances(d.party_id, dir)) {
      if (due <= 0) break;
      const amt = Math.min(due, p.free);
      run('INSERT INTO allocations VALUES(?,?,?) ON CONFLICT DO UPDATE SET amount=amount+excluded.amount', p.id, docId, amt);
      due -= amt; used += amt;
    }
    if (!used) fail('There is no unused advance for this party');
    return used;
  });
}
export const advances = (partyId, dir) => all(`SELECT * FROM (SELECT p.id, p.amount-COALESCE((SELECT SUM(amount) FROM allocations WHERE payment_id=p.id),0) free
  FROM payments p WHERE p.party_id=? AND p.dir=? AND p.status='ok' ORDER BY p.date,p.id) WHERE free>0`, partyId, dir);

export function cancelPayment(id) {
  tx(() => {
    const p = get('SELECT * FROM payments WHERE id=?', id) || fail('Payment not found', 404);
    if (!p.party_id) fail('This was paid with a walk-in sale. Cancel the invoice instead.');
    run('DELETE FROM allocations WHERE payment_id=?', id);
    update('payments', id, { status: 'cancelled' });
  });
}

export function shareToken(id) {
  const d = get('SELECT share_token,status FROM docs WHERE id=?', id) || fail('Document not found', 404);
  if (d.share_token) return d.share_token;
  const t = crypto.randomBytes(18).toString('base64url');
  tx(() => update('docs', id, { share_token: t }));
  return t;
}
