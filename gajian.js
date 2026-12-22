import axios from 'axios';
import { calculateInternshipProgress } from './rekap.js';
import { getSession, refreshAccessToken } from './sessionStore.js';

const PARTICIPANT_ID = process.env.PARTICIPANT_ID || '57aaeb80-9724-4ecd-a89e-e7ad2abbf8ca';
const SCHEDULE_ID = process.env.SCHEDULE_ID || '19273eb6-983a-4b47-bb6e-6ff4c183c8b1';
const PERIOD_START = process.env.PERIOD_START || '2026-09-21';

/**
 * Hitung siklus pengajuan uang saku bulanan MagangHub (buka tiap tgl 20 jam 16:00 WIB)
 */
export function getGajianCycleInfo(now = new Date()) {
  const wibStr = now.toLocaleString('en-US', { timeZone: 'Asia/Jakarta' });
  const wibDate = new Date(wibStr);
  const year = wibDate.getFullYear();
  const month = wibDate.getMonth(); // 0-indexed
  const day = wibDate.getDate();

  let targetYear = year;
  let targetMonth = month;

  // Jika sudah lewat tanggal 22, target pengajuan berikutnya adalah tanggal 20 bulan depan
  if (day > 22) {
    targetMonth += 1;
    if (targetMonth > 11) {
      targetMonth = 0;
      targetYear += 1;
    }
  }

  const pad = (n) => String(n).padStart(2, '0');
  const targetDateOnly = `${targetYear}-${pad(targetMonth + 1)}-20`;
  const targetOpensAt = `${targetDateOnly}T16:00:00+07:00`;
  const targetClosesAt = `${targetYear}-${pad(targetMonth + 1)}-22T23:59:59+07:00`;

  let prevMonth = targetMonth - 1;
  let prevYear = targetYear;
  if (prevMonth < 0) {
    prevMonth = 11;
    prevYear -= 1;
  }
  const periodStart = `${prevYear}-${pad(prevMonth + 1)}-21`;
  const periodEnd = targetDateOnly;
  const months = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
  ];

  const targetMonthName = `${months[targetMonth]} ${targetYear}`;
  const periodStr = `21 ${months[prevMonth]} – 20 ${months[targetMonth]} ${targetYear}`;
  const targetDateFormatted = `20 ${targetMonthName}`;

  return {
    targetOpensAt,
    targetDateOnly,
    targetClosesAt,
    periodStart,
    periodEnd,
    periodStr,
    targetMonthName,
    targetDateFormatted,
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

/**
 * Susun teks countdown uang saku untuk sapaan pagi berdasarkan klaim API & fase jendela.
 */
export function formatGajianCountdown(
  gajianInfo,
  now = new Date(),
  { claim = null, claimStatus = 'verified_none' } = {}
) {
  const opensAt = new Date(gajianInfo.targetOpensAt);
  const closesAt = new Date(gajianInfo.targetClosesAt);
  const todayWib = formatDateOnlyWIB(now);

  if (claim?.submitted_at) {
    const nextCycle = getGajianCycleInfo(new Date(closesAt.getTime() + 60_000));
    const nextDays = calculateDaysRemaining(nextCycle.targetOpensAt, now);
    const submittedDate = formatDateIDShortWIB(claim.submitted_at);
    const daysPart = claim.payable_days !== null && claim.total_working_days !== null
      ? ` · ${claim.payable_days}/${claim.total_working_days} hari kerja`
      : '';
    return `✅ Periode ${gajianInfo.periodStr} sudah diajukan (${submittedDate}${daysPart}). Berikutnya: ${nextCycle.targetDateFormatted} (H-${nextDays}).`;
  }

  if (now >= opensAt && now <= closesAt) {
    const hoursLeft = Math.max(0, Math.ceil((closesAt - now) / (1000 * 60 * 60)));
    const closesDateOnly = gajianInfo.targetClosesAt.slice(0, 10);
    const deadlineText = todayWib === closesDateOnly
      ? 'hari ini pukul 23.59 WIB'
      : `22 ${gajianInfo.targetMonthName} pukul 23.59 WIB`;
    const suffix = claimStatus === 'unavailable' ? ' (status portal belum tercek)' : '';
    return `🚨 Jendela pengajuan sedang dibuka! Batas akhir ${deadlineText} (sisa ${hoursLeft} jam).${suffix}`;
  }

  if (now < opensAt) {
    if (todayWib === gajianInfo.targetDateOnly) {
      return `Hari ini pukul 16.00 WIB (${gajianInfo.targetDateFormatted}).`;
    }
    const days = calculateDaysRemaining(gajianInfo.targetOpensAt, now);
    return `H-${days} menuju pembukaan pengajuan (${gajianInfo.targetDateFormatted}).`;
  }

  const nextCycle = getGajianCycleInfo(new Date(closesAt.getTime() + 60_000));
  return `Periode pengajuan telah ditutup. Berikutnya: ${nextCycle.targetDateFormatted} pukul 16.00 WIB.`;
}

/**
 * Fetch kesiapan pengajuan uang saku dari API Kemnaker
 */
export async function getGajianReadiness(token, cookie) {
  const url = `https://monev-api.maganghub.kemnaker.go.id/api/v1/payment/claims/readiness?participant_id=${PARTICIPANT_ID}&schedule_id=${SCHEDULE_ID}&period_start=${PERIOD_START}`;

  const res = await axios.get(url, {
    headers: buildApiHeaders(token, cookie),
    timeout: 15000,
  });

  const data = res.data?.data;
  if (!data) throw new Error('Data klaim tidak ditemukan dari server.');

  const submission_window = data.submission_window || {};
  const opensAt = new Date(submission_window.opens_at);
  const closesAt = new Date(submission_window.closes_at);
  const isOpen = submission_window.is_open;

  // Hitung countdown ringkas
  const now = new Date();
  const progress = calculateInternshipProgress();
  const gajianInfo = getGajianCycleInfo(now);
  const claim = await fetchPaymentClaim(token, cookie, gajianInfo.periodStart).catch(() => null);

  let countdownText = '';
  let mentorNote = '<i>💡 Catatan: Yang berhak mengklik tombol "Ajukan Pembayaran" adalah <b>Mentor</b> kamu. Pastikan ingatkan mentor saat jendela dibuka ya!</i>';
  if (claim?.submitted_at) {
    const submittedDate = formatDateIDShortWIB(claim.submitted_at);
    const daysPart = claim.payable_days !== null && claim.total_working_days !== null
      ? ` · ${claim.payable_days}/${claim.total_working_days} hari kerja`
      : '';
    countdownText = `✅ <b>Sudah diajukan</b> (${submittedDate}${daysPart})`;
    mentorNote = '<i>💡 Klaim periode ini sudah masuk dari mentor.</i>';
  } else if (isOpen) {
    const diffHours = Math.max(0, Math.ceil((closesAt - now) / (1000 * 60 * 60)));
    countdownText = `🚨 <b>JENDELA SEDANG DIBUKA!</b> Sisa <b>${diffHours} jam lagi</b> sebelum ditutup!`;
  } else if (now < opensAt) {
    const diffDays = Math.ceil((opensAt - now) / (1000 * 60 * 60 * 24));
    countdownText = `⏳ <b>H-${diffDays}</b> menuju pembukaan pengajuan uang saku!`;
  } else {
    countdownText = `🔒 Periode pengajuan telah ditutup.`;
  }

  return (
    `👤 <b>${progress.name}</b> — <code>${progress.role}</code>\n` +
    `🏢 <i>${progress.agency}</i>\n` +
    `🎯 <b>HARI KE-${progress.currentDay} DARI ${progress.totalDays}</b> (Sisa ${progress.remainingDays} hari · ${progress.batch})\n` +
    `📈 Progress: ${progress.progressBar}\n\n` +
    `💸 <b>STATUS PENGAJUAN UANG SAKU MAGANG</b>\n` +
    `📅 Periode: ${gajianInfo.periodStr}\n` +
    `📊 Status Klaim: ${countdownText}\n\n` +
    mentorNote
  );
}
