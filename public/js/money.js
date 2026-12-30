import { $, html, app, api, GET, toast, rs, amt, table, formDialog, confirmBox, periodBar } from './ui.js';
const admin = () => app.user.role === 'admin', again = () => dispatchEvent(new Event('reroute'));
const accs = () => app.accounts.map((a) => [a.id, a.name]);
const linkMode = (f) => { f.elements.mode.onchange = (e) => { const a = app.accounts.find((x) => x.kind === (e.target.value === 'Cash' ? 'cash' : 'bank')); if (a) f.elements.account_id.value = a.id; }; };

export async function paymentForm({ dir, party, doc }) {
  const people = party ? null : (await GET('/parties')).filter((p) => (dir === 'in') === (p.kind === 'customer'));
  if (people && !people.length) { toast(`Add a ${dir === 'in' ? 'customer' : 'supplier'} first`, true); return; }
  return formDialog({ title: `${dir === 'in' ? 'Payment received' : 'Payment made'}${party ? `: ${party.name}` : ''}`, body: html`<p class="sub">${doc ? `Settles ${doc.number}, ${rs(doc.due)} due.` : 'Settles the oldest unpaid bills first. Anything extra is kept as an advance.'}</p>`,
    fields: [...(people ? [{ k: 'party_id', label: dir === 'in' ? 'Customer' : 'Supplier', type: 'select', wide: 1, options: people.map((p) => [p.id, `${p.name}${p.balance ? ` (${rs(Math.abs(p.balance))} ${p.balance > 0 ? 'to receive' : 'to pay'})` : ''}`]) }] : []),
      { k: 'amount', label: 'Amount ₹', type: 'money', required: 1, def: doc ? doc.due : Math.max(0, (dir === 'in' ? 1 : -1) * (party?.balance || 0)) }, { k: 'date', label: 'Date', type: 'date', def: app.today }, { k: 'mode', label: 'How', type: 'select', options: app.settings.lists.modes }, { k: 'account_id', label: dir === 'in' ? 'Into' : 'From', type: 'select', options: accs() }, { k: 'ref', label: 'Reference or cheque no.' }, { k: 'notes', label: 'Notes' }],
    onOpen: linkMode, onSubmit: async (o) => { const r = await api('POST', '/payments', { ...o, dir, account_id: +o.account_id, party_id: party?.id ?? +o.party_id, ...(doc && { allocations: [{ doc_id: doc.id, amount: Math.min(o.amount, doc.due) }] }) }); toast('Payment saved'); return r; } });
}
export async function payments(root, [dir]) {
  root.innerHTML = html`<div class="head"><h1>${dir === 'in' ? 'Payments received' : 'Payments made'}</h1><button class="btn main" id="add">New payment</button></div><div class="filters"><div id="per"></div></div><div class="scroll"></div>`;
  const load = async () => {
    const rows = await GET('/payments', { dir, from: per.from, to: per.to });
    $('.scroll', root).innerHTML = table([['number', 'Number'], ['date', 'Date', 'date'], ['party_name', 'Party'], ['mode', 'How', '', (p) => `${p.mode}${p.ref ? `, ${p.ref}` : ''}`], ['account', 'Account'], ['bills', 'Settles', '', (p) => (p.status !== 'ok' ? '' : html`${p.bills || ''}${p.free ? html`<div class="small sub">${rs(p.free)} advance</div>` : ''}`)], ['amount', 'Amount', 'money'],
      ['x', '', '', (p) => (p.status !== 'ok' ? html`<span class="tag">Cancelled</span>` : admin() && p.party_id ? html`<button class="link" data-x="${p.id}" data-n="${p.number}">Cancel</button>` : '')]], rows, { total: rows.length ? { amount: rows.filter((p) => p.status === 'ok').reduce((s, p) => s + p.amount, 0) } : null, empty: 'No payments in this period.' });
  };
  const per = periodBar($('#per', root), 'pay', 'month', () => load().catch((e) => toast(e.message, true)));
  $('#add', root).onclick = async () => { if (await paymentForm({ dir })) load(); };
  root.addEventListener('click', async (e) => { const b = e.target.closest('[data-x]'); if (b && (await confirmBox(`Cancel ${b.dataset.n}?`, 'The bills it settled become unpaid again.', 'Cancel payment', () => api('POST', `/payments/${b.dataset.x}/cancel`)))) load(); });
  await load();
}
export async function expenses(root) {
  root.innerHTML = html`<div class="head"><h1>Expenses</h1><button class="btn main" id="add">New expense</button></div><div class="filters"><div id="per"></div></div><div class="scroll"></div>`;
  let rows = [];
  const form = (v = {}) => formDialog({ title: v.id ? 'Edit expense' : 'New expense', values: v, fields: [{ k: 'category', label: 'Category', required: 1, list: app.settings.lists.expenses }, { k: 'amount', label: 'Amount ₹', type: 'money', required: 1 }, { k: 'date', label: 'Date', type: 'date', def: app.today }, { k: 'account_id', label: 'Paid from', type: 'select', options: accs() }, { k: 'notes', label: 'Notes', wide: 1 }], onSubmit: (o) => api(v.id ? 'PUT' : 'POST', v.id ? `/expenses/${v.id}` : '/expenses', { ...o, account_id: +o.account_id }) });
  const load = async () => { rows = await GET('/expenses', { from: per.from, to: per.to }); $('.scroll', root).innerHTML = table([['date', 'Date', 'date'], ['category', 'Category'], ['notes', 'Notes'], ['account', 'Paid from'], ['amount', 'Amount', 'money'], ['x', '', '', (r) => html`<button class="link" data-e="${r.id}">Edit</button> <button class="link" data-x="${r.id}">Delete</button>`]], rows, { total: rows.length ? { amount: rows.reduce((s, r) => s + r.amount, 0) } : null, empty: 'No expenses in this period.' }); };
  const per = periodBar($('#per', root), 'exp', 'month', () => load().catch((e) => toast(e.message, true)));
  $('#add', root).onclick = async () => { if (await form()) load(); };
  root.addEventListener('click', async (e) => { const { e: ed, x } = e.target.dataset, r = rows.find((i) => i.id === +(ed || x)); if (ed && (await form(r))) load(); if (x && (await confirmBox('Delete this expense?', `${r.category}, ${rs(r.amount)}. This cannot be undone.`, 'Delete', () => api('DELETE', `/expenses/${x}`)))) load(); });
  await load();
}
const accForm = (v = {}) => formDialog({ title: v.id ? `Edit ${v.name}` : 'New account', values: { ...v, opening: Math.abs(v.opening || 0), side: v.opening < 0 ? '-1' : '1' }, fields: [{ k: 'name', label: 'Name', required: 1 }, { k: 'kind', label: 'Type', type: 'select', def: 'bank', options: [['bank', 'Bank, UPI or card'], ['cash', 'Cash']] }, { k: 'opening', label: 'Opening balance ₹', type: 'money' }, { k: 'side', label: 'Opening balance is', type: 'select', options: [['1', 'In credit'], ['-1', 'Overdrawn']] }],
  onSubmit: async (o) => { await api(v.id ? 'PUT' : 'POST', v.id ? `/accounts/${v.id}` : '/accounts', { ...o, opening: o.opening * +o.side }); app.accounts = (await GET('/me')).accounts; } });
