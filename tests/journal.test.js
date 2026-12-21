import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadJournalMemory,
  addJournalMemoryNote,
  appendJournalHistory,
  validateJournalLengths,
  getPendingAttendance,
  savePendingAttendance,
  updatePendingAttendance,
  clearPendingAttendance,
} from '../journalStore.js';
import { generateNarrativeJournal } from '../ai.js';
import { submitAttendanceWithDailyLog, isLocationRequiredError } from '../attendance.js';

function withTmp(fn) {
  return async () => {
    const orig = process.cwd();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-test-'));
    try {
      process.chdir(dir);
      await fn(dir);
    } finally {
      process.chdir(orig);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

const longText = (prefix) => `${prefix} `.repeat(15).trim();

test('journal memory stores context notes and caps rolling history', withTmp(async () => {
  assert.equal(loadJournalMemory(), '');
  addJournalMemoryNote('Project utama: Website Diklat');
  addJournalMemoryNote('Istilah wap biasanya maksudnya WAF');
  for (let i = 1; i <= 12; i++) {
    appendJournalHistory(`2026-12-${String(i).padStart(2, '0')}`, `Aktivitas hari ke-${i}`);
  }
  const mem = loadJournalMemory();
  assert.match(mem, /Website Diklat/);
  assert.match(mem, /Istilah wap/);
  assert.doesNotMatch(mem, /2026-12-01:/);
  assert.match(mem, /2026-12-12:/);
}));

test('pending attendance enforces TTL, mode updates, and min 100 char validation', withTmp(async () => {
  const t0 = 1_000_000;
  savePendingAttendance({
    date: '2026-12-21',
    story: 'rapat dan fix WAF',
    activity_log: longText('Mengikuti rapat evaluasi anggaran dan perbaikan WAF'),
    lesson_learned: longText('Memahami keseimbangan aturan WAF dan sanitasi'),
    obstacles: 'terlalu pendek',
  }, t0);

  const active = getPendingAttendance('2026-12-21', t0 + 1000);
  assert.equal(active.mode, 'confirm');
  assert.equal(validateJournalLengths(active).ok, false);
  assert.equal(validateJournalLengths(active).short[0].key, 'obstacles');

  updatePendingAttendance({ mode: 'waiting_revision' }, '2026-12-21', t0 + 2000);
  assert.equal(getPendingAttendance('2026-12-21', t0 + 3000).mode, 'waiting_revision');
  assert.equal(getPendingAttendance('2026-12-22', t0 + 3000), null);
  assert.equal(getPendingAttendance('2026-12-21', t0 + 31 * 60_000), null);
  clearPendingAttendance();
  assert.equal(getPendingAttendance('2026-12-21', t0), null);
}));

test('generateNarrativeJournal parses structured JSON and surfaces assumptions', async () => {
  const draft = await generateNarrativeJournal('rapat & fix wap di konten page', {
    memory: '- Website Diklat\n- wap biasanya WAF',
    date: '2026-12-21',
    summarizeFn: async () => '```json\n' + JSON.stringify({
      assumptions: 'Aku baca "wap" sebagai WAF.',
      activity_log: longText('Mengikuti rapat evaluasi dan memperbaiki WAF'),
      lesson_learned: longText('Belajar menyusun perencanaan dan sanitasi HTML'),
      obstacles: longText('Halaman konten sempat terblokir WAF saat disimpan'),
      memory_note: 'Fix WAF pada halaman konten Website Diklat',
    }) + '\n```',
  });
  assert.equal(draft.assumptions, 'Aku baca "wap" sebagai WAF.');
  assert.ok(draft.activity_log.length >= 100);
  assert.equal(validateJournalLengths(draft).ok, true);
});

test('submitAttendanceWithDailyLog prevents double submit, handles location_required, and verifies post', async () => {
  const basePayload = {
    date: '2026-12-21',
    activity_log: longText('Uraian kegiatan harian yang cukup panjang'),
    lesson_learned: longText('Pembelajaran teknis yang diperoleh hari ini'),
    obstacles: longText('Kendala teknis dan langkah penanganannya'),
  };

  const dup = await submitAttendanceWithDailyLog(basePayload, {
    checkFn: async () => ({ kind: 'record', status: 'PRESENT', approval: 'SUBMITTED' }),
    postFn: async () => { throw new Error('must not post'); },
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, 'already_submitted');

  assert.equal(isLocationRequiredError(422, { message: 'latitude is required' }), true);
  assert.equal(isLocationRequiredError(500, { message: 'latitude is required' }), false);

  const needLoc = await submitAttendanceWithDailyLog(basePayload, {
    checkFn: async () => ({ kind: 'missing' }),
    sessionFn: async () => ({ token: 'tok', cookie: 'c' }),
    postFn: async () => {
      const err = new Error('422');
      err.response = { status: 422, data: { message: 'Lokasi latitude/longitude wajib diisi.' } };
      throw err;
    },
  });
  assert.equal(needLoc.ok, false);
  assert.equal(needLoc.reason, 'location_required');

  let checks = 0;
  let capturedBody = null;
  const ok = await submitAttendanceWithDailyLog({ ...basePayload, latitude: -6.2, longitude: 106.8 }, {
    checkFn: async () => (++checks === 1 ? { kind: 'missing' } : { kind: 'record', status: 'PRESENT', approval: 'SUBMITTED' }),
    sessionFn: async () => ({ token: 'tok', cookie: 'c' }),
    postFn: async (_url, body) => {
      capturedBody = body;
      return { status: 201, data: { ok: true } };
    },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.verified, true);
  assert.equal(capturedBody.status, 'PRESENT');
  assert.equal(capturedBody.latitude, -6.2);
  assert.equal(capturedBody.longitude, 106.8);
});
