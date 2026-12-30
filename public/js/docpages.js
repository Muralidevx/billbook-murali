import { $, $$, html, app, api, GET, act, toast, rs, amt, qty, day, addDays, paise, rupee, options, table, periodBar, combo, confirmBox, whatsapp } from './ui.js';
import { DOC_TYPES, CONVERTS, STATES, GST_RATES, OLD_RATES, calcDoc } from './gst.js';
import { invoice, docTitle } from './invoice.js';
import { itemForm, partyForm } from './masters.js';
import { paymentForm } from './money.js';

const admin = () => app.user.role === 'admin';
export function statusTag(d) {
  if (d.status === 'cancelled') return html`<span class="tag">Cancelled</span>`;
  if (d.status === 'converted') return html`<span class="tag good">Converted</span>`;
  if (d.type === 'sale' || d.type === 'purchase') {
    if (!d.due) return html`<span class="tag good">Paid</span>`;
    if (d.due_date && d.due_date < app.today) return html`<span class="tag badc">Overdue</span>`;
    return html`<span class="tag warn">${d.due < d.total ? 'Part paid' : 'Unpaid'}</span>`;
  }
  if (d.type.endsWith('note')) return html`<span class="tag">${d.ref_id ? 'Against bill' : d.due ? 'Open' : 'Settled'}</span>`;
  return html`<span class="tag warn">Open</span>`;
}

export async function list(root, [type]) {
  const T = DOC_TYPES[type]; if (!T) throw new Error('That page does not exist.');
  const canAdd = admin() || type !== 'credit_note', bill = type === 'sale' || type === 'purchase';
  root.innerHTML = html`<div class="head"><h1>${T.plural}</h1>${canAdd ? html`<a class="btn main" href="#/new/${type}">New ${T.name.toLowerCase()}</a>` : ''}</div>
    <div class="filters"><input type="search" placeholder="Search number or party" aria-label="Search">${bill ? html`<select id="st" aria-label="Status">${options([['', 'All'], ['due', 'Unpaid'], ['over', 'Overdue'], ['paid', 'Paid'], ['cancelled', 'Cancelled']])}</select>` : ''}<div id="per"></div></div><div id="sum" class="sub" style="margin-bottom:8px"></div><div class="scroll"></div>`;
  let rows = [], t;
  const draw = () => {
    const st = $('#st', root)?.value;
    const r = rows.filter((d) => !st || (st === 'cancelled' ? d.status === st : d.status !== 'cancelled' && (st === 'due' ? d.due : st === 'paid' ? !d.due : d.due && d.due_date && d.due_date < app.today)));
    const live = r.filter((d) => d.status !== 'cancelled'), tot = (k) => rs(live.reduce((s, d) => s + d[k], 0));
    $('#sum', root).innerHTML = live.length ? html`${live.length} for <b>${tot('total')}</b>${bill ? html`, <b>${tot('due')}</b> unpaid` : ''}` : '';
    $('.scroll', root).innerHTML = table([['number', 'Number'], ['date', 'Date', 'date'], ['party_name', T.side === 'sale' ? 'Customer' : 'Supplier'], ...(type === 'purchase' ? [['supplier_ref', 'Supplier bill']] : []), ...(bill ? [['due_date', 'Due', 'date']] : []), ['total', 'Total', 'money'], ...(bill ? [['due', 'Balance', 'money']] : []), ['s', 'Status', '', statusTag]],
      r.map((d) => ({ ...d, href: `#/doc/${d.id}` })), { empty: rows.length || $('input', root).value ? 'Nothing matches these filters.' : html`No ${T.plural.toLowerCase()} in this period.${canAdd ? html`<br><a class="btn" href="#/new/${type}">New ${T.name.toLowerCase()}</a>` : ''}` });
  };
  const load = async () => { rows = await GET('/docs', { type, from: per.from, to: per.to, q: $('input[type=search]', root).value }); draw(); };
  const per = periodBar($('#per', root), 'docs', 'fy', () => load().catch((e) => toast(e.message, true)));
  $('input[type=search]', root).oninput = () => { clearTimeout(t); t = setTimeout(() => load().catch((e) => toast(e.message, true)), 250); };
  if ($('#st', root)) $('#st', root).onchange = draw;
  await load();
}

