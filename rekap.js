import axios from 'axios';

const PARTICIPANT_ID = process.env.PARTICIPANT_ID || '57aaeb80-9724-4ecd-a89e-e7ad2abbf8ca';
const PERIOD_START = process.env.PERIOD_START || '2026-09-21';
const TOTAL_MAGANG_DAYS = parseInt(process.env.MAGANG_TOTAL_DAYS || '181', 10);
const BATCH_NAME = process.env.MAGANG_BATCH || 'Batch 2 Tahun 2026';
const PARTICIPANT_NAME = process.env.PARTICIPANT_NAME || 'Ari Awaludin';
const PARTICIPANT_ROLE = process.env.PARTICIPANT_ROLE || 'Programmer';
const PARTICIPANT_AGENCY = process.env.PARTICIPANT_AGENCY || 'Pusat Pengembangan Sumber Daya Manusia Standardisasi dan Penilaian Kesesuaian';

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
 * Hitung periode magang aktif (mulai tiap tgl 21, berakhir tgl 20) beserta siklus sebelumnya.
 */
export function getInternshipCycleInfo(now = new Date()) {
  const wibStr = now.toLocaleString('en-US', { timeZone: 'Asia/Jakarta' });
  const wibDate = new Date(wibStr);
  const year = wibDate.getFullYear();
  const month = wibDate.getMonth();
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

function resolveTargetCycle(cycleInfo, target = 'current') {
  if (target === 'previous') {
    return cycleInfo.previousCycle || cycleInfo;
  }
  if (typeof target === 'number' && Number.isInteger(target) && target >= 1) {
    const [baseY, baseM] = PERIOD_START.split('-').map(Number);
    const totalMonths = (baseY * 12) + baseM + (target - 1);
    const endYear = Math.floor(totalMonths / 12);
    const endMonth = totalMonths % 12;
    return buildCycle(endYear, endMonth);
  }
  return cycleInfo;
}

export function getTodayWIB() {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date());
}

function getMonthNameID(monthIndex) {
  const months = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
  ];
  return months[monthIndex];
}

export function makeProgressBar(current, total, length = 10) {
  const percent = Math.min(100, Math.max(0, Math.round((current / total) * 100)));
  const filledLength = Math.max(percent > 0 ? 1 : 0, Math.round((length * percent) / 100));
  const bar = '█'.repeat(filledLength) + '░'.repeat(length - filledLength);
  return `<code>[${bar}]</code> <b>${percent}%</b>`;
}

/**
 * Hitung kalkulasi hari & progress magang sesuai portal MagangHub
 */
export function calculateInternshipProgress(dateStr) {
  const today = dateStr || getTodayWIB();
  const start = new Date(PERIOD_START + 'T00:00:00+07:00');
  const now = new Date(today + 'T00:00:00+07:00');
  const diffDays = Math.floor((now - start) / (1000 * 60 * 60 * 24));
  const currentDay = Math.max(1, diffDays + 1);
  const remainingDays = Math.max(0, TOTAL_MAGANG_DAYS - currentDay);
  const percent = Math.min(100, Math.max(0, Math.round((currentDay / TOTAL_MAGANG_DAYS) * 100)));
  const progressBar = makeProgressBar(currentDay, TOTAL_MAGANG_DAYS);

  return {
    today,
    currentDay,
    totalDays: TOTAL_MAGANG_DAYS,
    remainingDays,
    percent,
    progressBar,
    batch: BATCH_NAME,
    name: PARTICIPANT_NAME,
    role: PARTICIPANT_ROLE,
    agency: PARTICIPANT_AGENCY,
  };
}

/**
 * Generate rekapitulasi kehadiran dan status approval per periode magang (tgl 21 - 20).
 */
export async function getPeriodRekap(token, cookie, { target = 'current', now = new Date(), httpGet = axios.get } = {}) {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const cycleInfo = getInternshipCycleInfo(now);
  const cycle = resolveTargetCycle(cycleInfo, target);
  const startDate = cycle.periodStart;
  const endDate = cycle.periodEnd;

  const bearerHeader = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
  const url = `https://monev-api.maganghub.kemnaker.go.id/api/v1/attendances?participant_id=${PARTICIPANT_ID}&start_date=${startDate}&end_date=${endDate}`;

  const res = await httpGet(url, {
    headers: {
      Authorization: bearerHeader,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(process.env.FRONTEND_BUILD_ID ? { 'x-frontend-build-id': process.env.FRONTEND_BUILD_ID } : {}),
      Origin: 'https://monev.maganghub.kemnaker.go.id',
      Referer: 'https://monev.maganghub.kemnaker.go.id/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    },
    timeout: 15000,
  });

  const items = res.data?.data || [];

  let presentCount = 0;
  let otherCount = 0;
  let approvedCount = 0;
  let submittedCount = 0;
  let rejectedCount = 0;

  for (const item of items) {
    if (item.status === 'PRESENT') presentCount++;
    else otherCount++;

    if (item.approval_status === 'APPROVED') approvedCount++;
    else if (item.approval_status === 'SUBMITTED') submittedCount++;
    else if (item.approval_status === 'REJECTED') rejectedCount++;
  }

  const progress = calculateInternshipProgress(today);
  const periodLabel = cycle.periodNumber ? `Periode ${cycle.periodNumber}` : 'Periode';
  const periodHeading = `${periodLabel} (${cycle.periodStr})`;
  const emptyHint = items.length === 0 && cycle.periodStart === cycleInfo.periodStart && cycleInfo.previousCycle
    ? `\n<i>ℹ️ Periode baru berjalan — ketik <code>/rekap lalu</code> untuk lihat Periode ${cycleInfo.previousCycle.periodNumber}.</i>`
    : '';

  return (
    `📊 <b>REKAP MAGANG & KEHADIRAN</b>\n` +
    `👤 <b>${progress.name}</b> — <code>${progress.role}</code>\n` +
    `🏢 <i>${progress.agency}</i>\n\n` +
    `🎯 <b>HARI KE-${progress.currentDay} DARI ${progress.totalDays}</b>\n` +
    `⏳ <b>Sisa ${progress.remainingDays} hari · ${progress.batch}</b>\n` +
    `📈 Progress: ${progress.progressBar}\n\n` +
    `🗓️ <b>Statistik ${periodHeading}:</b>\n` +
    `  ✅ Hadir (PRESENT): <b>${presentCount} Hari</b>\n` +
    (otherCount > 0 ? `  ℹ️ Izin / Sakit: <b>${otherCount} Hari</b>\n` : '') +
    `  📋 Total Hari Kerja Tercatat: <b>${items.length} Hari</b>\n\n` +
    `📝 <b>Status Approval Mentor:</b>\n` +
    `  ✅ APPROVED: <b>${approvedCount}</b>\n` +
    `  ⏳ SUBMITTED (Pending): <b>${submittedCount}</b>\n` +
    (rejectedCount > 0 ? `  ❌ REJECTED: <b>${rejectedCount}</b>\n` : '') +
    emptyHint
  );
}

/**
 * Alias kompatibilitas untuk pemanggil lama; menghitung rekap berdasarkan periode aktif (tgl 21 - 20).
 */
export async function getMonthlyRekap(token, cookie, options = {}) {
  return getPeriodRekap(token, cookie, options);
}

