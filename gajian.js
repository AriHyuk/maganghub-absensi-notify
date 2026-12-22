import axios from 'axios';
import { calculateInternshipProgress } from './rekap.js';
import { getSession, refreshAccessToken } from './sessionStore.js';

const PARTICIPANT_ID = process.env.PARTICIPANT_ID || '57aaeb80-9724-4ecd-a89e-e7ad2abbf8ca';
const SCHEDULE_ID = process.env.SCHEDULE_ID || '19273eb6-983a-4b47-bb6e-6ff4c183c8b1';
const PERIOD_START = process.env.PERIOD_START || '2026-09-21';

const months = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];
const shortMonths = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des',
];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildCycle(endYear, endMonth) {
  let startYear = endYear;
  let startMonth = endMonth - 1;
  if (startMonth < 0) {
    startMonth = 11;
    startYear -= 1;
  }

  const periodStart = `${startYear}-${pad2(startMonth + 1)}-21`;
  const targetDateOnly = `${endYear}-${pad2(endMonth + 1)}-20`;
  const targetOpensAt = `${targetDateOnly}T16:00:00+07:00`;
  const targetClosesAt = `${endYear}-${pad2(endMonth + 1)}-22T23:59:59+07:00`;
  const targetMonthName = `${months[endMonth]} ${endYear}`;
  const startYearLabel = startYear !== endYear ? ` ${startYear}` : '';
  const periodStr = `21 ${months[startMonth]}${startYearLabel} – 20 ${months[endMonth]} ${endYear}`;
  const periodShortStr = `21 ${shortMonths[startMonth]}${startYearLabel} – 20 ${shortMonths[endMonth]} ${endYear}`;
  const targetDateFormatted = `20 ${targetMonthName}`;

  const [baseY, baseM] = PERIOD_START.split('-').map(Number);
  const rawNum = (startYear - baseY) * 12 + ((startMonth + 1) - baseM) + 1;
  const periodNumber = Number.isFinite(rawNum) && rawNum >= 1 ? rawNum : null;

  return {
    periodNumber,
    targetOpensAt,
    targetDateOnly,
    targetClosesAt,
    periodStart,
    periodEnd: targetDateOnly,
    periodStr,
    periodShortStr,
    targetMonthName,
    targetDateFormatted,
  };
}

/**
 * Hitung periode magang aktif (mulai tiap tgl 21) beserta siklus sebelumnya.
 */
export function getGajianCycleInfo(now = new Date()) {
  const wibStr = now.toLocaleString('en-US', { timeZone: 'Asia/Jakarta' });
  const wibDate = new Date(wibStr);
  const year = wibDate.getFullYear();
  const month = wibDate.getMonth(); // 0-indexed
  const day = wibDate.getDate();

  let activeEndYear = year;
  let activeEndMonth = month;
  if (day >= 21) {
    activeEndMonth += 1;
    if (activeEndMonth > 11) {
      activeEndMonth = 0;
      activeEndYear += 1;
    }
  }

  let prevEndYear = activeEndYear;
  let prevEndMonth = activeEndMonth - 1;
  if (prevEndMonth < 0) {
    prevEndMonth = 11;
    prevEndYear -= 1;
  }

  const active = buildCycle(activeEndYear, activeEndMonth);
  const rawPrevious = buildCycle(prevEndYear, prevEndMonth);
  const previousCycle = rawPrevious.periodNumber ? rawPrevious : null;
  const checkClaimCycle = day >= 21 && day <= 25 && previousCycle ? previousCycle : active;

  return {
    ...active,
    dayOfMonthWib: day,
    previousCycle,
    checkClaimCycle,
    checkClaimPeriodStart: checkClaimCycle.periodStart,
  };
}

/**
 * Hitung selisih hari menuju tanggal pembukaan
 */
export function calculateDaysRemaining(targetDateStr, now = new Date()) {
  const target = new Date(targetDateStr);
  const diffMs = target - now;
  return Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
}

function formatDateOnlyWIB(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function formatDateIDShortWIB(dateInput) {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(dateInput));
}

function sanitizeClaim(data, expectedPeriodStart = null) {
  const item = Array.isArray(data)
    ? (expectedPeriodStart
        ? data.find((row) => row?.period_start === expectedPeriodStart) || null
        : data[0] || null)
    : data;
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  if (expectedPeriodStart && item.period_start && item.period_start !== expectedPeriodStart) {
    return null;
  }
  if (!item.period_start && !item.submitted_at && !item.result) {
    return null;
  }
  return {
    period_start: item.period_start || null,
    period_end: item.period_end || null,
    result: item.result || null,
    submitted_at: item.submitted_at || null,
    payable_days: typeof item.payable_days === 'number' ? item.payable_days : null,
    total_working_days: typeof item.total_working_days === 'number' ? item.total_working_days : null,
  };
}

