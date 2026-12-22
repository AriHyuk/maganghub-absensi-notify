import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { generateMorningMotivation } from './ai.js';
import { buildMorningDigestPayload } from './morningDigest.js';
import { calculateDaysRemaining, getGajianCycleInfo, getActivePaymentClaim } from './gajian.js';
import { readAttendance, todayWIB } from './attendance.js';
import { processReminder } from './reminders.js';
import { isAuthorizedTelegramMessage } from './telegramAuth.js';
import { handleTelegramUpdate } from './api/webhook.js';
import { getSession, refreshAccessToken, getRefreshStatus } from './sessionStore.js';

const PARTICIPANT_ID = process.env.PARTICIPANT_ID;
const TELEGRAM_TOKEN = process.env.TG_TOKEN;
const CHAT_ID = process.env.TG_CHAT_ID;
const CHECK_INTERVAL = parseInt(process.env.CHECK_INTERVAL_SECONDS || '60', 10) * 1000;
const PROACTIVE_REFRESH_INTERVAL_MS = 6 * 60 * 60_000;

const STATE_FILE = path.resolve('.state.json');

function getCurrentHourWIB() {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jakarta',
    hour: 'numeric',
    hour12: false,
  });
  return parseInt(formatter.format(new Date()), 10);
}

function getCurrentMinuteWIB() {
  return Number(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jakarta',
    minute: 'numeric',
  }).format(new Date()));
}

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
    }
  } catch (err) {
    console.warn('⚠️ Gagal membaca state file, inisialisasi state baru.');
  }
  return {};
}

function saveState(state) {
  try {
    const current = loadState();
    for (const field of ['approvalDate', 'submissionAlertDate', 'lastMorningAlarmDate', 'tokenExpiredWarnedDate', 'lastProactiveRefreshAt']) {
      if (state[field] !== undefined) current[field] = state[field];
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify(current, null, 2), 'utf-8');
  } catch (err) {
    console.error('❌ Gagal menyimpan state ke file:', err.message);
  }
}

