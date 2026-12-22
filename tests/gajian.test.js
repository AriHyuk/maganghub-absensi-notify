import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateDaysRemaining,
  fetchPaymentClaim,
  formatGajianCountdown,
  getActivePaymentClaim,
  getGajianCycleInfo,
  getGajianReadiness,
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

test('getGajianCycleInfo rolls active period on day 21 and computes periodNumber', () => {
  const dec20 = getGajianCycleInfo(new Date('2026-12-20T10:00:00+07:00'));
  assert.equal(dec20.periodNumber, 3);
  assert.equal(dec20.periodStart, '2026-11-21');
  assert.equal(dec20.periodEnd, '2026-12-20');
  assert.equal(dec20.checkClaimPeriodStart, '2026-11-21');

  const dec21 = getGajianCycleInfo(new Date('2026-12-21T07:30:00+07:00'));
  assert.equal(dec21.periodNumber, 4);
  assert.equal(dec21.periodStart, '2026-12-21');
  assert.equal(dec21.periodEnd, '2027-01-20');
  assert.equal(dec21.periodStr, '21 Desember 2026 – 20 Januari 2027');
  assert.equal(dec21.previousCycle.periodNumber, 3);
  assert.equal(dec21.checkClaimPeriodStart, '2026-11-21');

  const dec26 = getGajianCycleInfo(new Date('2026-12-26T07:30:00+07:00'));
  assert.equal(dec26.periodNumber, 4);
  assert.equal(dec26.checkClaimPeriodStart, '2026-12-21');

  const jan21 = getGajianCycleInfo(new Date('2027-01-21T07:30:00+07:00'));
  assert.equal(jan21.periodNumber, 5);
  assert.equal(jan21.periodStart, '2027-01-21');
  assert.equal(jan21.periodEnd, '2027-02-20');
});

