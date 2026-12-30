import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
const FILE = path.join(DATA_DIR, 'billing.db');
const BACKUPS = path.join(DATA_DIR, 'backups');
// Azure's /home is a network share where SQLite file locks fail ("database is locked").
// DB_VFS=unix-none turns the locks off (needs Node 22.15+/24). That is only safe with a single
// writer, so the lease file below makes an old instance stop writing once a new one starts.
const VFS = process.env.DB_VFS || '';
const LEASE = path.join(DATA_DIR, 'instance.lease');
const instanceId = crypto.randomUUID();

export let db;
export class AppError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN('admin','staff')), active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS parties(id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'customer', phone TEXT DEFAULT '',
  email TEXT DEFAULT '', gstin TEXT DEFAULT '', state TEXT DEFAULT '', address TEXT DEFAULT '', ship_address TEXT DEFAULT '',
  opening INTEGER NOT NULL DEFAULT 0, credit_limit INTEGER NOT NULL DEFAULT 0, credit_days INTEGER NOT NULL DEFAULT 0,
  price_type TEXT NOT NULL DEFAULT 'retail', archived INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'goods', code TEXT DEFAULT '', hsn TEXT DEFAULT '',
  unit TEXT DEFAULT 'PCS', category TEXT DEFAULT '', sale_price INTEGER NOT NULL DEFAULT 0, sale_incl INTEGER NOT NULL DEFAULT 0,
  purchase_price INTEGER NOT NULL DEFAULT 0, gst REAL NOT NULL DEFAULT 0, cess REAL NOT NULL DEFAULT 0, opening_qty REAL NOT NULL DEFAULT 0,
  min_qty REAL NOT NULL DEFAULT 0, alt_unit TEXT NOT NULL DEFAULT '', alt_factor REAL NOT NULL DEFAULT 0,
  trade_price INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX IF NOT EXISTS items_code ON items(code) WHERE code<>'';
CREATE TABLE IF NOT EXISTS stock_adjust(id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id), date TEXT NOT NULL, qty REAL NOT NULL,
  cost INTEGER NOT NULL DEFAULT 0, reason TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS docs(id INTEGER PRIMARY KEY, type TEXT NOT NULL, number TEXT NOT NULL, fy TEXT NOT NULL, seq INTEGER NOT NULL, date TEXT NOT NULL,
  due_date TEXT DEFAULT '', party_id INTEGER REFERENCES parties(id), party_name TEXT DEFAULT '', party_phone TEXT DEFAULT '', party_gstin TEXT DEFAULT '',
  party_state TEXT DEFAULT '', party_address TEXT DEFAULT '', ship_address TEXT DEFAULT '', pos TEXT NOT NULL DEFAULT '', inter INTEGER NOT NULL DEFAULT 0,
  supplier_ref TEXT DEFAULT '', ref_id INTEGER REFERENCES docs(id), status TEXT NOT NULL DEFAULT 'open', tax_mode TEXT NOT NULL DEFAULT 'regular',
  rcm INTEGER NOT NULL DEFAULT 0, subtotal INTEGER NOT NULL, discount INTEGER NOT NULL, taxable INTEGER NOT NULL, cgst INTEGER NOT NULL, sgst INTEGER NOT NULL,
  igst INTEGER NOT NULL, cess INTEGER NOT NULL, round_off INTEGER NOT NULL, total INTEGER NOT NULL, notes TEXT DEFAULT '', custom TEXT DEFAULT '{}',
  share_token TEXT UNIQUE, created_by TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(type,number));
CREATE INDEX IF NOT EXISTS docs_date ON docs(type,date);
CREATE INDEX IF NOT EXISTS docs_party ON docs(party_id);
CREATE INDEX IF NOT EXISTS docs_ref ON docs(ref_id);
CREATE TABLE IF NOT EXISTS doc_lines(id INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL REFERENCES docs(id) ON DELETE CASCADE, item_id INTEGER REFERENCES items(id),
  name TEXT NOT NULL, descr TEXT DEFAULT '', hsn TEXT DEFAULT '', unit TEXT DEFAULT '', qty REAL NOT NULL, rate INTEGER NOT NULL, incl INTEGER NOT NULL DEFAULT 0,
  disc_pct REAL NOT NULL DEFAULT 0, gst REAL NOT NULL DEFAULT 0, cess_pct REAL NOT NULL DEFAULT 0, taxable INTEGER NOT NULL, cgst INTEGER NOT NULL,
  sgst INTEGER NOT NULL, igst INTEGER NOT NULL, cess INTEGER NOT NULL, total INTEGER NOT NULL, cost INTEGER NOT NULL DEFAULT 0,
  factor REAL NOT NULL DEFAULT 1); -- factor: stock units in one line unit, e.g. 100 when a BOX holds 100 PCS
CREATE INDEX IF NOT EXISTS lines_doc ON doc_lines(doc_id);
CREATE INDEX IF NOT EXISTS lines_item ON doc_lines(item_id);
CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT 'bank', opening INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS payments(id INTEGER PRIMARY KEY, dir TEXT NOT NULL CHECK(dir IN('in','out')), number TEXT NOT NULL, fy TEXT NOT NULL, seq INTEGER NOT NULL,
  date TEXT NOT NULL, party_id INTEGER REFERENCES parties(id), account_id INTEGER NOT NULL REFERENCES accounts(id), mode TEXT DEFAULT 'Cash', ref TEXT DEFAULT '',
  amount INTEGER NOT NULL CHECK(amount>0), notes TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'ok', with_doc INTEGER REFERENCES docs(id), created_by TEXT DEFAULT '', UNIQUE(dir,number));
CREATE TABLE IF NOT EXISTS allocations(payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE, doc_id INTEGER NOT NULL REFERENCES docs(id),
  amount INTEGER NOT NULL CHECK(amount>0), PRIMARY KEY(payment_id,doc_id));
CREATE INDEX IF NOT EXISTS alloc_doc ON allocations(doc_id);
CREATE TABLE IF NOT EXISTS expenses(id INTEGER PRIMARY KEY, date TEXT NOT NULL, category TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0),
  account_id INTEGER NOT NULL REFERENCES accounts(id), notes TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS transfers(id INTEGER PRIMARY KEY, date TEXT NOT NULL, from_id INTEGER REFERENCES accounts(id), to_id INTEGER REFERENCES accounts(id),
  amount INTEGER NOT NULL CHECK(amount>0), notes TEXT DEFAULT '');

DROP VIEW IF EXISTS stock_moves;
CREATE VIEW stock_moves AS
  SELECT l.item_id, d.date, d.id doc_id, d.type, d.number ref, d.party_name party,
    CASE WHEN d.type IN('purchase','credit_note') THEN l.qty*l.factor ELSE -l.qty*l.factor END qty
  FROM doc_lines l JOIN docs d ON d.id=l.doc_id JOIN items i ON i.id=l.item_id
  WHERE i.kind='goods' AND (d.type IN('sale','purchase','credit_note','debit_note') AND d.status<>'cancelled' OR d.type='challan' AND d.status='open')
  UNION ALL SELECT item_id, date, NULL, 'adjustment', reason, '', qty FROM stock_adjust;
DROP VIEW IF EXISTS doc_paid;
CREATE VIEW doc_paid AS SELECT a.doc_id, SUM(a.amount) paid FROM allocations a JOIN payments p ON p.id=a.payment_id WHERE p.status='ok' GROUP BY a.doc_id;
DROP VIEW IF EXISTS doc_due;
CREATE VIEW doc_due AS SELECT d.id, COALESCE(p.paid,0) paid,
  CASE WHEN d.status='cancelled' OR d.type NOT IN('sale','purchase','credit_note','debit_note') OR (d.type IN('credit_note','debit_note') AND d.ref_id IS NOT NULL) THEN 0
  ELSE MAX(0, d.total-COALESCE(p.paid,0)-COALESCE((SELECT SUM(n.total-COALESCE(np.paid,0)) FROM docs n LEFT JOIN doc_paid np ON np.doc_id=n.id
    WHERE n.ref_id=d.id AND n.type IN('credit_note','debit_note') AND n.status<>'cancelled'),0)) END due
  FROM docs d LEFT JOIN doc_paid p ON p.doc_id=d.id;
DROP VIEW IF EXISTS party_moves;
CREATE VIEW party_moves AS
  SELECT party_id, date, type kind, id ref_id, number, CASE WHEN type IN('sale','debit_note') THEN total ELSE -total END amount
    FROM docs WHERE party_id IS NOT NULL AND status<>'cancelled' AND type IN('sale','purchase','credit_note','debit_note')
  UNION ALL SELECT party_id, date, 'payment_'||dir, id, number, CASE dir WHEN 'in' THEN -amount ELSE amount END FROM payments WHERE party_id IS NOT NULL AND status='ok';
DROP VIEW IF EXISTS account_moves;
CREATE VIEW account_moves AS
  SELECT p.account_id, p.date, 'payment_'||p.dir kind, p.number||' '||COALESCE(t.name,'Walk-in')||CASE WHEN p.ref<>'' THEN ' ('||p.ref||')' ELSE '' END descr,
    CASE p.dir WHEN 'in' THEN p.amount ELSE -p.amount END amount FROM payments p LEFT JOIN parties t ON t.id=p.party_id WHERE p.status='ok'
  UNION ALL SELECT account_id, date, 'expense', category||CASE WHEN notes<>'' THEN ': '||notes ELSE '' END, -amount FROM expenses
  UNION ALL SELECT from_id, date, 'transfer', CASE WHEN to_id IS NULL THEN 'Money taken out ' ELSE 'Transfer out ' END||notes, -amount FROM transfers WHERE from_id IS NOT NULL
  UNION ALL SELECT to_id, date, 'transfer', CASE WHEN from_id IS NULL THEN 'Money added ' ELSE 'Transfer in ' END||notes, amount FROM transfers WHERE to_id IS NOT NULL;
`;

const cache = new Map();
export const q = (sql) => { let s = cache.get(sql); if (!s) cache.set(sql, (s = db.prepare(sql))); return s; };
export const all = (sql, ...p) => q(sql).all(...p);
export const get = (sql, ...p) => q(sql).get(...p);
export const run = (sql, ...p) => q(sql).run(...p);

let depth = 0;
/** Every write goes through here: one atomic transaction, and only while this instance holds the lease. */
export function tx(fn) {
  if (depth) return fn();
  if (VFS && fs.readFileSync(LEASE, 'utf8') !== instanceId) throw new AppError('A newer copy of the app is running. Reload the page.', 503);
  db.exec('BEGIN IMMEDIATE'); depth = 1;
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } throw e; }
  finally { depth = 0; }
}

export function insert(table, row) {
  const k = Object.keys(row);
  return Number(run(`INSERT INTO ${table}(${k}) VALUES(${k.map(() => '?')})`, ...Object.values(row)).lastInsertRowid);
}
export function update(table, id, row) {
  const k = Object.keys(row);
  return run(`UPDATE ${table} SET ${k.map((x) => `${x}=?`)} WHERE id=?`, ...Object.values(row), id).changes;
}

function openFile(file) {
  const h = new DatabaseSync(VFS ? `file:${encodeURI(file)}?vfs=${VFS}` : file);
  h.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  return h;
}
function open() {
  cache.clear();
  db = openFile(FILE);
  db.exec(SCHEMA);
  if (!get('SELECT 1 x FROM accounts')) { insert('accounts', { name: 'Cash', kind: 'cash' }); insert('accounts', { name: 'Bank', kind: 'bank' }); }
}

export async function init() {
  fs.mkdirSync(BACKUPS, { recursive: true });
  if (VFS) { fs.writeFileSync(LEASE, instanceId); await new Promise((r) => setTimeout(r, 3000)); }
  open();
  dailyBackup();
  setInterval(dailyBackup, 3600_000).unref();
}

function snapshot(file) { fs.rmSync(file, { force: true }); db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`); }