async function sendTelegramNotification(text, targetChatId = CHAT_ID, replyMarkup = null, { disableWebPagePreview = false } = {}) {
  const tgUrl = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;
  await axios.post(tgUrl, {
    chat_id: targetChatId,
    text,
    parse_mode: 'HTML',
    ...(disableWebPagePreview ? { disable_web_page_preview: true } : {}),
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

async function maybeProactiveRefresh(state) {
  const session = await getSession();
  if (!session.cookie) return;
  const lastUpdated = Math.max(
    Number(state.lastProactiveRefreshAt || 0),
    session.updatedAt ? Date.parse(session.updatedAt) || 0 : 0
  );
  if (session.token && lastUpdated && Date.now() - lastUpdated < PROACTIVE_REFRESH_INTERVAL_MS) {
    return;
  }
  const refreshed = await refreshAccessToken(session.cookie);
  if (refreshed?.token) {
    state.lastProactiveRefreshAt = Date.now();
    state.tokenExpiredWarnedDate = '';
    saveState(state);
    console.log('✅ Proactive keep-alive refresh berhasil!');
  }
}

// Cek status ke API MagangHub
async function checkStatus(date) {
  const targetDate = date || todayWIB();
  const currentHour = getCurrentHourWIB();
  const currentMinute = getCurrentMinuteWIB();
  const timeStr = new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' });
  console.log(`[${timeStr} WIB] 🔍 Mengecek status absensi untuk tanggal: ${targetDate}...`);

  const state = loadState();
  await maybeProactiveRefresh(state);
  const gajianInfo = getGajianCycleInfo();

  let cachedClaimResult = null;
  const loadActiveClaim = async () => {
    if (!cachedClaimResult) {
      cachedClaimResult = await getActivePaymentClaim(gajianInfo.checkClaimPeriodStart);
    }
    return cachedClaimResult;
  };

  // Kirim satu kali mulai 07.30 sampai 08.59 WIB.
  if ((currentHour === 8 || (currentHour === 7 && currentMinute >= 30)) && state.lastMorningAlarmDate !== targetDate) {
    console.log('🌅 Waktu salam pagi 07.30 WIB tiba!');
    const daysUntilGajian = calculateDaysRemaining(gajianInfo.targetOpensAt);
    const { claim, status: claimStatus } = await loadActiveClaim();
    const motivationMessage = await generateMorningMotivation(daysUntilGajian, gajianInfo.targetDateFormatted, {
      gajianInfo,
      claim,
      claimStatus,
    });
    let digestPayload = { text: '', replyMarkup: null };
    try {
      digestPayload = await buildMorningDigestPayload({ trackState: true });
    } catch (err) {
      console.warn('⚠️ Gagal menyusun digest pagi:', err.message);
    }
    const fullMorning = digestPayload.text ? `${motivationMessage}\n\n${digestPayload.text}` : motivationMessage;
    await sendTelegramNotification(fullMorning, CHAT_ID, digestPayload.replyMarkup, { disableWebPagePreview: true });
    state.lastMorningAlarmDate = targetDate;
    saveState(state);
  }

  // FITUR: ALERT PEMBUKAAN JENDELA PENGAJUAN (Setiap Tanggal 20 Jam 16:00 WIB)
  if (targetDate === gajianInfo.targetDateOnly && currentHour >= 16 && state.submissionAlertDate !== gajianInfo.targetDateOnly) {
    const { claim } = await loadActiveClaim();
    if (claim?.submitted_at) {
      console.log('✅ Pengajuan uang saku sudah disubmit mentor, skip alert pembukaan.');
      state.submissionAlertDate = gajianInfo.targetDateOnly;
      saveState(state);
    } else {
      console.log('🚨 Jendela pengajuan uang saku resmi dibuka! Mengirim notifikasi darurat...');
      await sendTelegramNotification(
        `🚨 <b>PERHATIAN: JENDELA PENGAJUAN UANG SAKU RESMI DIBUKA!</b> 🚨\n\n` +
        `Periode pengajuan uang saku bulan ini telah dibuka mulai <b>pukul 16:00 WIB hari ini</b> (${gajianInfo.periodStr}).\n` +
        `⏰ <b>Batas Akhir:</b> 22 ${gajianInfo.targetMonthName} pukul 23:59 WIB (HANYA 2 HARI!).\n\n` +
        `Segera hubungi dan ingatkan <b>Mentor</b> kamu untuk mengklik tombol <b>Ajukan Pembayaran</b> di portal MagangHub sekarang juga!`,
        CHAT_ID,
        {
          inline_keyboard: [
            [{ text: '🌐 Buka Portal Uang Saku', url: 'https://monev.maganghub.kemnaker.go.id/dashboard/stipend' }],
          ],
        }
      );
      state.submissionAlertDate = gajianInfo.targetDateOnly;
      saveState(state);
    }
  }

  const result = await readAttendance(targetDate);
  if (result.kind === 'unknown' && result.auth) {
    const session = await getSession();
    const { lastError } = getRefreshStatus();
    const needsManualLogin = !session.cookie || [401, 403].includes(lastError?.status);
    if (needsManualLogin && state.tokenExpiredWarnedDate !== targetDate) {
      await sendTelegramNotification(
        '⚠️ <b>Sesi MagangHub butuh pembaruan.</b>\n\n' +
        'Auto-refresh belum bisa memperpanjang token karena sesi/cookie sudah expired.\n' +
        'Kirim <code>/cookie [cookie_browser]</code> (atau <code>/token [jwt]</code>) di chat ini agar auto-refresh aktif lagi.'
      );
      state.tokenExpiredWarnedDate = targetDate;
      saveState(state);
    }
  }
  if (result.kind === 'record' && result.approval === 'APPROVED' && state.approvalDate !== targetDate && !(state.date === targetDate && state.notified)) {
    const review = result.reviewedAt ? new Date(result.reviewedAt).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB' : '-';
    await sendTelegramNotification('✅ <b>Absensi disetujui mentor!</b>\nTanggal: ' + targetDate + '\nWaktu review: ' + review);
    state.approvalDate = targetDate;
    saveState(state);
  }
  await processReminder(targetDate, result, (message, buttons) => sendTelegramNotification(message, CHAT_ID, buttons));
}

// TELEGRAM INTERACTIVE LISTENER
let lastUpdateId = 0;
async function pollTelegramCommands() {
  const tgUrl = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/getUpdates?offset=${lastUpdateId + 1}&timeout=10`;
  try {
    const res = await axios.get(tgUrl, { timeout: 15000 });
    for (const update of res.data?.result || []) {
      lastUpdateId = update.update_id;
      const message = update.callback_query
        ? { chat: update.callback_query.message?.chat, from: update.callback_query.from }
        : update.message;
      if (!isAuthorizedTelegramMessage(message, CHAT_ID)) continue;
      const response = { status() { return this; }, json() { return this; } };
      await handleTelegramUpdate({ method: 'POST', body: update }, response);
    }
  } catch (err) {
    if (err.response?.status === 409) console.error('❌ Polling Telegram ditolak: periksa webhook atau bot lain yang sedang berjalan.');
    else console.error('❌ Polling Telegram gagal:', err.message);
  }
}

async function main() {

  const isRunOnce = process.argv.includes('--once') || process.env.GITHUB_ACTIONS === 'true';

  // Validasi env — tapi jangan exit diam-diam tanpa notif kalau TG sudah tersedia
  if (!TELEGRAM_TOKEN || !CHAT_ID) {
    console.error('❌ TG_TOKEN dan TG_CHAT_ID wajib diset!');
    process.exit(1);
  }

  if (!PARTICIPANT_ID) {
    console.error('❌ PARTICIPANT_ID belum diset!');
    process.exit(1);
  }

  if (isRunOnce) {
    const timeStr = new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' });
    console.log(`🚀 Menjalankan mode: Single Run (${timeStr} WIB)...`);

    await checkStatus();
    console.log('✅ Selesai.');
    process.exit(0);
  } else {
    console.log(`🤖 Menjalankan mode: Polling Daemon + Interactive Telegram Bot...`);
    await checkStatus();

    const runChecks = async () => {
      try { await checkStatus(); } catch (err) { console.error('❌ Pengecekan gagal:', err.message); }
      setTimeout(runChecks, CHECK_INTERVAL);
    };
    const runPolling = async () => {
      await pollTelegramCommands();
      setTimeout(runPolling, 3000);
    };
    setTimeout(runChecks, CHECK_INTERVAL);
    void runPolling();
  }
}

main();