/* ---------- editor ---------- */
const price = (i, selling, party) => (!selling ? i.purchase_price || 0 : party?.price_type === 'trade' && i.trade_price ? i.trade_price : i.sale_price);
const units = (i) => (i.alt_unit ? { base: i.unit, alt: i.alt_unit, alt_factor: i.alt_factor } : {});
const inBase = (l) => l.qty * (l.alt && l.unit === l.alt ? l.alt_factor : 1);
/** Switch a line between e.g. PCS and BOX, keeping the price per piece. */
const switchUnit = (l, unit) => { if (unit === l.unit) return; l.rate = Math.round(unit === l.alt ? l.rate * l.alt_factor : l.rate / l.alt_factor); l.unit = unit; };
const lineFrom = (i, selling, party) => ({ ...units(i), item_id: i.id, name: i.name, descr: '', hsn: i.hsn, unit: i.unit, qty: 1, rate: price(i, selling, party), incl: selling ? i.sale_incl : 0, disc_pct: 0, gst: i.gst, cess_pct: i.cess, stock: i.kind === 'goods' ? i.stock : null });
export const edit = (root, [id]) => editor(root, [null], { id });

export async function editor(root, [type], q) {
  const src = q.id || q.from ? await GET(`/docs/${q.id || q.from}`) : null, editing = !!q.id;
  if (editing) type = src.type;
  const T = DOC_TYPES[type]; if (!T) throw new Error('That page does not exist.');
  const selling = T.side === 'sale', S = app.settings, biz = S.business, taxed = !selling || biz.regType === 'regular', isNote = type.endsWith('note'), bill = type === 'sale' || type === 'purchase';
  let [parties, items] = await Promise.all([GET('/parties'), GET('/items')]);
  const st = { party: null, party_name: '', party_phone: '', date: app.today, due_date: '', pos: biz.state, supplier_ref: '', rcm: false, discount: 0, round: S.invoice.roundOff, notes: '', ship_address: '', custom: {}, lines: [], ref_id: q.from ? +q.from : null };
  if (src) {
    Object.assign(st, { party: parties.find((p) => p.id === src.party_id) || (src.party_id ? { id: src.party_id, name: src.party_name, state: src.party_state } : null), party_name: src.party_id || src.party_name === 'Cash sale' ? '' : src.party_name, party_phone: src.party_phone, pos: src.pos, rcm: !!src.rcm, discount: src.discount, notes: src.notes, ship_address: src.ship_address, custom: src.custom, lines: src.lines.map((l) => { const i = items.find((x) => x.id === l.item_id); return { ...l, ...(i && units(i)), stock: i?.kind === 'goods' ? i.stock : null }; }) });
    if (editing) Object.assign(st, { date: src.date, due_date: src.due_date, supplier_ref: src.supplier_ref, round: !!src.round_off || src.total % 100 === 0 });
  }
  const payNow = bill && !editing; let paid = 0, full = type === 'sale' && !st.party;
  const inter = () => (selling ? st.pos !== biz.state : (st.party?.state || biz.state) !== biz.state);
  const calc = () => calcDoc({ lines: st.lines, discount: st.discount, inter: inter(), taxed, rcm: st.rcm, roundOff: st.round });
  const rates = [...new Set([...GST_RATES, ...st.lines.map((l) => l.gst), ...(st.date < '2025-09-22' ? OLD_RATES : [])])].sort((a, b) => a - b);

  root.innerHTML = html`<div class="head"><h1>${editing ? `Edit ${src.number}` : `New ${T.name.toLowerCase()}`}</h1><a class="btn" href="${src ? `#/doc/${src.id}` : `#/docs/${type}`}">Cancel</a><button class="btn main" id="save">Save</button></div>
    ${q.from ? html`<p class="sub" style="margin:-10px 0 14px">From ${src.number}</p>` : ''}
    <div class="card"><div class="grid">
      <label class="f">${selling ? 'Customer' : 'Supplier'}<div id="party"><input placeholder="${type === 'sale' ? 'Search, or leave empty for a cash sale' : 'Search by name or phone'}"></div><span class="hint" id="pinfo"></span></label>
      <label class="f" id="walk">Name on bill (optional)<input id="pname" value="${st.party_name}"></label>
      <label class="f">Date<input type="date" id="date" value="${st.date}"></label>
      ${bill || type === 'estimate' ? html`<label class="f">${type === 'estimate' ? 'Valid until' : 'Due date'}<input type="date" id="due" value="${st.due_date}"></label>` : ''}
      ${selling ? html`<label class="f">Place of supply<select id="pos">${options(Object.entries(STATES), st.pos)}</select><span class="hint" id="taxkind"></span></label>` : ''}
      ${type === 'purchase' ? html`<label class="f">Supplier bill no.<input id="sref" value="${st.supplier_ref}" maxlength="40"></label>` : ''}
      ${S.customFields.map((f) => html`<label class="f">${f}<input data-custom="${f}" value="${st.custom[f] || ''}"></label>`)}</div></div>
    <div class="card" style="padding:0"><div class="lines"></div><div style="padding:12px;max-width:520px" id="add"><input ${editing || q.from ? '' : 'data-focus'} placeholder="Add an item: type a name or scan a barcode" aria-label="Add an item"></div></div>
    <div class="under"><div class="card"><div class="grid"><label class="f wide">Notes<textarea id="notes">${st.notes}</textarea></label>${selling ? html`<label class="f wide">Shipping address, if different<textarea id="ship">${st.ship_address}</textarea></label>` : ''}</div>
      ${taxed ? html`<label class="chk"><input type="checkbox" id="rcm">Reverse charge: the buyer pays the GST</label>` : ''}<label class="chk"><input type="checkbox" id="round">Round the total to the nearest rupee</label></div>
      <div class="card sum" id="sum"></div></div>`;
  if ($('#rcm', root)) $('#rcm', root).checked = st.rcm; $('#round', root).checked = st.round;

  const drawParty = () => {
    const p = st.party; $('#party input', root).value = p?.name || ''; $('#walk', root).hidden = !!p || !['sale', 'estimate'].includes(type);
    $('#pinfo', root).textContent = p ? [p.gstin || 'No GSTIN', p.balance ? `${p.balance > 0 ? 'owes you' : 'you owe'} ${rs(Math.abs(p.balance))}` : '', p.credit_limit && p.balance > p.credit_limit ? 'over credit limit' : ''].filter(Boolean).join(', ') : '';
  };
  const setParty = (p) => { for (const l of st.lines) { const i = items.find((x) => x.id === l.item_id), k = i && l.unit === l.alt ? l.alt_factor : 1; if (i && l.rate === Math.round(price(i, selling, st.party) * k)) l.rate = Math.round(price(i, selling, p) * k); } st.party = p; if (p) { if (p.state && selling) { st.pos = p.state; $('#pos', root).value = p.state; } if (p.ship_address && $('#ship', root)) $('#ship', root).value = p.ship_address; if (p.credit_days && $('#due', root)) $('#due', root).value = addDays($('#date', root).value, p.credit_days); if (full) { full = false; paid = 0; } } else if (type === 'sale') full = true; drawParty(); drawLines(); };
  combo($('#party', root), { source: () => parties.filter((p) => (p.kind === 'customer') === selling || !selling && p.kind === 'supplier'), text: (p) => `${p.name} ${p.phone} ${p.gstin}`, label: (p) => ({ main: p.name, side: p.phone }), onPick: setParty, createLabel: `Add ${selling ? 'customer' : 'supplier'}`,
    onCreate: async (name) => { const p = await partyForm({ name, kind: selling ? 'customer' : 'supplier' }); if (p) { parties = await GET('/parties'); setParty(parties.find((x) => x.id === p.id)); } } });
  $('#party input', root).addEventListener('change', (e) => { if (!e.target.value.trim()) setParty(null); });
  $('#party input', root).addEventListener('blur', () => setTimeout(() => { const i = $('#party input', root); if (i && i.value.trim() !== (st.party?.name || '')) { if (i.value.trim()) i.value = st.party?.name || ''; else setParty(null); } }, 200));

  const drawLines = () => {
    $('.lines', root).innerHTML = st.lines.length ? html`<table class="t"><thead><tr><th style="width:27%">Item</th><th>HSN/SAC</th><th class="n">Qty</th><th>Unit</th><th class="n">Rate ₹</th>${taxed ? html`<th>Tax incl.</th>` : ''}<th class="n">Disc. %</th>${taxed ? html`<th>GST</th>` : ''}<th class="n">Amount ₹</th><th></th></tr></thead><tbody>
      ${st.lines.map((l, i) => html`<tr data-i="${i}"><td><input data-k="name" value="${l.name}" aria-label="Item name"><input data-k="descr" value="${l.descr}" placeholder="Description, batch or serial no." aria-label="Description" style="margin-top:3px;font-size:13.5px"><span class="small warn" data-stock></span></td>
        <td><input data-k="hsn" value="${l.hsn}" size="8" aria-label="HSN"></td><td><input data-k="qty" class="n" type="number" step="any" min="0" value="${l.qty}" style="width:84px" aria-label="Quantity"></td><td>${l.alt ? html`<select data-u style="width:96px" aria-label="Unit">${options([l.base, l.alt], l.unit)}</select><span class="small sub" style="white-space:nowrap">1 ${l.alt} = ${qty(l.alt_factor)} ${l.base}</span>` : html`<input data-k="unit" value="${l.unit}" style="width:76px" aria-label="Unit">`}</td>
        <td><input data-k="rate" class="n" inputmode="decimal" value="${rupee(l.rate)}" style="width:104px" aria-label="Rate"></td>${taxed ? html`<td><input type="checkbox" data-k="incl" aria-label="Rate includes tax" style="margin:8px 0 0 14px"></td>` : ''}<td><input data-k="disc_pct" class="n" type="number" step="any" min="0" max="100" value="${l.disc_pct || ''}" style="width:68px" aria-label="Discount percent"></td>
        ${taxed ? html`<td><select data-k="gst" style="width:80px" aria-label="GST rate">${options(rates.map((r) => [r, `${r}%`]), l.gst)}</select></td>` : ''}<td class="n amt"></td><td><button class="x" aria-label="Remove ${l.name}">×</button></td></tr>`)}</tbody></table>` : '';
    st.lines.forEach((l, i) => { const c = $(`tr[data-i="${i}"] [data-k=incl]`, root); if (c) c.checked = !!l.incl; });
    totals(true);
  };
  const totals = (redraw) => {
    const r = calc(), box = $('#sum', root);
    $$('.lines tbody tr', root).forEach((tr, i) => { const l = st.lines[i]; $('.amt', tr).textContent = amt(r.lines[i].total); $('[data-stock]', tr).textContent = T.stock < 0 && l.stock != null && !editing && src?.type !== 'challan' && inBase(l) > l.stock ? `Only ${qty(l.stock)} ${l.base || l.unit} in stock` : ''; });
    if ($('#taxkind', root)) $('#taxkind', root).textContent = !taxed ? 'No GST on your bills' : inter() ? 'Other state: IGST' : 'Same state: CGST and SGST';
    if (redraw || !box.children.length) {
      const keep = $('#mode', box) && [$('#mode', box).value, $('#acc', box).value];
      box.innerHTML = html`<span>Subtotal</span><span data-s="subtotal"></span><label for="disc">Discount ₹</label><input id="disc" class="n" inputmode="decimal" value="${rupee(st.discount)}" placeholder="0.00">
        ${taxed ? (inter() ? html`<span>IGST</span><span data-s="igst"></span>` : html`<span>CGST</span><span data-s="cgst"></span><span>SGST</span><span data-s="sgst"></span>`) : ''}<span data-cess>Cess</span><span data-s="cess"></span>
        <span>Round-off</span><span data-s="round_off"></span><span class="big">Total</span><span class="big" data-s="total"></span>
        ${payNow ? html`<label class="chk" style="grid-column:1/-1"><input type="checkbox" id="full" ${type === 'sale' && !st.party ? 'disabled' : ''}>${selling ? 'Received in full' : 'Paid in full'}</label><label for="paid">${selling ? 'Received now' : 'Paid now'} ₹</label><input id="paid" class="n" inputmode="decimal" placeholder="0.00">
          <label for="mode">How</label><select id="mode">${options(S.lists.modes)}</select><label for="acc">${selling ? 'Into' : 'From'}</label><select id="acc">${options(app.accounts.map((a) => [a.id, a.name]))}</select>` : ''}`;
      if (payNow) {
        if (keep) { $('#mode', box).value = keep[0]; $('#acc', box).value = keep[1]; }
        $('#full', box).checked = full; $('#full', box).onchange = (e) => { full = e.target.checked; if (!full) paid = 0; totals(); };
        $('#paid', box).oninput = (e) => { paid = paise(e.target.value); };
        $('#mode', box).onchange = (e) => { const a = app.accounts.find((x) => x.kind === (e.target.value === 'Cash' ? 'cash' : 'bank')); if (a) $('#acc', box).value = a.id; };
      }
      $('#disc', box).oninput = (e) => { st.discount = Math.max(0, paise(e.target.value)); totals(); };
    }
    $$('[data-s]', box).forEach((e) => { e.textContent = e.dataset.s === 'total' ? rs(r.total) : amt(r[e.dataset.s]); });
    $('[data-cess]', box).hidden = $('[data-s=cess]', box).hidden = !r.cess;
    if (payNow) { const p = $('#paid', box); p.disabled = full; if (full) { paid = r.total; p.value = rupee(r.total); } else if (redraw || !paid) p.value = rupee(paid); }
  };
  const lines = $('.lines', root);
  lines.addEventListener('input', (e) => { const l = st.lines[e.target.closest('tr')?.dataset.i], k = e.target.dataset.k; if (!l || !k) return; l[k] = k === 'rate' ? Math.max(0, paise(e.target.value)) : k === 'incl' ? e.target.checked : ['qty', 'disc_pct', 'gst'].includes(k) ? Math.max(0, +e.target.value || 0) : e.target.value; totals(); });
  lines.addEventListener('change', (e) => { if (e.target.matches('[data-u]')) { switchUnit(st.lines[e.target.closest('tr').dataset.i], e.target.value); drawLines(); } });
  lines.addEventListener('click', (e) => { if (e.target.closest('.x')) { st.lines.splice(e.target.closest('tr').dataset.i, 1); drawLines(); } });
  lines.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) $('#add input', root).focus(); });
  const addItem = (i) => { const same = st.lines.find((l) => l.item_id === i.id && l.unit === i.unit && !l.descr); if (same) same.qty += 1; else { st.lines.push(lineFrom(i, selling, st.party)); if (!rates.includes(i.gst)) rates.push(i.gst); } drawLines(); };
  combo($('#add', root), { source: () => items, text: (i) => `${i.name} ${i.code} ${i.hsn}`, label: (i) => ({ main: i.name, side: `${rs(price(i, selling, st.party))}${i.kind === 'goods' ? `, ${qty(i.stock)} ${i.unit}` : ''}` }), onPick: addItem, clear: true, createLabel: admin() ? 'Add item' : 'Use as typed',
    onCreate: async (name) => { if (!admin()) { if (name) { st.lines.push(lineFrom({ id: null, name, hsn: '', unit: 'PCS', sale_price: 0, gst: 0, cess: 0 }, selling)); drawLines(); } return; } const n = await itemForm({ name }); if (n) { items = await GET('/items'); addItem(items.find((x) => x.id === n.id)); } } });
  if (selling) $('#pos', root).onchange = (e) => { st.pos = e.target.value; totals(true); };
  if ($('#rcm', root)) $('#rcm', root).onchange = (e) => { st.rcm = e.target.checked; totals(); };
  $('#round', root).onchange = (e) => { st.round = e.target.checked; totals(); };
  $('#save', root).onclick = (e) => act(e.target, async () => {
    const v = (s) => $(s, root)?.value || '';
    const body = { type, ref_id: st.ref_id, party_id: st.party?.id, party_name: v('#pname'), party_phone: st.party_phone, date: v('#date'), due_date: v('#due'), pos: st.pos, supplier_ref: v('#sref'), ship_address: v('#ship'), notes: v('#notes'), rcm: st.rcm, round_off: st.round, discount: st.discount,
      custom: Object.fromEntries($$('[data-custom]', root).map((i) => [i.dataset.custom, i.value])), lines: st.lines };
    if (payNow && paid > 0) body.payment = { amount: paid, mode: v('#mode'), account_id: +v('#acc') };
    const { id } = await api(editing ? 'PUT' : 'POST', editing ? `/docs/${src.id}` : '/docs', body);
    toast(`${T.name} saved`); location.hash = `/doc/${id}`;
  });
  drawParty(); drawLines();
  const pre = !src && q.party && parties.find((p) => p.id === +q.party); if (pre) setParty(pre);
}

/* ---------- one document ---------- */
export async function view(root, [id]) {
  const d = await GET(`/docs/${id}`), T = DOC_TYPES[d.type], live = d.status !== 'cancelled', open = d.status === 'open';
  const conv = open ? (CONVERTS[d.type] || []).filter((t) => admin() || t !== 'credit_note') : [];
  const canPay = d.due > 0 && d.party_id && (admin() || d.type === 'sale');
  root.innerHTML = html`<div class="head"><h1>${d.number}</h1>${statusTag(d)}
      ${conv.map((t) => html`<a class="btn" href="#/new/${t}?from=${id}">${t.endsWith('note') ? 'Make a return' : `Make ${DOC_TYPES[t].name.toLowerCase()}`}</a>`)}
      ${canPay ? html`<button class="btn" id="pay">${['sale', 'debit_note'].includes(d.type) ? 'Receive payment' : 'Pay'}</button>` : ''}<button class="btn main" id="print">Print or PDF</button></div>
    <div class="docview"><div class="paperwrap"></div><div class="noprint"><div class="card"><h2>Share and print</h2><div style="display:grid;gap:8px"><label class="f">Layout<select id="theme">${options([['classic', 'Classic A4'], ['modern', 'Modern A4'], ['thermal', 'Receipt, 80 mm']], app.settings.invoice.theme)}</select></label>
      ${T.side === 'sale' && live ? html`<button class="btn" id="wa">Send on WhatsApp</button><button class="btn" id="link">Copy customer link</button>` : ''}</div></div>
      ${d.payments.length ? html`<div class="card"><h2>Payments</h2><div class="list">${d.payments.map((p) => html`<div><span>${day(p.date)}<br><span class="sub small">${p.mode} ${p.ref}</span></span><b>${rs(p.amount)}</b></div>`)}</div></div>` : ''}
      ${d.ref || d.children.length ? html`<div class="card"><h2>Linked documents</h2><div class="list">${[d.ref, ...d.children].filter(Boolean).map((c) => html`<a href="#/doc/${c.id}"><span>${DOC_TYPES[c.type].name}<br><span class="sub small">${c.number}${c.status === 'cancelled' ? ', cancelled' : ''}</span></span><span>${day(c.date)}</span></a>`)}</div></div>` : ''}
      ${admin() && live ? html`<div class="card"><h2>Changes</h2><div style="display:grid;gap:8px">${canPay && d.advance > 0 && ['sale', 'purchase'].includes(d.type) ? html`<button class="btn" id="adv">Use advance of ${rs(d.advance)}</button>` : ''}${open ? html`<a class="btn" href="#/doc/${id}/edit">Edit</a>` : ''}<button class="btn bad" id="cancel">Cancel this document</button></div></div>` : ''}</div></div>`;
  const draw = () => { $('.paperwrap', root).innerHTML = invoice(d, app.settings, $('#theme', root).value); }; draw();
  $('#theme', root).onchange = draw;
  $('#print', root).onclick = () => { const t = document.title; document.title = `${docTitle(d)} ${d.number}`.replaceAll('/', '-'); print(); document.title = t; };
  const reload = () => dispatchEvent(new Event('reroute'));
  const link = async () => `${location.origin}/i/${(await api('POST', `/docs/${id}/share`)).token}`;
  const on = (sel, fn) => { const b = $(sel, root); if (b) b.onclick = () => act(b, fn); };
  on('#wa', async () => whatsapp(d.party_phone, `${docTitle(d)} ${d.number} from ${app.settings.business.name}\nAmount: ${rs(d.total)}${d.type === 'sale' && d.due ? `\nBalance due: ${rs(d.due)}` : ''}\nView: ${await link()}`));
  on('#link', async () => { const u = await link(); try { await navigator.clipboard.writeText(u); toast('Link copied. Anyone with it can see this bill.'); } catch { prompt('Copy this link', u); } });
  on('#adv', async () => { const { used } = await api('POST', `/docs/${id}/advance`); toast(`${rs(used)} used`); reload(); });
  on('#pay', async () => { if (await paymentForm({ dir: ['sale', 'debit_note'].includes(d.type) ? 'in' : 'out', party: { id: d.party_id, name: d.party_name }, doc: d })) reload(); });
  on('#cancel', async () => { if (await confirmBox(`Cancel ${d.number}?`, 'Its stock and balance effects are undone. The number stays in your records, as GST requires. Money taken with this bill is undone too; other payments become an advance. A cancelled document cannot be reopened.', 'Cancel document', () => api('POST', `/docs/${id}/cancel`))) reload(); });
}

/* ---------- counter sale ---------- */
export async function counter(root) {
  let items = await GET('/items'), cart = [], cat = ''; const S = app.settings, taxed = S.business.regType === 'regular';
  const cats = [...new Set(items.map((i) => i.category).filter(Boolean))].sort();
  root.innerHTML = html`<div class="head"><h1>Counter sale</h1></div><div class="pos"><div><div id="scan"><input data-focus placeholder="Scan a barcode or search items" aria-label="Scan or search" style="min-height:46px;font-size:17px"></div>
      ${cats.length ? html`<div class="filters" style="margin:12px 0 0"><select aria-label="Category" id="cat">${options([['', 'All categories'], ...cats])}</select></div>` : ''}<div class="tiles"></div></div>
    <div class="pay"><div class="card" style="padding:0"><div id="cart"></div></div><div class="card"><div class="sub">To collect</div><div class="bigpay" id="tot"></div><div class="grid" style="margin:12px 0">
      <label class="f">Paid by<select id="mode">${options(S.lists.modes)}</select></label><label class="f">Cash given ₹<input id="given" class="n" inputmode="decimal"></label></div><p id="change" class="good" style="font-weight:600"></p><button class="btn main" id="done" style="width:100%;min-height:48px;font-size:17px">Save and print</button></div></div></div>`;
  const total = () => calcDoc({ lines: cart, taxed, roundOff: S.invoice.roundOff });
  const change = () => { const g = paise($('#given', root).value), t = total().total; $('#change', root).textContent = g > t && t ? `Give back ${rs(g - t)}` : ''; };
  const draw = () => {
    const r = total();
    $('#cart', root).innerHTML = cart.length ? html`<table class="t"><tbody>${cart.map((l, i) => html`<tr data-i="${i}"><td>${l.name}<br><span class="sub small">${rs(l.rate)} per ${l.alt ? html`<select data-u aria-label="Unit for ${l.name}" style="width:auto;min-height:28px;padding:0 4px">${options([l.base, l.alt], l.unit)}</select>` : l.unit}</span>${l.stock != null && inBase(l) > l.stock ? html`<br><span class="small warn">Only ${qty(l.stock)} ${l.base || l.unit} in stock</span>` : ''}</td><td><span class="step"><button data-d="-1" aria-label="One less ${l.name}">−</button><input value="${l.qty}" inputmode="decimal" aria-label="Quantity of ${l.name}"><button data-d="1" aria-label="One more ${l.name}">+</button></span></td><td class="n">${amt(r.lines[i].total)}</td></tr>`)}</tbody></table>` : html`<div class="empty">Scan or tap items to add them.</div>`;
    $('#tot', root).textContent = rs(r.total); $('#done', root).disabled = !cart.length; change();
  };
  const tiles = () => { $('.tiles', root).innerHTML = html`${items.filter((i) => !cat || i.category === cat).slice(0, 60).map((i) => html`<button data-id="${i.id}"><span>${i.name}</span><small>${rs(i.sale_price)}${i.kind === 'goods' ? `, ${qty(i.stock)} ${i.unit}` : ''}</small></button>`)}`; };
  const add = (i) => { const l = cart.find((x) => x.item_id === i.id && x.unit === i.unit); if (l) l.qty++; else cart.push(lineFrom(i, true)); draw(); };
  combo($('#scan', root), { source: () => items, text: (i) => `${i.name} ${i.code}`, label: (i) => ({ main: i.name, side: rs(i.sale_price) }), onPick: add, clear: true });
  $('.tiles', root).onclick = (e) => { const b = e.target.closest('button'); if (b) add(items.find((i) => i.id === +b.dataset.id)); };
  if (cats.length) $('#cat', root).onchange = (e) => { cat = e.target.value; tiles(); };
  const set = (i, n) => { if (n > 0) cart[i].qty = Math.round(n * 1000) / 1000; else cart.splice(i, 1); draw(); };
  $('#cart', root).addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { const i = +b.closest('tr').dataset.i; set(i, cart[i].qty + +b.dataset.d); } });
  $('#cart', root).addEventListener('change', (e) => e.target.matches('[data-u]') ? (switchUnit(cart[e.target.closest('tr').dataset.i], e.target.value), draw()) : set(+e.target.closest('tr').dataset.i, +e.target.value || 0));
  $('#given', root).oninput = change;
  $('#done', root).onclick = (e) => act(e.target, async () => {
    const mode = $('#mode', root).value, acc = app.accounts.find((a) => a.kind === (mode === 'Cash' ? 'cash' : 'bank')) || app.accounts[0];
    const { id } = await api('POST', '/docs', { type: 'sale', date: app.today, pos: S.business.state, lines: cart, round_off: S.invoice.roundOff, payment: { amount: total().total, mode, account_id: acc.id } });
    const d = await GET(`/docs/${id}`), box = document.createElement('div');
    box.innerHTML = invoice(d, S, 'thermal'); document.body.append(box); $('#app').classList.add('noprint');
    print(); box.remove(); $('#app').classList.remove('noprint');
    toast(`${d.number} saved`); cart = []; $('#given', root).value = ''; items = await GET('/items'); draw(); tiles(); $('#scan input', root).focus();
  });
  draw(); tiles();
}
