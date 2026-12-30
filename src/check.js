// Small input checks used by every endpoint.
import { AppError } from './db.js';
import { STATES, gstinError } from '../public/js/gst.js';
const bad = (m) => { throw new AppError(m); };

export const str = (v, label, max = 200, required = false) => {
  const s = String(v ?? '').trim();
  if (required && !s) bad(`${label} is required`);
  if (s.length > max) bad(`${label} is too long (${max} characters at most)`);
  return s;
};
export const money = (v, label, { min = 0 } = {}) => {
  const n = Number(v || 0);
  if (!Number.isSafeInteger(n) || Math.abs(n) > 1e13) bad(`${label} is not a valid amount`);
  if (n < min) bad(min > 0 ? `${label} must be more than zero` : `${label} cannot be negative`);
  return n;
};
export const num = (v, label, min = 0, max = 1e9) => {
  const n = Number(v || 0);
  if (!Number.isFinite(n) || n < min || n > max) bad(`${label} must be between ${min} and ${max}`);
  return Math.round(n * 1000) / 1000;
};
export const date = (v, label = 'Date', required = true) => {
  if (!v && !required) return '';
  if (!/^20\d\d-\d\d-\d\d$/.test(v || '') || Number.isNaN(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) bad(`${label} is not a valid date`);
  return v;
};
export const oneOf = (v, label, list) => (list.includes(v) ? v : bad(`${label} is not valid`));
export const state = (v, label = 'State', required = false) => {
  if (!v && !required) return '';
  return STATES[v] ? v : bad(`Choose a ${label.toLowerCase()}`);
};
export const gstin = (v) => {
  const g = str(v, 'GSTIN', 15).toUpperCase();
  if (g && gstinError(g)) bad(gstinError(g));
  return g;
};
export const bool = (v) => (v === true || v === 1 ? 1 : 0);