export async function accounts(root) {
  const rows = await GET('/accounts');
  root.innerHTML = html`<div class="head"><h1>Cash and bank</h1><button class="btn" id="move">Transfer, add or take out money</button><button class="btn main" id="add">New account</button></div><div class="kpis">${rows.map((a) => html`<a href="#/account/${a.id}"><span>${a.name}</span><b class="${a.balance < 0 ? 'badc' : ''}">${rs(a.balance)}</b></a>`)}</div>`;
  $('#add', root).onclick = async () => { if (await accForm()) again(); };
  $('#move', root).onclick = async () => { if (await formDialog({ title: 'Move money', fields: [{ k: 'from_id', label: 'From', type: 'select', options: [...accs(), ['', 'Outside the business']] }, { k: 'to_id', label: 'To', type: 'select', def: app.accounts[1]?.id, options: [...accs(), ['', 'Outside the business']] }, { k: 'amount', label: 'Amount ₹', type: 'money', required: 1 }, { k: 'date', label: 'Date', type: 'date', def: app.today }, { k: 'notes', label: 'Notes', wide: 1, hint: 'Choose “Outside the business” for money you put in or take for yourself.' }], onSubmit: (o) => api('POST', '/transfers', { ...o, from_id: +o.from_id || null, to_id: +o.to_id || null }) })) again(); };
}
export async function account(root, [id]) {
  const a = await GET(`/accounts/${id}`); let run = a.opening;
  const rows = a.moves.map((m) => ({ ...m, in: Math.max(0, m.amount), out: Math.max(0, -m.amount), run: (run += m.amount) }));
  root.innerHTML = html`<div class="head"><h1>${a.name}</h1><b>${rs(a.balance)}</b><button class="btn" id="edit">Edit</button></div><div class="scroll">${table([['date', 'Date', 'date'], ['descr', 'Details'], ['in', 'Money in', 'money'], ['out', 'Money out', 'money'], ['run', 'Balance', 'moneyx']], [{ descr: 'Opening balance', run: a.opening, strong: 1 }, ...rows])}</div>`;
  $('#edit', root).onclick = async () => { if (await accForm(a)) again(); };
}
