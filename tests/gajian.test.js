import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateDaysRemaining, formatGajianCountdown, getGajianCycleInfo } from '../gajian.js';
import { generateMorningMotivation } from '../ai.js';

test('Dec 19 morning shows H-X before opening date', () => {
  const now = new Date('2026-12-19T07:30:00+07:00');
  const info = getGajianCycleInfo(now);
  const days = calculateDaysRemaining(info.targetOpensAt, now);

  assert.equal(info.targetDateOnly, '2026-12-20');
  assert.equal(days, 2);
  assert.equal(
    formatGajianCountdown(info, now),
    'H-2 menuju pembukaan pengajuan (20 Desember 2026).'
  );
});

test('Dec 20 morning before 16:00 WIB shows opening today at 16.00', () => {
  const now = new Date('2026-12-20T07:30:00+07:00');
  const info = getGajianCycleInfo(now);

  assert.equal(
    formatGajianCountdown(info, now),
    'Hari ini pukul 16.00 WIB (20 Desember 2026).'
  );
});

test('Dec 20 afternoon after 16:00 WIB shows open window closing Dec 22', () => {
  const now = new Date('2026-12-20T17:00:00+07:00');
  const info = getGajianCycleInfo(now);

  assert.equal(
    formatGajianCountdown(info, now),
    '🚨 Jendela pengajuan sedang dibuka! Batas akhir 22 Desember 2026 pukul 23.59 WIB (sisa 55 jam).'
  );
});

test('Dec 22 morning greeting shows current WIB date and closing today', async () => {
  const now = new Date('2026-12-22T08:30:00+07:00');
  const info = getGajianCycleInfo(now);
  const days = calculateDaysRemaining(info.targetOpensAt, now);
  const msg = await generateMorningMotivation(days, info.targetDateFormatted, { gajianInfo: info, now });

  assert.match(msg, /Selasa, 22 Desember 2026/);
  assert.match(msg, /Jendela pengajuan sedang dibuka! Batas akhir hari ini pukul 23\.59 WIB \(sisa 16 jam\)\./);
  assert.doesNotMatch(msg, /20 Desember 2026/);
  assert.doesNotMatch(msg, /16\.00 WIB/);
});

test('Dec 23 morning rolls over to January 2027 cycle', async () => {
  const now = new Date('2026-12-23T07:30:00+07:00');
  const info = getGajianCycleInfo(now);
  const days = calculateDaysRemaining(info.targetOpensAt, now);
  const msg = await generateMorningMotivation(days, info.targetDateFormatted, { gajianInfo: info, now });

  assert.equal(info.targetDateOnly, '2027-01-20');
  assert.equal(info.targetDateFormatted, '20 Januari 2027');
  assert.match(msg, /Rabu, 23 Desember 2026/);
  assert.match(msg, /H-29 menuju pembukaan pengajuan \(20 Januari 2027\)\./);
});
