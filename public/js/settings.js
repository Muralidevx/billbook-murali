import { $, $$, html, app, api, GET, act, toast, field, readForm, formDialog, table, confirmBox } from './ui.js';
import { STATES, DOC_TYPES } from './gst.js';
const again = () => dispatchEvent(new Event('reroute'));
const TABS = [['business', 'Business'], ['invoice', 'Invoice design'], ['bank', 'Bank and UPI'], ['numbering', 'Bill numbers'], ['custom', 'Custom fields and lists'], ['users', 'Users'], ['backup', 'Backup'], ['password', 'My password']];
const FIELDS = {
  business: [{ k: 'name', label: 'Business name', required: 1, wide: 1 }, { k: 'regType', label: 'GST registration', type: 'select', options: [['regular', 'Regular'], ['composition', 'Composition scheme'], ['unregistered', 'Not registered for GST']] }, { k: 'gstin', label: 'GSTIN', max: 15 }, { k: 'state', label: 'State', type: 'select', options: Object.entries(STATES) }, { k: 'phone', label: 'Phone' }, { k: 'email', label: 'Email' }, { k: 'address', label: 'Address', type: 'textarea' }],
  invoice: [{ k: 'theme', label: 'Layout', type: 'select', options: [['classic', 'Classic A4'], ['modern', 'Modern A4'], ['thermal', 'Receipt, 80 mm']] }, { k: 'color', label: 'Colour', type: 'color' }, { k: 'terms', label: 'Terms', type: 'textarea' }, { k: 'footer', label: 'Line at the bottom', wide: 1 }, { k: 'showBank', label: 'Show bank details', type: 'check' }, { k: 'showQr', label: 'Show UPI QR code for the balance', type: 'check' }, { k: 'roundOff', label: 'Round totals to the rupee', type: 'check' }],
  bank: [{ k: 'name', label: 'Bank name' }, { k: 'account', label: 'Account number' }, { k: 'ifsc', label: 'IFSC', max: 11 }, { k: 'upi', label: 'UPI ID', hint: 'Used for the QR code on bills, for example shop@okbank.' }],
  password: [{ k: 'current', label: 'Current password', type: 'password', auto: 'current-password', wide: 1 }, { k: 'password', label: 'New password', type: 'password', hint: 'At least 8 characters. Other devices are signed out.', wide: 1 }],
};
// Shrinks a picture so the logo does not bloat every bill.
async function picture(file) {
  const img = await createImageBitmap(file).catch(() => { throw new Error('That file is not a picture'); }), s = Math.min(1, 480 / Math.max(img.width, img.height)), c = document.createElement('canvas');
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); return c.toDataURL('image/png');
}
export async function settingsPage(root, [tab]) {
  const admin = app.user.role === 'admin', tabs = admin ? TABS : TABS.slice(-1); tab = tabs.some((t) => t[0] === tab) ? tab : tabs[0][0];
  const S = app.settings;
  root.innerHTML = html`<div class="head"><h1>Settings</h1></div><nav class="tabs" aria-label="Settings">${tabs.map(([k, n]) => html`<a href="#/settings/${k}" class="${k === tab ? 'on' : ''}">${n}</a>`)}</nav><div id="box" style="max-width:820px"></div>`;
  const box = $('#box', root);
  const save = async (key, value) => { S[key] = await api('PUT', `/settings/${key}`, { value }); };
  const form = (body, onSave, label = 'Save') => { box.innerHTML = html`<form class="card" style="display:grid;gap:16px" novalidate>${body}<p class="err" role="alert"></p><div><button class="btn main">${label}</button></div></form>`; const f = $('form', box); f.onsubmit = async (e) => { e.preventDefault(); const b = $('.btn.main', f); b.disabled = true; $('.err', f).textContent = ''; try { await onSave(f); toast('Saved'); } catch (x) { $('.err', f).textContent = x.message; } b.disabled = false; }; };

  if (tab === 'business') {
    const pics = { logo: S.business.logo, signature: S.business.signature };
    form(html`<div class="grid">${FIELDS.business.map((f) => field(f, S.business[f.k]))}</div>${['logo', 'signature'].map((k) => html`<div data-pic="${k}"></div>`)}`, async (f) => { await save('business', { ...readForm(f, FIELDS.business), ...pics }); $$('.firm,.topbar span').forEach((e) => (e.textContent = S.business.name)); });
    const draw = (k) => { const d = $(`[data-pic=${k}]`, box), n = k === 'logo' ? 'Logo' : 'Signature'; d.innerHTML = html`<label class="f">${n}<input type="file" accept="image/png,image/jpeg,image/webp"></label>${pics[k] ? html`<div class="pics" style="margin-top:8px"><img src="${pics[k]}" alt="${n}"><button type="button" class="link">Remove</button></div>` : ''}`; $('input', d).onchange = async (e) => { try { pics[k] = await picture(e.target.files[0]); draw(k); } catch (x) { toast(x.message, true); } }; const r = $('.link', d); if (r) r.onclick = () => { pics[k] = ''; draw(k); }; };
    draw('logo'); draw('signature');
  } else if (tab === 'invoice' || tab === 'bank') form(html`<div class="grid">${FIELDS[tab].map((f) => field(f, S[tab][f.k]))}</div>`, (f) => save(tab, readForm(f, FIELDS[tab])));
  else if (tab === 'numbering') {
    const T = Object.entries(DOC_TYPES);
    form(html`<p class="sub">Numbers look like INV/26-27/0001 and restart every April. To continue from another app, set the next number.</p><div class="scroll" style="margin:0"><table class="t"><thead><tr><th>Document</th><th>Prefix</th><th>Next number, at least</th></tr></thead><tbody>${T.map(([k, d]) => { const n = S.numbering[k] || {}; return html`<tr><td>${d.name}</td><td><input name="p-${k}" maxlength="4" value="${n.prefix || d.prefix}" style="width:90px" aria-label="${d.name} prefix"></td><td><input name="n-${k}" type="number" min="1" value="${n.start || 1}" style="width:110px" aria-label="${d.name} next number"></td></tr>`; })}</tbody></table></div>`,
      (f) => save('numbering', Object.fromEntries(T.map(([k]) => [k, { prefix: f.elements[`p-${k}`].value, start: +f.elements[`n-${k}`].value }]))));
  } else if (tab === 'custom') {
    const area = (k, label, v, hint) => html`<label class="f">${label}<textarea name="${k}" rows="4">${v.join('\n')}</textarea><span class="hint">${hint}</span></label>`;
    form(html`${area('cf', 'Extra fields on bills', S.customFields, 'One per line, up to 8. For example: Vehicle no., E-way bill no., PO number.')}${area('units', 'Units', S.lists.units, 'One per line.')}${area('expenses', 'Expense categories', S.lists.expenses, 'One per line.')}${area('modes', 'Ways to pay', S.lists.modes, 'One per line.')}${field({ k: 'neg', label: 'Stop a sale when there is not enough stock', type: 'check' }, S.stock.blockNegative)}`,
      async (f) => { const l = (k) => f.elements[k].value.split('\n').map((x) => x.trim()).filter(Boolean); await save('customFields', l('cf')); await save('lists', { units: l('units'), expenses: l('expenses'), modes: l('modes') }); await save('stock', { blockNegative: f.elements.neg.checked }); });
  } else if (tab === 'users') {
    const rows = await GET('/users');
    box.innerHTML = html`<div class="head"><p class="sub" style="margin-right:auto">Staff can bill, take payments and add customers. They cannot see purchases, cost, profit or reports.</p><button class="btn main">New user</button></div><div class="scroll">${table([['name', 'Name'], ['username', 'Username'], ['role', 'Role', '', (u) => (u.role === 'admin' ? 'Admin' : 'Staff')], ['active', '', '', (u) => (u.active ? '' : html`<span class="tag">Turned off</span>`)], ['e', '', '', (u) => html`<button class="link" data-u="${u.id}">Edit</button>`]], rows)}</div>`;
    const role = { k: 'role', label: 'Role', type: 'select', options: [['staff', 'Staff'], ['admin', 'Admin']] };
    $('.btn.main', box).onclick = async () => { if (await formDialog({ title: 'New user', fields: [{ k: 'name', label: 'Name', required: 1 }, { k: 'username', label: 'Username', required: 1 }, { k: 'password', label: 'Password', type: 'password', required: 1, hint: 'At least 8 characters.' }, role], onSubmit: (o) => api('POST', '/users', o) })) again(); };
    box.onclick = async (e) => { const u = rows.find((x) => x.id === +e.target.dataset.u); if (u && (await formDialog({ title: `Edit ${u.username}`, values: u, fields: [{ k: 'name', label: 'Name', required: 1 }, role, { k: 'password', label: 'New password', type: 'password', hint: 'Leave empty to keep the old one.' }, { k: 'active', label: 'Can sign in', type: 'check' }], onSubmit: (o) => api('PUT', `/users/${u.id}`, o) }))) again(); };
  } else if (tab === 'backup') {
    box.innerHTML = html`<div class="card"><h2>Download a backup</h2><p class="sub">One file with all your bills, stock and settings. Keep a copy on your computer every week.</p><p style="margin-top:12px"><a class="btn main" href="/api/backup" download>Download backup</a></p></div>
      <div class="card"><h2>Restore a backup</h2><p class="sub">Replaces everything in the app with the file you choose. You will need to sign in again with the users in that backup.</p><p style="margin-top:12px;display:flex;gap:10px;flex-wrap:wrap"><input type="file" accept=".db" style="width:auto" aria-label="Backup file"><button class="btn bad">Restore</button></p></div>`;
    $('.btn.bad', box).onclick = async () => { const file = $('[type=file]', box).files[0]; if (!file) return toast('Choose a backup file first', true); if (await confirmBox('Replace all data?', `Everything in the app now is replaced by ${file.name}.`, 'Replace all data', () => api('POST', '/restore', file))) { location.hash = ''; location.reload(); } };
  } else form(html`<div class="grid">${FIELDS.password.map((f) => field(f))}</div>`, async (f) => { await api('POST', '/password', readForm(f, FIELDS.password)); f.reset(); }, 'Change password');
}
