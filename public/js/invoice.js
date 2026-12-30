import { html, raw, amt, qty, day } from './ui.js';
import { DOC_TYPES, STATES, amountInWords } from './gst.js';
import qrcode from '/vendor/qrcode.mjs';

export function docTitle(d) {
  if (d.type !== 'sale') return DOC_TYPES[d.type].title;
  if (d.tax_mode === 'unregistered') return 'Invoice';
  return d.tax_mode === 'composition' || d.lines.every((l) => !l.gst) ? 'Bill of Supply' : 'Tax Invoice';
}
function qr(text) { const q = qrcode(0, 'M'); q.addData(text); q.make(); return raw(q.createSvgTag({ cellSize: 3, margin: 0, scalable: true })); }

export function invoice(d, s, theme = s.invoice.theme) {
  const b = s.business, selling = DOC_TYPES[d.type].side === 'sale', taxed = d.tax_mode === 'regular', color = /^#[0-9a-f]{6}$/i.test(s.invoice.color) ? s.invoice.color : '#8a1538';
  const upi = s.bank.upi && s.invoice.showQr && d.type === 'sale' && d.status !== 'cancelled' && d.due > 0
    ? `upi://pay?pa=${encodeURIComponent(s.bank.upi)}&pn=${encodeURIComponent(b.name)}&am=${(d.due / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent(d.number)}` : '';
  const tax = [['CGST', d.cgst], ['SGST', d.sgst], ['IGST', d.igst], ['Cess', d.cess]].filter((t) => t[1]);
  const totals = html`<table class="tot">
    ${d.discount ? html`<tr><td>Subtotal</td><td class="n">${amt(d.subtotal)}</td></tr><tr><td>Discount</td><td class="n">−${amt(d.discount)}</td></tr>` : ''}
    <tr><td>${taxed ? 'Taxable value' : 'Amount'}</td><td class="n">${amt(d.taxable)}</td></tr>
    ${tax.map(([n, v]) => html`<tr><td>${n}${d.rcm ? ' (not in total)' : ''}</td><td class="n">${amt(v)}</td></tr>`)}
    ${d.round_off ? html`<tr><td>Round-off</td><td class="n">${amt(d.round_off)}</td></tr>` : ''}
    <tr class="g"><td>Total</td><td class="n">₹${amt(d.total)}</td></tr>
    ${['sale', 'purchase'].includes(d.type) && d.paid ? html`<tr><td>Paid</td><td class="n">${amt(d.paid)}</td></tr>` : ''}
    ${['sale', 'purchase'].includes(d.type) && d.due && d.due !== d.total ? html`<tr><td>Balance due</td><td class="n">${amt(d.due)}</td></tr>` : ''}</table>`;
  const legal = [d.tax_mode === 'composition' && selling && 'Composition taxable person, not eligible to collect tax on supplies.', d.rcm && 'Tax is payable on reverse charge.'].filter(Boolean);
  const cancelled = d.status === 'cancelled' ? html`<div class="void">CANCELLED</div>` : '';
  const extra = Object.entries(d.custom || {});

  if (theme === 'thermal') return html`<div class="paper thermal">${cancelled}<div class="c"><h2>${b.name}</h2><div>${b.address}</div>${b.phone && html`<div>Ph: ${b.phone}</div>`}${b.gstin && html`<div>GSTIN: ${b.gstin}</div>`}<b>${docTitle(d)}</b></div>
    <div>${d.number}<br>${day(d.date)}<br>${d.party_name}${d.party_gstin && html`<br>GSTIN: ${d.party_gstin}`}${extra.map(([k, v]) => html`<br>${k}: ${v}`)}</div>
    <table><tr><th>Item</th><th class="n">Qty</th><th class="n">Amount</th></tr>${d.lines.map((l) => html`<tr><td>${l.name}${l.hsn && html`<br>HSN ${l.hsn}`}${taxed && html`, GST ${l.gst}%`}</td><td class="n">${qty(l.qty)} ${l.unit}</td><td class="n">${amt(l.total)}</td></tr>`)}</table>
    ${totals}<div class="c">${legal.map((t) => html`<div>${t}</div>`)}${upi && html`<div class="qr">${qr(upi)}</div>Scan to pay`}<div>${s.invoice.footer}</div></div></div>`;

  const showDisc = d.lines.some((l) => l.disc_pct), byHsn = new Map();
  for (const l of d.lines) { const k = `${l.hsn}|${l.gst}`, h = byHsn.get(k) || { hsn: l.hsn, gst: l.gst, taxable: 0, cgst: 0, sgst: 0, igst: 0, cess: 0 }; for (const x of ['taxable', 'cgst', 'sgst', 'igst', 'cess']) h[x] += l[x]; byHsn.set(k, h); }
  return html`<div class="paper ${theme}" style="--c:${color}">${cancelled}
    <div class="top"><div style="display:flex">${b.logo && html`<img src="${b.logo}" alt="">`}<div><h2>${b.name}</h2><div style="white-space:pre-line">${b.address}</div><div>${[b.phone && `Phone ${b.phone}`, b.email].filter(Boolean).join(', ')}</div>${b.gstin && html`<div><b>GSTIN ${b.gstin}</b></div>`}</div></div>
      <div class="r"><div class="ttl">${docTitle(d)}</div>${d.type === 'sale' && html`<div class="lab">Original for recipient</div>`}</div></div>
    <div class="meta"><div><div class="lab">${selling ? 'Bill to' : 'Supplier'}</div><b>${d.party_name}</b><div style="white-space:pre-line">${d.party_address}</div>${d.party_phone && html`<div>Phone ${d.party_phone}</div>`}${d.party_gstin && html`<div>GSTIN ${d.party_gstin}</div>`}</div>
      <div>${d.ship_address && html`<div class="lab">Ship to</div><div style="white-space:pre-line">${d.ship_address}</div>`}${extra.map(([k, v]) => html`<div><span class="lab">${k}</span> ${v}</div>`)}</div>
      <div class="r"><div><span class="lab">Number</span> <b>${d.number}</b></div><div><span class="lab">Date</span> ${day(d.date)}</div>${d.due_date && html`<div><span class="lab">${d.type === 'estimate' ? 'Valid until' : 'Due'}</span> ${day(d.due_date)}</div>`}${d.supplier_ref && html`<div><span class="lab">Supplier bill</span> ${d.supplier_ref}</div>`}${d.ref && html`<div><span class="lab">Against</span> ${d.ref.number}, ${day(d.ref.date)}</div>`}
        ${taxed && html`<div><span class="lab">Place of supply</span> ${d.pos}-${STATES[d.pos]}</div><div><span class="lab">Reverse charge</span> ${d.rcm ? 'Yes' : 'No'}</div>`}</div></div>
    <table><thead><tr><th>#</th><th>Item</th><th>HSN/SAC</th><th class="n">Qty</th><th class="n">Rate</th>${showDisc && html`<th class="n">Disc.</th>`}${taxed && html`<th class="n">Taxable</th><th class="n">GST</th>`}<th class="n">Amount</th></tr></thead>
      <tbody>${d.lines.map((l, i) => html`<tr><td>${i + 1}</td><td><b>${l.name}</b>${l.descr && html`<div class="lab">${l.descr}</div>`}</td><td>${l.hsn}</td><td class="n">${qty(l.qty)} ${l.unit}</td><td class="n">${amt(l.rate)}${l.incl && taxed ? html`<div class="lab">incl. tax</div>` : ''}</td>${showDisc && html`<td class="n">${l.disc_pct ? `${l.disc_pct}%` : ''}</td>`}${taxed && html`<td class="n">${amt(l.taxable)}</td><td class="n">${amt(l.cgst + l.sgst + l.igst + l.cess)}<div class="lab">${l.gst}%${l.cess_pct ? ` + ${l.cess_pct}%` : ''}</div></td>`}<td class="n">${amt(l.total)}</td></tr>`)}</tbody></table>
    <div class="end"><div><div class="lab">Amount in words</div><b>${amountInWords(d.total)}</b>
      ${taxed && tax.length ? html`<table style="margin-top:12px"><thead><tr><th>HSN/SAC</th><th class="n">Taxable</th><th class="n">Rate</th>${tax.map((t) => html`<th class="n">${t[0]}</th>`)}</tr></thead><tbody>${[...byHsn.values()].map((h) => html`<tr><td>${h.hsn || '–'}</td><td class="n">${amt(h.taxable)}</td><td class="n">${h.gst}%</td>${tax.map((t) => html`<td class="n">${amt(h[t[0].toLowerCase()])}</td>`)}</tr>`)}</tbody></table>` : ''}</div>${totals}</div>
    <div class="foot"><div style="display:flex;gap:18px">${upi && html`<div class="qr">${qr(upi)}<div class="lab">Scan to pay by UPI</div></div>`}<div>
      ${selling && s.invoice.showBank && s.bank.account && html`<div class="lab">Bank details</div><div>${s.bank.name}<br>A/c ${s.bank.account}<br>IFSC ${s.bank.ifsc}</div>`}${legal.map((t) => html`<div><b>${t}</b></div>`)}${d.notes && html`<div style="white-space:pre-line;margin-top:6px">${d.notes}</div>`}
      ${selling && s.invoice.terms && html`<div class="lab" style="margin-top:6px">Terms</div><div style="white-space:pre-line">${s.invoice.terms}</div>`}</div></div>
      <div class="r" style="min-width:180px">For <b>${b.name}</b>${b.signature ? html`<img class="sg" src="${b.signature}" alt="">` : raw('<div style="height:46px"></div>')}<div class="lab">Authorised signatory</div></div></div>
    ${selling && s.invoice.footer && html`<div style="text-align:center;margin-top:14px" class="lab">${s.invoice.footer}</div>`}</div>`;
}
