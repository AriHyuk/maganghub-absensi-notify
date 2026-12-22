import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateDaysRemaining,
  fetchPaymentClaim,
  formatGajianCountdown,
  getActivePaymentClaim,
  getGajianCycleInfo,
} from '../gajian.js';
import { generateMorningMotivation } from '../ai.js';

const SAMPLE_CLAIM_RESPONSE = {
  data: {
    id: 305966,
    period_start: '2026-11-21',
    period_end: '2026-12-20',
    result: 'PAYMENT_DUE',
    submitted_by: 'redacted-mentor-id',
    submitted_at: '2026-12-20T16:38:48.167701+07:00',
    participant: { email: 'redacted@example.com', national_id: '0000000000000000' },
    bank_account: { account_number: '******0000' },
    total_working_days: 20,
    payable_days: 20,
    calculation_snapshot: { rounding: 'FLOOR_TO_RUPIAH' },
  },
};

test('getGajianCycleInfo exposes periodStart/periodEnd and rolls over on Dec 23', () => {
  const dec22 = getGajianCycleInfo(new Date('2026-12-22T08:30:00+07:00'));
  assert.equal(dec22.periodStart, '2026-11-21');
  assert.equal(dec22.periodEnd, '2026-12-20');
  assert.equal(dec22.targetDateOnly, '2026-12-20');

  const dec23 = getGajianCycleInfo(new Date('2026-12-23T07:30:00+07:00'));
  assert.equal(dec23.periodStart, '2026-12-21');
  assert.equal(dec23.periodEnd, '2027-01-20');
  assert.equal(dec23.targetDateFormatted, '20 Januari 2027');
});

test('fetchPaymentClaim strips PII and returns null on 404', async () => {
  let calledUrl = '';
  const claim = await fetchPaymentClaim('jwt-token', 'cookie=1', '2026-11-21', {
    httpGet: async (url) => {
      calledUrl = url;
      return { data: SAMPLE_CLAIM_RESPONSE };
    },
  });

  assert.match(calledUrl, /\/api\/v1\/payment\/claims\?period_start=2026-11-21$/);
  assert.deepEqual(claim, {
    period_start: '2026-11-21',
    period_end: '2026-12-20',
    result: 'PAYMENT_DUE',
    submitted_at: '2026-12-20T16:38:48.167701+07:00',
    payable_days: 20,
    total_working_days: 20,
  });

  const missing = await fetchPaymentClaim('jwt-token', '', '2026-11-21', {
    httpGet: async () => {
      const err = new Error('Not found');
      err.response = { status: 404 };
      throw err;
    },
  });
  assert.equal(missing, null);

  const paginated = await fetchPaymentClaim('jwt-token', '', '2026-11-21', {
    httpGet: async () => ({
      data: {
        data: [
          { ...SAMPLE_CLAIM_RESPONSE.data, period_start: '2026-10-21', submitted_at: '2026-11-20T16:00:00+07:00' },
          SAMPLE_CLAIM_RESPONSE.data,
        ],
        page: 1,
        page_size: 20,
        total: 2,
      },
    }),
  });
  assert.deepEqual(paginated, {
    period_start: '2026-11-21',
    period_end: '2026-12-20',
    result: 'PAYMENT_DUE',
    submitted_at: '2026-12-20T16:38:48.167701+07:00',
    payable_days: 20,
    total_working_days: 20,
  });

  const emptyList = await fetchPaymentClaim('jwt-token', '', '2026-12-21', {
    httpGet: async () => ({ data: { data: [], page: 1, page_size: 20, total: 0 } }),
  });
  assert.equal(emptyList, null);
});