function dailyBackup() {
  try {
    const f = path.join(BACKUPS, `billing-${today()}.db`);
    if (fs.existsSync(f)) return;
    snapshot(f);
    for (const old of fs.readdirSync(BACKUPS).filter((x) => /^billing-\d{4}-\d\d-\d\d\.db$/.test(x)).sort().slice(0, -7)) fs.rmSync(path.join(BACKUPS, old));
  } catch (e) { console.error('Daily backup failed:', e.message); }
}

export function backupBytes() {
  const f = path.join(DATA_DIR, `download-${crypto.randomUUID()}.db`);
  try { snapshot(f); return fs.readFileSync(f); } finally { fs.rmSync(f, { force: true }); }
}

export function restoreBytes(bytes) {
  if (bytes.subarray(0, 15).toString() !== 'SQLite format 3') throw new AppError('That file is not a backup from this app.');
  const tmp = path.join(DATA_DIR, 'restore.db');
  fs.writeFileSync(tmp, bytes);
  try {
    const t = openFile(tmp);
    try {
      if (t.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error();
      t.prepare('SELECT id,number,total FROM docs LIMIT 1').all();
      if (!t.prepare("SELECT 1 x FROM users WHERE role='admin' AND active=1").get()) throw new Error();
    } finally { t.close(); }
  } catch { fs.rmSync(tmp, { force: true }); throw new AppError('That backup is damaged or was not made by this app. Nothing was changed.'); }
  tx(() => {});                                   // confirms this instance may write
  snapshot(path.join(BACKUPS, 'before-restore.db'));
  db.close(); fs.renameSync(tmp, FILE); open();
}

export const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10); // India time