function buildApiHeaders(token, cookie) {
  const bearerHeader = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
  return {
    Authorization: bearerHeader,
    ...(cookie ? { Cookie: cookie } : {}),
    ...(process.env.FRONTEND_BUILD_ID ? { 'x-frontend-build-id': process.env.FRONTEND_BUILD_ID } : {}),
    Origin: 'https://monev.maganghub.kemnaker.go.id',
    Referer: 'https://monev.maganghub.kemnaker.go.id/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  };
}

/**
 * Ambil ringkasan klaim uang saku tanpa field PII (NIK, email, rekening).
 */
export async function fetchPaymentClaim(token, cookie, periodStart, { httpGet = axios.get } = {}) {
  if (!token || !periodStart) return null;
  const url = `https://monev-api.maganghub.kemnaker.go.id/api/v1/payment/claims?period_start=${encodeURIComponent(periodStart)}`;
  try {
    const res = await httpGet(url, {
      headers: buildApiHeaders(token, cookie),
      timeout: 15000,
    });
    return sanitizeClaim(res.data?.data, periodStart);
  } catch (err) {
    if (err.response?.status === 404) return null;
    throw err;
  }
}

/**
 * Cek klaim aktif dengan auto-refresh sekali jika 401/403; aman dipanggil dari cron/sapaan.
 */
export async function getActivePaymentClaim(
  periodStart,
  { getSessionFn = getSession, refreshFn = refreshAccessToken, fetchFn = fetchPaymentClaim } = {}
) {
  const session = await getSessionFn();
  if (!session?.token && !session?.cookie) {
    return { claim: null, status: 'unavailable' };
  }
  try {
    const claim = session.token ? await fetchFn(session.token, session.cookie, periodStart) : null;
    if (claim?.submitted_at) return { claim, status: 'submitted' };
    if (session.token) return { claim: null, status: 'verified_none' };
  } catch (err) {
    if ((err.response?.status === 401 || err.response?.status === 403) && session.cookie) {
      try {
        const refreshed = await refreshFn(session.cookie);
        if (refreshed?.token) {
          const claim = await fetchFn(refreshed.token, refreshed.cookie, periodStart);
          return { claim: claim?.submitted_at ? claim : null, status: claim?.submitted_at ? 'submitted' : 'verified_none' };
        }
      } catch (refreshErr) {
        console.warn('⚠️ Gagal refresh saat cek klaim uang saku:', refreshErr.message);
      }
    } else {
      console.warn('⚠️ Gagal cek klaim uang saku:', err.response?.data?.message || err.message);
    }
  }
  return { claim: null, status: 'unavailable' };
}

function formatClaimBadge(claim) {
  const submittedDate = formatDateIDShortWIB(claim.submitted_at);
  const daysPart = claim.payable_days !== null && claim.total_working_days !== null
    ? ` · ${claim.payable_days}/${claim.total_working_days} hari kerja`
    : '';
  return `${submittedDate}${daysPart}`;
}

function formatPeriodLabel(cycle, fallback = '') {
  return cycle?.periodNumber ? `Periode ${cycle.periodNumber}` : fallback;
}

/**
 * Susun teks countdown uang saku untuk sapaan pagi berdasarkan periode aktif & klaim API.
 */
export function formatGajianCountdown(
  gajianInfo,
  now = new Date(),
  { claim = null, claimStatus = 'verified_none' } = {}
) {
  const todayWib = formatDateOnlyWIB(now);
  const activeOpensAt = new Date(gajianInfo.targetOpensAt);
  const activeClosesAt = new Date(gajianInfo.targetClosesAt);
  const activeLabel = formatPeriodLabel(gajianInfo, 'Periode aktif');
  const activeDays = calculateDaysRemaining(gajianInfo.targetOpensAt, now);

  const checkingPrev = gajianInfo.checkClaimCycle?.periodStart
    && gajianInfo.checkClaimCycle.periodStart !== gajianInfo.periodStart;

  if (checkingPrev) {
    const prev = gajianInfo.checkClaimCycle;
    const prevLabel = formatPeriodLabel(prev, 'Periode sebelumnya');
    if (claim?.submitted_at) {
      return `${activeLabel} (${gajianInfo.periodShortStr}): H-${activeDays} menuju pengajuan ${gajianInfo.targetDateFormatted}. ${prevLabel} sebelumnya sudah diajukan (${formatClaimBadge(claim)}).`;
    }
    const prevOpensAt = new Date(prev.targetOpensAt);
    const prevClosesAt = new Date(prev.targetClosesAt);
    if (now >= prevOpensAt && now <= prevClosesAt) {
      const hoursLeft = Math.max(0, Math.ceil((prevClosesAt - now) / (1000 * 60 * 60)));
      const prevClosesDateOnly = prev.targetClosesAt.slice(0, 10);
      const deadlineText = todayWib === prevClosesDateOnly
        ? 'hari ini pukul 23.59 WIB'
        : `22 ${prev.targetMonthName} pukul 23.59 WIB`;
      const suffix = claimStatus === 'unavailable' ? ' (status portal belum tercek)' : '';
      return `🚨 Jendela pengajuan ${prevLabel} (${prev.periodShortStr}) sedang dibuka! Batas akhir ${deadlineText} (sisa ${hoursLeft} jam).${suffix}`;
    }
    const suffix = claimStatus === 'unavailable' ? ' (status klaim periode sebelumnya belum tercek)' : '';
    return `${activeLabel} (${gajianInfo.periodShortStr}): H-${activeDays} menuju pengajuan ${gajianInfo.targetDateFormatted}.${suffix}`;
  }

  if (claim?.submitted_at) {
    const nextCycle = getGajianCycleInfo(new Date(activeClosesAt.getTime() + 60_000));
    const nextDays = calculateDaysRemaining(nextCycle.targetOpensAt, now);
    return `✅ ${activeLabel} (${gajianInfo.periodStr}) sudah diajukan (${formatClaimBadge(claim)}). Berikutnya: ${nextCycle.targetDateFormatted} (H-${nextDays}).`;
  }

  if (now >= activeOpensAt && now <= activeClosesAt) {
    const hoursLeft = Math.max(0, Math.ceil((activeClosesAt - now) / (1000 * 60 * 60)));
    const closesDateOnly = gajianInfo.targetClosesAt.slice(0, 10);
    const deadlineText = todayWib === closesDateOnly
      ? 'hari ini pukul 23.59 WIB'
      : `22 ${gajianInfo.targetMonthName} pukul 23.59 WIB`;
    const suffix = claimStatus === 'unavailable' ? ' (status portal belum tercek)' : '';
    return `🚨 Jendela pengajuan ${activeLabel} sedang dibuka! Batas akhir ${deadlineText} (sisa ${hoursLeft} jam).${suffix}`;
  }

  if (now < activeOpensAt) {
    if (todayWib === gajianInfo.targetDateOnly) {
      return `${activeLabel}: Hari ini pukul 16.00 WIB (${gajianInfo.targetDateFormatted}).`;
    }
    return `${activeLabel} (${gajianInfo.periodShortStr}): H-${activeDays} menuju pembukaan pengajuan (${gajianInfo.targetDateFormatted}).`;
  }

  const nextCycle = getGajianCycleInfo(new Date(activeClosesAt.getTime() + 60_000));
  return `Periode pengajuan telah ditutup. Berikutnya: ${nextCycle.targetDateFormatted} pukul 16.00 WIB.`;
}

async function fetchReadinessData(token, cookie, periodStart, { httpGet = axios.get } = {}) {
  const url = `https://monev-api.maganghub.kemnaker.go.id/api/v1/payment/claims/readiness?participant_id=${PARTICIPANT_ID}&schedule_id=${SCHEDULE_ID}&period_start=${encodeURIComponent(periodStart)}`;
  const res = await httpGet(url, {
    headers: buildApiHeaders(token, cookie),
    timeout: 15000,
  });
  return res.data?.data || null;
}

/**
 * Fetch kesiapan pengajuan uang saku periode aktif dari API Kemnaker.
 */
export async function getGajianReadiness(token, cookie, { now = new Date(), httpGet = axios.get } = {}) {
  const gajianInfo = getGajianCycleInfo(now);
  const data = await fetchReadinessData(token, cookie, gajianInfo.periodStart, { httpGet });
  if (!data) throw new Error('Data klaim tidak ditemukan dari server.');

  const submission_window = data.submission_window || {};
  const opensAt = new Date(submission_window.opens_at || gajianInfo.targetOpensAt);
  const closesAt = new Date(submission_window.closes_at || gajianInfo.targetClosesAt);
  const isOpen = Boolean(submission_window.is_open);

  const inPrevGrace = gajianInfo.dayOfMonthWib >= 21 && gajianInfo.dayOfMonthWib <= 25 && Boolean(gajianInfo.previousCycle);
  let prevNote = '';
  let prevOpenAlert = '';
  if (inPrevGrace) {
    const prev = gajianInfo.previousCycle;
    const prevLabel = formatPeriodLabel(prev, 'Periode sebelumnya');
    const prevClaim = await fetchPaymentClaim(token, cookie, prev.periodStart, { httpGet }).catch(() => null);
    if (prevClaim?.submitted_at) {
      prevNote = `\n📎 ${prevLabel} sebelumnya: ✅ Sudah diajukan (${formatClaimBadge(prevClaim)})`;
    } else {
      const prevReadiness = await fetchReadinessData(token, cookie, prev.periodStart, { httpGet }).catch(() => null);
      const pw = prevReadiness?.submission_window;
      if (pw?.is_open) {
        const prevHours = Math.max(0, Math.ceil((new Date(pw.closes_at) - now) / (1000 * 60 * 60)));
        prevOpenAlert = `🚨 <b>${prevLabel} (${prev.periodShortStr}) BELUM DIAJUKAN!</b> Sisa <b>${prevHours} jam lagi</b> sebelum ditutup.\n\n`;
      } else {
        prevNote = `\n📎 ${prevLabel} sebelumnya: status klaim belum terkonfirmasi.`;
      }
    }
  }

  const activeClaim = !inPrevGrace
    ? await fetchPaymentClaim(token, cookie, gajianInfo.periodStart, { httpGet }).catch(() => null)
    : null;

  let countdownText = '';
  let mentorNote = '<i>💡 Catatan: Yang berhak mengklik tombol "Ajukan Pembayaran" adalah <b>Mentor</b> kamu. Pastikan ingatkan mentor saat jendela dibuka ya!</i>';
  if (activeClaim?.submitted_at) {
    countdownText = `✅ <b>Sudah diajukan</b> (${formatClaimBadge(activeClaim)})`;
    mentorNote = '<i>💡 Klaim periode ini sudah masuk dari mentor.</i>';
  } else if (isOpen) {
    const diffHours = Math.max(0, Math.ceil((closesAt - now) / (1000 * 60 * 60)));
    countdownText = `🚨 <b>JENDELA SEDANG DIBUKA!</b> Sisa <b>${diffHours} jam lagi</b> sebelum ditutup!`;
  } else if (now < opensAt) {
    const diffDays = Math.ceil((opensAt - now) / (1000 * 60 * 60 * 24));
    countdownText = `⏳ <b>H-${diffDays}</b> menuju pembukaan pengajuan (${formatDateIDShortWIB(opensAt)})`;
  } else {
    countdownText = `🔒 Periode pengajuan telah ditutup.`;
  }

  const extraBlockers = (Array.isArray(data.blockers) ? data.blockers : [])
    .filter((b) => b?.code && b.code !== 'SUBMISSION_WINDOW_CLOSED' && b.code !== 'CLAIM_ALREADY_EXISTS');
  const blockerSection = extraBlockers.length > 0 && !activeClaim?.submitted_at
    ? `\n\n🚧 <b>Yang perlu dipenuhi:</b>\n` +
      extraBlockers.map((b) => `  • ${escapeHtml(b.message || b.code)}`).join('\n')
    : '';

  const progress = calculateInternshipProgress(formatDateOnlyWIB(now));
  const activeLabel = formatPeriodLabel(gajianInfo, 'Periode Aktif');

  return (
    `👤 <b>${progress.name}</b> — <code>${progress.role}</code>\n` +
    `🏢 <i>${progress.agency}</i>\n` +
    `🎯 <b>HARI KE-${progress.currentDay} DARI ${progress.totalDays}</b> (Sisa ${progress.remainingDays} hari · ${progress.batch})\n` +
    `📈 Progress: ${progress.progressBar}\n\n` +
    prevOpenAlert +
    `💸 <b>STATUS PENGAJUAN UANG SAKU MAGANG</b>\n` +
    `📅 <b>${activeLabel}:</b> ${gajianInfo.periodStr}\n` +
    `📊 Status Klaim: ${countdownText}` +
    prevNote +
    blockerSection +
    `\n\n${mentorNote}`
  );
}