test('getActivePaymentClaim retries once after 401 refresh and degrades cleanly on failure', async () => {
  let attempts = 0;
  const refreshedResult = await getActivePaymentClaim('2026-11-21', {
    getSessionFn: async () => ({ token: 'expired', cookie: 'old-cookie' }),
    refreshFn: async (cookie) => {
      assert.equal(cookie, 'old-cookie');
      return { token: 'fresh', cookie: 'new-cookie' };
    },
    fetchFn: async (token) => {
      attempts += 1;
      if (token === 'expired') {
        const err = new Error('Unauthorized');
        err.response = { status: 401 };
        throw err;
      }
      return { submitted_at: '2026-12-20T16:38:48+07:00', payable_days: 20, total_working_days: 20 };
    },
  });
  assert.equal(attempts, 2);
  assert.equal(refreshedResult.status, 'submitted');

  const failedResult = await getActivePaymentClaim('2026-11-21', {
    getSessionFn: async () => ({ token: 'bad', cookie: '' }),
    fetchFn: async () => {
      throw new Error('network down');
    },
  });
  assert.deepEqual(failedResult, { claim: null, status: 'unavailable' });
});

test('Dec 19 morning shows H-X before opening date', () => {
  const now = new Date('2026-12-19T07:30:00+07:00');
  const info = getGajianCycleInfo(now);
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

test('Dec 20 afternoon without claim shows open window closing Dec 22', () => {
  const now = new Date('2026-12-20T17:00:00+07:00');
  const info = getGajianCycleInfo(now);
  assert.equal(
    formatGajianCountdown(info, now, { claimStatus: 'verified_none' }),
    '🚨 Jendela pengajuan sedang dibuka! Batas akhir 22 Desember 2026 pukul 23.59 WIB (sisa 55 jam).'
  );
});

test('Dec 22 with submitted claim shows sudah diajukan and rolls next target to Jan 20', async () => {
  const now = new Date('2026-12-22T08:30:00+07:00');
  const info = getGajianCycleInfo(now);
  const days = calculateDaysRemaining(info.targetOpensAt, now);
  const claim = {
    period_start: '2026-11-21',
    period_end: '2026-12-20',
    result: 'PAYMENT_DUE',
    submitted_at: '2026-12-20T16:38:48.167701+07:00',
    payable_days: 20,
    total_working_days: 20,
  };
  const msg = await generateMorningMotivation(days, info.targetDateFormatted, {
    gajianInfo: info,
    now,
    claim,
    claimStatus: 'submitted',
    aiFn: async () => '"Pagi, santai aja hari ini!"',
  });

  assert.match(msg, /Selasa, 22 Desember 2026/);
  assert.match(msg, /Santai aja hari ini!/);
  assert.doesNotMatch(msg, /Pagi, santai/);
  assert.match(msg, /sudah diajukan \(20 Des 2026 · 20\/20 hari kerja\)/);
  assert.match(msg, /Berikutnya: 20 Januari 2027 \(H-30\)\./);
  assert.doesNotMatch(msg, /Jendela pengajuan sedang dibuka/);
  assert.doesNotMatch(msg, /16\.00 WIB/);
});

test('Dec 22 without claim check notes portal status unavailable', () => {
  const now = new Date('2026-12-22T08:30:00+07:00');
  const info = getGajianCycleInfo(now);
  assert.match(
    formatGajianCountdown(info, now, { claimStatus: 'unavailable' }),
    /status portal belum tercek/
  );
});

test('generateMorningMotivation rotates fallback openers and escapes AI HTML', async () => {
  const info = getGajianCycleInfo(new Date('2026-12-22T08:30:00+07:00'));
  const day1 = await generateMorningMotivation(1, info.targetDateFormatted, {
    gajianInfo: info,
    now: new Date('2026-12-22T08:30:00+07:00'),
    useAi: false,
  });
  const day2 = await generateMorningMotivation(1, info.targetDateFormatted, {
    gajianInfo: info,
    now: new Date('2026-12-23T08:30:00+07:00'),
    useAi: false,
  });
  assert.notEqual(day1, day2);

  const escaped = await generateMorningMotivation(1, info.targetDateFormatted, {
    gajianInfo: info,
    now: new Date('2026-12-22T08:30:00+07:00'),
    aiFn: async () => 'Gas <script>alert(1)</script> & ngopi',
  });
  assert.match(escaped, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; ngopi/);
});