export const DEFAULTS = {
  business: { name: '', gstin: '', state: '', address: '', phone: '', email: '', regType: 'regular', logo: '', signature: '' },
  bank: { name: '', account: '', ifsc: '', upi: '' },
  invoice: { theme: 'classic', color: '#8a1538', terms: 'Goods once sold will not be taken back or exchanged.', footer: 'Thank you for your business.', showBank: true, showQr: true, roundOff: true },
  numbering: {},          // {sale:{prefix,start}}
  customFields: [],       // names of extra fields on documents, e.g. "Vehicle no."
  stock: { blockNegative: false },
  lists: { units: ['PCS', 'BAG', 'KG', 'TON', 'FT', 'MTR', 'SQFT', 'CFT', 'BUNDLE', 'BOX', 'ROLL', 'LTR', 'PKT', 'SET', 'PAIR', 'LOAD', 'NOS'], expenses: ['Rent', 'Salary', 'Loading & unloading', 'Transport', 'Electricity', 'Phone & internet', 'Tea & snacks', 'Repairs', 'Other'], modes: ['Cash', 'UPI', 'Bank transfer', 'Card', 'Cheque'] },
};
export function settings() {
  const s = structuredClone(DEFAULTS);
  for (const r of all('SELECT * FROM settings')) { const v = JSON.parse(r.value); s[r.key] = Array.isArray(v) ? v : { ...s[r.key], ...v }; }
  return s;
}
export const setSetting = (k, v) => run('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, JSON.stringify(v));
