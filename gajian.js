import axios from 'axios';
import { calculateInternshipProgress } from './rekap.js';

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

/**
 * Susun teks countdown uang saku untuk sapaan pagi berdasarkan fase jendela pengajuan.
 */
export function formatGajianCountdown(gajianInfo, now = new Date()) {
  const opensAt = new Date(gajianInfo.targetOpensAt);
  const closesAt = new Date(gajianInfo.targetClosesAt);
  const todayWib = formatDateOnlyWIB(now);

  if (now >= opensAt && now <= closesAt) {
    const hoursLeft = Math.max(0, Math.ceil((closesAt - now) / (1000 * 60 * 60)));
    const closesDateOnly = gajianInfo.targetClosesAt.slice(0, 10);
    const deadlineText = todayWib === closesDateOnly
      ? 'hari ini pukul 23.59 WIB'
      : `22 ${gajianInfo.targetMonthName} pukul 23.59 WIB`;
    return `🚨 Jendela pengajuan sedang dibuka! Batas akhir ${deadlineText} (sisa ${hoursLeft} jam).`;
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
  const bearerHeader = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
  const url = `https://monev-api.maganghub.kemnaker.go.id/api/v1/payment/claims/readiness?participant_id=${PARTICIPANT_ID}&schedule_id=${SCHEDULE_ID}&period_start=${PERIOD_START}`;

  const res = await axios.get(url, {
    headers: {
      Authorization: bearerHeader,
      ...(cookie ? { Cookie: cookie } : {}),
      Origin: 'https://monev.maganghub.kemnaker.go.id',
      Referer: 'https://monev.maganghub.kemnaker.go.id/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    },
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
  let countdownText = '';
  if (isOpen) {
    const diffHours = Math.max(0, Math.ceil((closesAt - now) / (1000 * 60 * 60)));
    countdownText = `🚨 <b>JENDELA SEDANG DIBUKA!</b> Sisa <b>${diffHours} jam lagi</b> sebelum ditutup!`;
  } else if (now < opensAt) {
    const diffDays = Math.ceil((opensAt - now) / (1000 * 60 * 60 * 24));
    countdownText = `⏳ <b>H-${diffDays}</b> menuju pembukaan pengajuan uang saku!`;
  } else {
    countdownText = `🔒 Periode pengajuan telah ditutup.`;
  }

  const progress = calculateInternshipProgress();
  const gajianInfo = getGajianCycleInfo(now);

  return (
    `👤 <b>${progress.name}</b> — <code>${progress.role}</code>\n` +
    `🏢 <i>${progress.agency}</i>\n` +
    `🎯 <b>HARI KE-${progress.currentDay} DARI ${progress.totalDays}</b> (Sisa ${progress.remainingDays} hari · ${progress.batch})\n` +
    `📈 Progress: ${progress.progressBar}\n\n` +
    `💸 <b>STATUS PENGAJUAN UANG SAKU MAGANG</b>\n` +
    `📅 Periode: ${gajianInfo.periodStr}\n` +
    `📊 Status Klaim: ${countdownText}\n\n` +
    `<i>💡 Catatan: Yang berhak mengklik tombol "Ajukan Pembayaran" adalah <b>Mentor</b> kamu. Pastikan ingatkan mentor saat jendela dibuka ya!</i>`
  );
}
