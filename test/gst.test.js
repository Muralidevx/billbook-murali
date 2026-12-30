import test from 'node:test';
import assert from 'node:assert/strict';
import { calcDoc, amountInWords, financialYear, gstinError, gstinChecksum } from '../public/js/gst.js';

test('same-state sale splits GST into equal CGST and SGST', () => {
  const r = calcDoc({ lines: [{ qty: 2, rate: 50000, gst: 18 }] });
  assert.deepEqual([r.taxable, r.cgst, r.sgst, r.igst, r.total], [100000, 9000, 9000, 0, 118000]);
});
test('other-state sale uses IGST', () => {
  const r = calcDoc({ lines: [{ qty: 1, rate: 100000, gst: 5 }], inter: true });
  assert.deepEqual([r.cgst, r.igst, r.total], [0, 5000, 105000]);
});
test('tax-inclusive price adds back to exactly the price typed', () => {
  for (let p = 1; p < 30000; p += 37) for (const gst of [5, 18, 40]) for (const inter of [true, false]) {
    const r = calcDoc({ lines: [{ qty: 1, rate: p, gst, incl: 1, cess_pct: gst === 40 ? 12 : 0 }], inter, roundOff: false });
    assert.equal(r.total, p); assert.equal(r.cgst, r.sgst);
  }
});
test('bill discount lowers tax and is fully shared out', () => {
  const r = calcDoc({ lines: [{ qty: 1, rate: 10000, gst: 18 }, { qty: 1, rate: 20000, gst: 5 }, { qty: 3, rate: 3333, gst: 5 }], discount: 1000, roundOff: false });
  assert.equal(r.subtotal - r.taxable, 1000);
  assert.equal(r.lines.reduce((s, l) => s + l.taxable, 0), r.taxable);
  assert.equal(r.total, r.taxable + r.cgst + r.sgst);
});
test('random bills always add up', () => {
  const R = (n) => Math.floor(Math.random() * n);
  for (let i = 0; i < 3000; i++) {
    const lines = Array.from({ length: 1 + R(6) }, () => ({ qty: (1 + R(5000)) / 1000, rate: R(99999), gst: [0, 5, 18, 40][R(4)], incl: R(2), disc_pct: R(100) }));
    const r = calcDoc({ lines, discount: R(20000), inter: !!R(2) });
    assert.equal(r.lines.reduce((s, l) => s + l.total, 0) + r.round_off, r.total);
    assert.ok(r.lines.every((l) => l.taxable >= 0)); assert.equal(r.total % 100, 0); assert.equal(r.subtotal - r.discount, r.taxable);
  }
});
test('reverse charge shows tax but does not add it; bill of supply has none', () => {
  const l = [{ qty: 1, rate: 10000, gst: 18 }];
  assert.equal(calcDoc({ lines: l, rcm: true }).total, 10000); assert.equal(calcDoc({ lines: l, rcm: true }).cgst, 900);
  assert.equal(calcDoc({ lines: l, taxed: false }).cgst, 0);
});
test('words, financial year and GSTIN check', () => {
  assert.equal(amountInWords(12345678_50), 'Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Fifty Paise Only');
  assert.equal(financialYear('2026-03-31'), '25-26'); assert.equal(financialYear('2026-04-01'), '26-27');
  assert.equal(gstinError('27AAPFU0939F1ZV'), ''); assert.match(gstinError('27AAPFU0939F1ZX'), /typing mistake/);
  assert.equal(gstinChecksum('27AAPFU0939F1Z'), 'V');
});
