import { $, $$, html, app, api, GET, act, toast, field, readForm, options } from './ui.js';
import { STATES, DOC_TYPES } from './gst.js';
import * as docs from './docpages.js';
import * as masters from './masters.js';
import * as money from './money.js';
import * as reports from './reports.js';
import { settingsPage } from './settings.js';

const NAME = 'BillBook by murali';
const routes = [
  [/^\/?$/, () => (app.user.role === 'admin' ? reports.dashboard : docs.counter)], [/^\/counter$/, () => docs.counter],
  [/^\/docs\/(\w+)$/, () => docs.list], [/^\/new\/(\w+)$/, () => docs.editor], [/^\/doc\/(\d+)$/, () => docs.view], [/^\/doc\/(\d+)\/edit$/, () => docs.edit],
  [/^\/parties\/(customer|supplier)$/, () => masters.parties], [/^\/party\/(\d+)$/, () => masters.party], [/^\/items$/, () => masters.items], [/^\/item\/(\d+)$/, () => masters.item], [/^\/labels$/, () => masters.labels],
  [/^\/payments\/(in|out)$/, () => money.payments], [/^\/expenses$/, () => money.expenses], [/^\/accounts$/, () => money.accounts], [/^\/account\/(\d+)$/, () => money.account],
  [/^\/reports$/, () => reports.index], [/^\/report\/(\w+)$/, () => reports.page], [/^\/settings(?:\/(\w+))?$/, () => settingsPage],
];
const MENU = [
  ['', [['/', 'Home', 1], ['/counter', 'Counter sale']]],
  ['Sales', [...['sale', 'estimate', 'sale_order', 'challan', 'credit_note'].map((t) => [`/docs/${t}`, DOC_TYPES[t].plural]), ['/payments/in', 'Payments received']]],
  ['Purchases', [...['purchase', 'purchase_order', 'debit_note'].map((t) => [`/docs/${t}`, DOC_TYPES[t].plural, 1]), ['/payments/out', 'Payments made', 1], ['/expenses', 'Expenses', 1]]],
  ['Records', [['/parties/customer', 'Customers'], ['/parties/supplier', 'Suppliers', 1], ['/items', 'Items and stock'], ['/accounts', 'Cash and bank', 1]]],
  ['', [['/reports', 'Reports', 1], ['/settings', 'Settings']]],
];

function shell() {
  const admin = app.user.role === 'admin';
  $('#app').innerHTML = html`<div class="shell"><div class="topbar"><button id="menu" aria-expanded="false">Menu</button><span>${app.settings.business.name}</span></div>
    <nav class="side" aria-label="Main"><div class="firm">${app.settings.business.name}</div>
      ${MENU.map(([g, links]) => { const l = links.filter((x) => admin || !x[2]); return l.length ? html`${g ? html`<div class="grp">${g}</div>` : ''}${l.map(([h, t]) => html`<a href="#${h}">${t}</a>`)}` : ''; })}
      <div class="foot">${app.user.name}<br><button id="out">Sign out</button><br><span class="small">${NAME}</span></div></nav>
    <div class="veil"></div><main id="main" tabindex="-1"></main></div>`;
  const sh = $('.shell'), toggle = (on) => { sh.classList.toggle('open', on); $('#menu').setAttribute('aria-expanded', on); };
  $('#menu').onclick = () => toggle(!sh.classList.contains('open')); $('.veil').onclick = () => toggle(false);
  $('.side').addEventListener('click', (e) => e.target.closest('a') && toggle(false));
  $('#out').onclick = (e) => act(e.target, async () => { await api('POST', '/logout'); location.hash = ''; location.reload(); });
}

