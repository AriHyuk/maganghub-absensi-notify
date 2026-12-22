import test from 'node:test';
import assert from 'node:assert/strict';
import { getInternshipCycleInfo, getMonthlyRekap, getPeriodRekap } from '../rekap.js';

test('getInternshipCycleInfo computes active Periode 4 on Dec 22 and Periode 3 on Dec 20', () => {
  const dec20 = getInternshipCycleInfo(new Date('2026-12-20T12:00:00+07:00'));
  assert.equal(dec20.periodNumber, 3);
  assert.equal(dec20.periodStart, '2026-11-21');
  assert.equal(dec20.periodEnd, '2026-12-20');

  const dec22 = getInternshipCycleInfo(new Date('2026-12-22T11:08:00+07:00'));
  assert.equal(dec22.periodNumber, 4);
  assert.equal(dec22.periodStart, '2026-12-21');
  assert.equal(dec22.periodEnd, '2027-01-20');
});

test('getMonthlyRekap queries active period range (21-20) instead of calendar month', async () => {
  let calledUrl = '';
  const text = await getMonthlyRekap('jwt-token', '', {
    now: new Date('2026-12-22T11:08:00+07:00'),
    httpGet: async (url) => {
      calledUrl = url;
      return {
        data: {
          data: [
            { status: 'PRESENT', approval_status: 'APPROVED' },
            { status: 'PRESENT', approval_status: 'SUBMITTED' },
          ],
        },
      };
    },
  });

  assert.match(calledUrl, /start_date=2026-12-21&end_date=2027-01-20/);
  assert.match(text, /Statistik Periode 4 \(21 Desember 2026 – 20 Januari 2027\):/);
  assert.match(text, /Hadir \(PRESENT\): <b>2 Hari<\/b>/);
  assert.match(text, /APPROVED: <b>1<\/b>/);
  assert.match(text, /SUBMITTED \(Pending\): <b>1<\/b>/);
});

test('getPeriodRekap supports previous period and explicit period number', async () => {
  const urls = [];
  const mockGet = async (url) => {
    urls.push(url);
    return { data: { data: [{ status: 'PRESENT', approval_status: 'APPROVED' }] } };
  };

  const prevText = await getPeriodRekap('jwt-token', '', {
    target: 'previous',
    now: new Date('2026-12-22T11:08:00+07:00'),
    httpGet: mockGet,
  });
  assert.match(urls[0], /start_date=2026-11-21&end_date=2026-12-20/);
  assert.match(prevText, /Statistik Periode 3 \(21 November – 20 Desember 2026\):/);

  const p1Text = await getPeriodRekap('jwt-token', '', {
    target: 1,
    now: new Date('2026-12-22T11:08:00+07:00'),
    httpGet: mockGet,
  });
  assert.match(urls[1], /start_date=2026-09-21&end_date=2026-10-20/);
  assert.match(p1Text, /Statistik Periode 1 \(21 September – 20 Oktober 2026\):/);
});