test('fetchPaymentClaim strips PII, matches period_start in paginated arrays, and handles 404/empty', async () => {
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
  assert.equal(paginated.period_start, '2026-11-21');
  assert.equal(paginated.submitted_at, '2026-12-20T16:38:48.167701+07:00');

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

test('Dec 19 and Dec 20 phases show Periode 3 status accurately', () => {
  const dec19 = new Date('2026-12-19T07:30:00+07:00');
  assert.equal(
    formatGajianCountdown(getGajianCycleInfo(dec19), dec19),
    'Periode 3 (21 Nov – 20 Des 2026): H-2 menuju pembukaan pengajuan (20 Desember 2026).'
  );

  const dec20Am = new Date('2026-12-20T07:30:00+07:00');
  assert.equal(
    formatGajianCountdown(getGajianCycleInfo(dec20Am), dec20Am),
    'Periode 3: Hari ini pukul 16.00 WIB (20 Desember 2026).'
  );

  const dec20Pm = new Date('2026-12-20T17:00:00+07:00');
  assert.equal(
    formatGajianCountdown(getGajianCycleInfo(dec20Pm), dec20Pm, { claimStatus: 'verified_none' }),
    '🚨 Jendela pengajuan Periode 3 sedang dibuka! Batas akhir 22 Desember 2026 pukul 23.59 WIB (sisa 55 jam).'
  );

  assert.match(
    formatGajianCountdown(getGajianCycleInfo(dec20Pm), dec20Pm, {
      claim: { submitted_at: '2026-12-20T16:38:48+07:00', payable_days: 20, total_working_days: 20 },
      claimStatus: 'submitted',
    }),
    /✅ Periode 3 \(21 November – 20 Desember 2026\) sudah diajukan \(20 Des 2026 · 20\/20 hari kerja\)\. Berikutnya: 20 Januari 2027 \(H-31\)\./
  );
});

test('Dec 21 without previous claim still reminds Periode 3', () => {
  const now = new Date('2026-12-21T08:00:00+07:00');
  const info = getGajianCycleInfo(now);
  assert.match(
    formatGajianCountdown(info, now, { claimStatus: 'verified_none' }),
    /🚨 Jendela pengajuan Periode 3 \(21 Nov – 20 Des 2026\) sedang dibuka! Batas akhir 22 Desember 2026 pukul 23\.59 WIB/
  );
});

test('Dec 22 with submitted Periode 3 claim displays Periode 4 and previous confirmation', async () => {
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
  assert.match(msg, /Periode 4 \(21 Des 2026 – 20 Jan 2027\): H-30 menuju pengajuan 20 Januari 2027\./);
  assert.match(msg, /Periode 3 sebelumnya sudah diajukan \(20 Des 2026 · 20\/20 hari kerja\)\./);
  assert.doesNotMatch(msg, /Jendela pengajuan/);
});

test('Dec 22 without portal check warns status portal belum tercek', () => {
  const now = new Date('2026-12-22T08:30:00+07:00');
  const info = getGajianCycleInfo(now);
  assert.match(
    formatGajianCountdown(info, now, { claimStatus: 'unavailable' }),
    /Periode 3 .*status portal belum tercek/
  );
});

test('getGajianReadiness queries active Periode 4, prints blockers, and summarizes Periode 3', async () => {
  const calledUrls = [];
  const mockHttpGet = async (url) => {
    calledUrls.push(url);
    if (url.includes('/readiness') && url.includes('period_start=2026-12-21')) {
      return {
        data: {
          data: {
            period_start: '2026-12-21',
            period_end: '2027-01-20',
            submission_window: {
              opens_at: '2027-01-20T16:00:00+07:00',
              closes_at: '2027-01-22T23:59:59+07:00',
              is_open: false,
            },
            blockers: [
              { code: 'SUBMISSION_WINDOW_CLOSED', message: 'Di luar periode.' },
              { code: 'MONTHLY_REPORT_INCOMPLETE', message: 'Evaluasi bulanan untuk periode ini belum diselesaikan.' },
            ],
          },
        },
      };
    }
    if (url.includes('/claims?period_start=2026-11-21')) {
      return { data: { data: [SAMPLE_CLAIM_RESPONSE.data], page: 1, page_size: 20, total: 1 } };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const text = await getGajianReadiness('jwt-token', '', {
    now: new Date('2026-12-22T10:45:00+07:00'),
    httpGet: mockHttpGet,
  });

  assert.ok(calledUrls.some((u) => u.includes('/readiness') && u.includes('period_start=2026-12-21')));
  assert.ok(!calledUrls.some((u) => u.includes('period_start=2026-09-21')));
  assert.match(text, /<b>Periode 4:<\/b> 21 Desember 2026 – 20 Januari 2027/);
  assert.match(text, /H-30<\/b> menuju pembukaan pengajuan/);
  assert.match(text, /Periode 3 sebelumnya: ✅ Sudah diajukan \(20 Des 2026 · 20\/20 hari kerja\)/);
  assert.match(text, /Evaluasi bulanan untuk periode ini belum diselesaikan\./);
  assert.doesNotMatch(text, /Di luar periode\./);
});

test('getGajianReadiness warns if previous cycle is still unsubmitted and open (override)', async () => {
  const mockHttpGet = async (url) => {
    if (url.includes('/readiness') && url.includes('period_start=2026-12-21')) {
      return {
        data: {
          data: {
            submission_window: {
              opens_at: '2027-01-20T16:00:00+07:00',
              closes_at: '2027-01-22T23:59:59+07:00',
              is_open: false,
            },
            blockers: [],
          },
        },
      };
    }
    if (url.includes('/claims?period_start=2026-11-21')) {
      return { data: { data: [], page: 1, page_size: 20, total: 0 } };
    }
    if (url.includes('/readiness') && url.includes('period_start=2026-11-21')) {
      return {
        data: {
          data: {
            submission_window: {
              opens_at: '2026-12-20T16:00:00+07:00',
              closes_at: '2026-12-23T23:59:00+07:00',
              is_open: true,
            },
          },
        },
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const text = await getGajianReadiness('jwt-token', '', {
    now: new Date('2026-12-22T10:45:00+07:00'),
    httpGet: mockHttpGet,
  });

  assert.match(text, /🚨 <b>Periode 3 \(21 Nov – 20 Des 2026\) BELUM DIAJUKAN!<\/b> Sisa <b>38 jam lagi<\/b>/);
  assert.match(text, /<b>Periode 4:<\/b> 21 Desember 2026 – 20 Januari 2027/);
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
    aiFn: async () => 'Gas <script>alert(1)</script> & ngopi!',
  });
  assert.match(escaped, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; ngopi!/);

  const truncated = await generateMorningMotivation(1, info.targetDateFormatted, {
    gajianInfo: info,
    now: new Date('2026-12-22T08:30:00+07:00'),
    aiFn: async () => 'Sem',
  });
  assert.doesNotMatch(truncated, /\nSem\n/);
});