let turn = 0;
async function route() {
  if (!app.user) return;
  const [path, query] = (location.hash.slice(1) || '/').split('?');
  const r = routes.find(([re]) => re.test(path)), mine = ++turn;
  const root = document.createElement('div');
  $$('.side a').forEach((a) => { const h = a.hash.slice(1); a.classList.toggle('on', h === path || (h !== '/' && path.startsWith(`${h}/`))); });
  document.title = NAME;
  try {
    if (!r) throw new Error('That page does not exist.');
    await r[1]()(root, r[0].exec(path).slice(1), Object.fromEntries(new URLSearchParams(query || '')));
  } catch (e) { root.innerHTML = html`<div class="card empty"><p>${e.message}</p><a class="btn" href="#/">Go home</a></div>`; }
  if (mine !== turn) return;                    // the user already moved on
  $('#main').replaceChildren(root); scrollTo(0, 0);
  const h = $('h1', root); if (h) document.title = `${h.textContent} · ${NAME}`;
  $('[data-focus]', root)?.focus();
}
addEventListener('hashchange', route);
addEventListener('reroute', route);
document.addEventListener('click', (e) => { const tr = e.target.closest('tr[data-href]'); if (tr && !e.target.closest('a,button,input,select')) location.hash = tr.dataset.href.slice(1); });
document.addEventListener('keydown', (e) => { if (e.altKey && e.code === 'KeyN' && app.user) { e.preventDefault(); location.hash = '/new/sale'; } });

function gate(body) { $('#app').innerHTML = html`<div class="login"><div class="spine"><p>${NAME}</p></div>${body}</div>`; }
function login() {
  gate(html`<form><h1>Sign in</h1>${field({ k: 'username', label: 'Username', required: 1 })}${field({ k: 'password', label: 'Password', type: 'password', auto: 'current-password', required: 1 })}<p class="err" role="alert"></p><button class="btn main">Sign in</button></form>`);
  $('[name=username]').autocomplete = 'username'; $('[name=username]').focus();
  submit([{ k: 'username' }, { k: 'password' }], '/login');
}
function submit(fields, url, shape = (v) => v) {
  $('form').onsubmit = async (e) => {
    e.preventDefault(); const b = $('form .btn.main'); b.disabled = true; $('.err').textContent = '';
    try { await api('POST', url, shape(readForm(e.target, fields))); await start(); } catch (x) { $('.err').textContent = x.message; b.disabled = false; }
  };
}
function setup(needKey) {
  const F = [...(needKey ? [{ k: 'key', label: 'Setup key', hint: 'Shown at the end of the deploy script.', required: 1, wide: 1 }] : []),
    { k: 'biz', label: 'Business name', required: 1, wide: 1 }, { k: 'regType', label: 'GST registration', type: 'select', options: [['regular', 'Regular'], ['composition', 'Composition scheme'], ['unregistered', 'Not registered for GST']] },
    { k: 'gstin', label: 'GSTIN', max: 15 }, { k: 'state', label: 'State', type: 'select', options: [['', 'Choose a state'], ...Object.entries(STATES)], hint: 'Decides CGST and SGST, or IGST.' }, { k: 'phone', label: 'Business phone' },
    { k: 'name', label: 'Your name', required: 1 }, { k: 'username', label: 'Username', required: 1 }, { k: 'password', label: 'Password', type: 'password', hint: 'At least 8 characters.', required: 1 }];
  gate(html`<form><h1>Set up your business</h1><div class="grid">${F.map((f) => field(f))}</div><p class="err" role="alert"></p><button class="btn main">Create my books</button></form>`);
  const el = $('form').elements;
  el.gstin.oninput = () => { if (STATES[el.gstin.value.slice(0, 2)]) el.state.value = el.gstin.value.slice(0, 2); };
  submit(F, '/setup', (v) => ({ key: v.key, name: v.name, username: v.username, password: v.password, business: { name: v.biz, regType: v.regType, gstin: v.gstin, state: v.state, phone: v.phone } }));
}
async function start() {
  const me = await GET('/me');
  if (me.setup) return setup(me.needKey);
  Object.assign(app, me);
  if (!me.user) return login();
  shell(); await route();
}
start().catch((e) => { gate(html`<form><h1>Cannot open the app</h1><p>${e.message}</p><button class="btn main">Try again</button></form>`); });
