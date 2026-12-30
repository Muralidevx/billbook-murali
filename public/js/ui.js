export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

/* html`` escapes every value unless it is itself html`` or raw(). */
class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Safe(s);
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const show = (v) => (v instanceof Safe ? v.s : Array.isArray(v) ? v.map(show).join('') : v === false || v == null ? '' : esc(v));
export const html = (p, ...v) => new Safe(p.reduce((a, s, i) => a + show(v[i - 1]) + s));

export const app = { user: null, settings: null, accounts: [], today: '' };

export async function api(method, url, body) {
  let r;
  try { r = await fetch(`/api${url}`, { method, headers: { 'x-app': '1' }, body: body instanceof Blob ? body : body && JSON.stringify(body) }); }
  catch { throw new Error('No connection to the server. Check your internet and try again.'); }
  const data = await r.json().catch(() => ({ error: 'The server is starting up. Try again in a few seconds.' }));
  if (r.status === 401 && url !== '/login') { location.hash = ''; location.reload(); }
  if (!r.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}
export const GET = (u, q) => api('GET', u + (q ? `?${new URLSearchParams(q)}` : ''));

const nf = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const amt = (p) => nf.format((p || 0) / 100);
export const rs = (p) => `${p < 0 ? '−' : ''}₹${nf.format(Math.abs(p || 0) / 100)}`;
export const rs0 = (p) => `${p < 0 ? '−' : ''}₹${Math.round(Math.abs(p || 0) / 100).toLocaleString('en-IN')}`;
export const qty = (n) => (n || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
export const paise = (v) => Math.round(parseFloat(String(v || 0).replace(/[,₹\s]/g, '')) * 100) || 0;
export const rupee = (p) => (p ? String(p / 100) : '');
export const day = (d) => (d ? new Date(`${d}T00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
export const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);

let timer;
export function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.className = `on${bad ? ' bad' : ''}`; clearTimeout(timer); timer = setTimeout(() => (t.className = ''), bad ? 6000 : 2600); }
/** Run an action from a button: stops double clicks and shows any error. */
export async function act(btn, fn) { if (btn?.disabled) return; if (btn) btn.disabled = true; try { return await fn(); } catch (e) { toast(e.message, true); } finally { if (btn) btn.disabled = false; } }

export const options = (list, sel) => list.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return html`<option value="${v}" ${String(v) === String(sel ?? '') ? raw('selected') : ''}>${l}</option>`; });

export function field(f, v) {
  const val = v ?? f.def ?? '', req = f.required ? raw('required') : '';
  if (f.type === 'check') return html`<label class="chk ${f.wide ? 'wide' : ''}"><input type="checkbox" name="${f.k}" ${val ? raw('checked') : ''}>${f.label}</label>`;
  const control = f.type === 'select' ? html`<select name="${f.k}">${options(f.options, val)}</select>`
    : f.type === 'textarea' ? html`<textarea name="${f.k}">${val}</textarea>`
    : f.type === 'money' ? html`<input name="${f.k}" inputmode="decimal" class="n" value="${rupee(val)}" placeholder="0.00" ${req}>`
    : f.type === 'number' ? html`<input name="${f.k}" type="number" step="any" class="n" value="${val}" placeholder="0" ${req}>`
    : html`<input name="${f.k}" type="${f.type || 'text'}" value="${val}" ${req} ${f.list ? html`list="dl-${f.k}"` : ''} ${f.type === 'password' ? html`autocomplete="${f.auto || 'new-password'}"` : ''} ${f.max ? html`maxlength="${f.max}"` : ''}>${f.list ? html`<datalist id="dl-${f.k}">${options(f.list)}</datalist>` : ''}`;
  return html`<label class="f ${f.wide || f.type === 'textarea' ? 'wide' : ''}">${f.label}${control}${f.hint ? html`<span class="hint">${f.hint}</span>` : ''}</label>`;
}
export function readForm(form, fields) {
  const o = {};
  for (const f of fields) { const el = form.elements[f.k]; if (el) o[f.k] = f.type === 'check' ? el.checked : f.type === 'money' ? paise(el.value) : f.type === 'number' ? +el.value || 0 : el.value; }
  return o;
}
/** Opens a form in a dialog. Resolves with onSubmit's result, or undefined when closed. */
export function formDialog({ title, fields = [], values = {}, submit = 'Save', body = '', danger, onSubmit, onOpen }) {
  return new Promise((done) => {
    const d = document.createElement('dialog');
    d.innerHTML = html`<form novalidate><h2>${title}</h2>${body}${fields.length ? html`<div class="grid">${fields.map((f) => field(f, values[f.k]))}</div>` : ''}<p class="err" role="alert"></p>
      <div class="acts"><button type="button" class="btn" data-x>${danger ? 'Go back' : 'Cancel'}</button><button class="btn ${danger ? 'bad' : 'main'}">${submit}</button></div></form>`;
    document.body.append(d);
    const form = $('form', d); let result;
    $('[data-x]', d).onclick = () => d.close();
    d.addEventListener('close', () => { d.remove(); done(result); });
    form.onsubmit = async (e) => {
      e.preventDefault(); const btn = $('.acts .btn:last-child', d);
      const missing = fields.find((f) => f.required && !form.elements[f.k].value.trim());
      if (missing) { $('.err', d).textContent = `${missing.label} is required`; form.elements[missing.k].focus(); return; }
      btn.disabled = true;
      try { result = (await onSubmit(readForm(form, fields), form)) ?? true; d.close(); } catch (x) { $('.err', d).textContent = x.message; btn.disabled = false; }
    };
    d.showModal(); onOpen?.(form);
  });
}
export const confirmBox = (title, text, submit, onSubmit) => formDialog({ title, body: html`<p>${text}</p>`, submit, danger: true, onSubmit });

/** Search box with suggestions. source() -> rows, label(row) -> {main, side}, onPick(row), onCreate(text). */
export function combo(box, { source, text, label, onPick, onCreate, createLabel, clear }) {
  const input = $('input', box), ul = document.createElement('ul'); let rows = [], at = 0;
  ul.hidden = true; box.append(ul); box.classList.add('combo'); input.autocomplete = 'off'; input.setAttribute('role', 'combobox');
  const close = () => { ul.hidden = true; };
  const pick = (i) => { const r = rows[i]; if (!r) return; close(); if (r.create) onCreate(input.value.trim()); else { onPick(r); } if (clear) input.value = ''; };
  const draw = () => {
    const s = input.value.trim().toLowerCase();
    rows = source().filter((r) => text(r).toLowerCase().includes(s)).slice(0, 40);
    if (onCreate) rows.push({ create: true });
    at = 0; ul.hidden = !rows.length;
    ul.innerHTML = html`${rows.map((r, i) => (r.create ? html`<li data-i="${i}"><b>${createLabel}${input.value.trim() ? ` “${input.value.trim()}”` : ''}</b></li>` : html`<li data-i="${i}"><span>${label(r).main}</span><small>${label(r).side}</small></li>`))}`;
    mark();
  };
  const mark = () => $$('li', ul).forEach((l, i) => { l.classList.toggle('on', i === at); if (i === at) l.scrollIntoView({ block: 'nearest' }); });
  input.addEventListener('input', draw); input.addEventListener('click', () => ul.hidden && draw());
  input.addEventListener('blur', () => setTimeout(close, 150));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (ul.hidden) draw(); at = Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))); mark(); }
    else if (e.key === 'Enter') { e.preventDefault(); const s = input.value.trim().toLowerCase(), exact = s && source().find((r) => (r.code || '').toLowerCase() === s); if (exact) { rows = [exact]; pick(0); } else if (!ul.hidden) pick(at); }
    else if (e.key === 'Escape' && !ul.hidden) { e.stopPropagation(); close(); }
  });
  ul.addEventListener('mousedown', (e) => { const li = e.target.closest('li'); if (li) { e.preventDefault(); pick(+li.dataset.i); } });
}

const cell = (v, type) => (type === 'money' ? (v ? amt(v) : '–') : type === 'moneyx' ? amt(v) : type === 'date' ? day(v) : type === 'qty' ? qty(v) : type === 'pct' ? `${v ?? 0}%` : v ?? '');
const isNum = (t) => ['money', 'moneyx', 'qty', 'pct'].includes(t);
/** columns: [key, label, type, render?] */
export function table(columns, rows, { total, empty = 'Nothing here yet.' } = {}) {
  if (!rows.length) return html`<div class="empty">${empty}</div>`;
  return html`<table class="t"><thead><tr>${columns.map((c) => html`<th class="${isNum(c[2]) ? 'n' : ''}">${c[1]}</th>`)}</tr></thead>
    <tbody>${rows.map((r) => html`<tr ${r.href ? html`data-href="${r.href}"` : ''} class="${r.strong ? 'strong' : ''}">${columns.map((c, i) => { const v = c[3] ? c[3](r) : cell(r[c[0]], c[2]); return html`<td class="${isNum(c[2]) ? 'n' : c[2] === 'date' ? 'nw' : ''}">${i === 0 && r.href ? html`<a href="${r.href}">${v}</a>` : v}</td>`; })}</tr>`)}</tbody>
    ${total ? html`<tfoot><tr>${columns.map((c, i) => html`<td class="${isNum(c[2]) ? 'n' : ''}">${total[c[0]] !== undefined ? amt(total[c[0]]) : i === 0 ? 'Total' : ''}</td>`)}</tr></tfoot>` : ''}</table>`;
}

/* ---------- periods ---------- */
const iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
export function periods() {
  const y = +app.today.slice(0, 4), m = +app.today.slice(5, 7) - 1, fy = m >= 3 ? y : y - 1, qs = m - (m % 3);
  return { month: ['This month', iso(y, m, 1), iso(y, m + 1, 0)], last: ['Last month', iso(y, m - 1, 1), iso(y, m, 0)], quarter: ['This quarter', iso(y, qs, 1), iso(y, qs + 3, 0)],
    lastq: ['Last quarter', iso(y, qs - 3, 1), iso(y, qs, 0)], fy: ['This financial year', iso(fy, 3, 1), iso(fy + 1, 2, 31)], lastfy: ['Last financial year', iso(fy - 1, 3, 1), iso(fy, 2, 31)], day: ['Today', app.today, app.today], custom: ['Choose dates'] };
}
const chosen = {};
export function periodBar(box, key, def, onChange) {
  const P = periods(), s = (chosen[key] ||= { p: def, from: P[def][1], to: P[def][2] });
  const draw = () => {
    box.innerHTML = html`<select aria-label="Period">${options(Object.entries(P).map(([k, v]) => [k, v[0]]), s.p)}</select>${s.p === 'custom' ? html`<input type="date" aria-label="From" value="${s.from}"><span>to</span><input type="date" aria-label="To" value="${s.to}">` : html`<span class="sub small">${day(s.from)}${s.from !== s.to ? ` to ${day(s.to)}` : ''}</span>`}`;
    $('select', box).onchange = (e) => { s.p = e.target.value; if (P[s.p][1]) [, s.from, s.to] = P[s.p]; draw(); onChange(s); };
    $$('input', box).forEach((i, n) => (i.onchange = () => { if (i.value) { s[n ? 'to' : 'from'] = i.value; onChange(s); } }));
  };
  Object.assign(box.style, { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' });
  draw(); $$('input,select', box).forEach((e) => (e.style.width = 'auto'));
  return s;
}

/* ---------- files ---------- */
export function download(name, content, type = 'text/csv;charset=utf-8') { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([content], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
// A leading = + - @ would run as a formula in Excel, so text cells get a ' in front.
const csvCell = (v) => { let s = String(v ?? ''); if (typeof v === 'string' && /^[=+\-@\t]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
export const csv = (rows) => `\ufeff${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}`;
export function parseCsv(text) {
  const rows = [[]]; let cur = '', quoted = false; text = text.replace(/^\ufeff/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') quoted = false; else cur += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === ',') { rows.at(-1).push(cur); cur = ''; }
    else if (ch === '\n') { rows.at(-1).push(cur.replace(/\r$/, '')); cur = ''; rows.push([]); }
    else cur += ch;
  }
  rows.at(-1).push(cur);
  return rows.filter((r) => r.some((c) => c.trim()));
}
export const whatsapp = (phone, text) => { const n = String(phone || '').replace(/\D/g, '').replace(/^0+/, ''); open(`https://wa.me/${n.length === 10 ? `91${n}` : n}?text=${encodeURIComponent(text)}`, '_blank', 'noopener'); };
