import { $, html, GET } from './ui.js';
import { invoice, docTitle } from './invoice.js';
try {
  const { doc, settings } = await GET(`/public/${encodeURIComponent(location.pathname.split('/').pop())}`);
  document.title = `${docTitle(doc)} ${doc.number}`.replaceAll('/', '-');
  $('#app').innerHTML = html`<div class="bar"><button class="btn main">Print or save as PDF</button></div><div class="paperwrap">${invoice(doc, settings)}</div>`;
  $('.bar button').onclick = () => print();
} catch (e) { $('#app').innerHTML = html`<div class="card empty">${e.message}</div>`; }
