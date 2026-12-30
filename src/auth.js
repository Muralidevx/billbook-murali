import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { get, run, insert, tx, AppError } from './db.js';
const scrypt = promisify(crypto.scrypt);
const DAYS = 14, sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

export async function hashPassword(p) {
  if (typeof p !== 'string' || p.length < 8 || p.length > 200) throw new AppError('Password must be at least 8 characters');
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(p, salt, 32)).toString('hex')}`;
}
async function verify(p, stored) {
  const [salt, hash] = stored.split(':');
  return crypto.timingSafeEqual(await scrypt(String(p).slice(0, 200), Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex'));
}
const DUMMY = `${'00'.repeat(16)}:${'00'.repeat(32)}`;   // same work for unknown users

const tries = new Map();
function limit(key) {
  const now = Date.now(), t = tries.get(key);
  if (tries.size > 5000) tries.clear();
  if (t && t.until > now && t.n >= 8) throw new AppError('Too many wrong attempts. Try again in 15 minutes.', 429);
  tries.set(key, t && t.until > now ? { n: t.n + 1, until: t.until } : { n: 1, until: now + 15 * 60_000 });
}

export async function login(username, password, ip) {
  limit(ip);
  const u = get('SELECT * FROM users WHERE username=? AND active=1', String(username || '').trim());
  const ok = await verify(password || '', u?.pass || DUMMY);
  if (!u || !ok) throw new AppError('Wrong username or password', 401);
  tries.delete(ip);
  return startSession(u.id);
}
export async function checkPassword(userId, password, ip) {
  limit(`${ip}:pw`);
  if (!(await verify(password || '', get('SELECT pass FROM users WHERE id=?', userId).pass))) throw new AppError('Current password is wrong');
  tries.delete(`${ip}:pw`);
}
export function startSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  tx(() => { run('DELETE FROM sessions WHERE expires<?', Date.now()); insert('sessions', { token: sha(token), user_id: userId, expires: Date.now() + DAYS * 864e5 }); });
  return token;
}
export const endSession = (token) => token && tx(() => run('DELETE FROM sessions WHERE token=?', sha(token)));
export const sessionUser = (token) => token && get(`SELECT u.id,u.name,u.username,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.active=1`, sha(token), Date.now());
export const cookie = (token, secure) => `sid=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? DAYS * 86400 : 0}${secure ? '; Secure' : ''}`;

// Copying the key often brings along spaces, quotes or capitals.
const plain = (k) => String(k || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
export function checkSetupKey(key, ip) {
  const want = process.env.SETUP_KEY;
  if (!want) return;
  limit(`${ip}:setup`);
  if (!crypto.timingSafeEqual(Buffer.from(sha(plain(key))), Buffer.from(sha(plain(want))))) throw new AppError('Setup key is wrong. It was shown when you deployed the app.', 403);
  tries.delete(`${ip}:setup`);                    // right key: mistakes in other boxes must not lock anyone out
}
