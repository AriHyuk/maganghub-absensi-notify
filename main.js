import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { generateMorningMotivation } from './ai.js';
import { calculateDaysRemaining, getGajianCycleInfo } from './gajian.js';
import { getSession, saveSession } from './sessionStore.js';
import { isAuthorizedTelegramMessage } from './telegramAuth.js';
import handleTelegramUpdate from './api/webhook.js';

const AUTH_TOKEN = process.env.AUTH_TOKEN;
const PARTICIPANT_ID = process.env.PARTICIPANT_ID;
const COOKIE = process.env.COOKIE;
const TELEGRAM_TOKEN = process.env.TG_TOKEN;
const CHAT_ID = process.env.TG_CHAT_ID;
const CHECK_INTERVAL = parseInt(process.env.CHECK_INTERVAL_SECONDS || '60', 10) * 1000;

const STATE_FILE = path.resolve('.state.json');

// Helper: tanggal format YYYY-MM-DD zona waktu Asia/Jakarta (WIB)
function getTodayWIB() {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date());
}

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

function isWeekdayWIB() {
  const dateStr = new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' });
  const day = new Date(dateStr).getDay();
  return day >= 1 && day <= 5;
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
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
  } catch (err) {
    console.error('❌ Gagal menyimpan state ke file:', err.message);
  }
}

async function sendTelegramNotification(text, targetChatId = CHAT_ID, replyMarkup = null) {
  const tgUrl = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;
  await axios.post(tgUrl, {
    chat_id: targetChatId,
    text,
    parse_mode: 'HTML',
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

/**
 * Mencoba merefresh access token ke Kemnaker menggunakan session cookie aktif
 */
async function refreshAccessToken(currentCookie) {
  if (!currentCookie) return null;
  console.log('🔄 Mencoba auto-refresh access token ke MagangHub...');
  try {
    const res = await axios.post(
      'https://monev-api.maganghub.kemnaker.go.id/api/v1/auth/refresh',
      null,
      {
        headers: {
          Cookie: currentCookie,
          Origin: 'https://monev.maganghub.kemnaker.go.id',
          Referer: 'https://monev.maganghub.kemnaker.go.id/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
        timeout: 10000,
      }
    );

    const newToken = res.data?.access_token || res.data?.token || res.data?.data?.token;
    if (newToken) {
      console.log('✅ Auto-refresh token BERHASIL!');
      let newCookie = currentCookie;
      const setCookies = res.headers['set-cookie'];
      if (setCookies && setCookies.length > 0) {
        newCookie = setCookies.map((c) => c.split(';')[0]).join('; ');
      }

      await saveSession({ token: newToken, cookie: newCookie });
      return { token: newToken, cookie: newCookie };
    }
  } catch (err) {
    console.error('❌ Auto-refresh gagal:', err.response?.data?.message || err.message);
  }
  return null;
}

// Cek status ke API MagangHub
async function checkStatus(date) {
  const targetDate = date || getTodayWIB();
  const currentHour = getCurrentHourWIB();
  const currentMinute = getCurrentMinuteWIB();
  const timeStr = new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' });
  console.log(`[${timeStr} WIB] 🔍 Mengecek status absensi untuk tanggal: ${targetDate}...`);

  const state = loadState();
  const gajianInfo = getGajianCycleInfo();

  // Kirim satu kali mulai 07.30 sampai 08.59 WIB.
  if ((currentHour === 8 || (currentHour === 7 && currentMinute >= 30)) && state.lastMorningAlarmDate !== targetDate) {
    console.log('🌅 Waktu salam pagi 07.30 WIB tiba!');
    const daysUntilGajian = calculateDaysRemaining(gajianInfo.targetOpensAt);
    const motivationMessage = await generateMorningMotivation(daysUntilGajian, gajianInfo.targetDateFormatted);
    await sendTelegramNotification(motivationMessage, CHAT_ID);
    state.lastMorningAlarmDate = targetDate;
    saveState(state);
  }

  // FITUR: ALERT PEMBUKAAN JENDELA PENGAJUAN (Setiap Tanggal 20 Jam 16:00 WIB)
  if (targetDate === gajianInfo.targetDateOnly && currentHour >= 16 && state.submissionAlertDate !== gajianInfo.targetDateOnly) {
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

  let session = await getSession();
  let currentToken = session.token || AUTH_TOKEN;
  let currentCookie = session.cookie || COOKIE;

  if (!currentToken) {
    console.error('❌ Tidak ada token yang tersedia di Database maupun .env!');
    return;
  }

  // Rentang query: minta dari 7 hari lalu s.d hari ini
  const [year, month, day] = targetDate.split('-').map(Number);
  const startDateObj = new Date(Date.UTC(year, month - 1, day - 7));
  const startDate = startDateObj.toISOString().split('T')[0];
  const endDate = targetDate;

  const url = `https://monev-api.maganghub.kemnaker.go.id/api/v1/attendances?participant_id=${PARTICIPANT_ID}&start_date=${startDate}&end_date=${endDate}`;

  const doFetch = async (tok, cook) => {
    const bearerHeader = tok.startsWith('Bearer ') ? tok : `Bearer ${tok}`;
    return await axios.get(url, {
      headers: {
        Authorization: bearerHeader,
        ...(cook ? { Cookie: cook } : {}),
        Origin: 'https://monev.maganghub.kemnaker.go.id',
        Referer: 'https://monev.maganghub.kemnaker.go.id/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
      timeout: 15000,
    });
  };

  // FIX: Cek window reminder DULU sebelum API call.
  // Sebelumnya reminder ada di DALAM try block — kalau token expired & API throw, reminder tidak pernah jalan.
  // Sekarang: cek jam & state dulu, flag "perlu kirim reminder", lalu tentukan setelah tahu hasil API.
  const shouldCheckReminder = isWeekdayWIB() && currentHour >= 15 && currentHour < 18 && state.reminderDate !== targetDate;

  let apiSuccess = false;
  let todayRecord = null;

  try {
    let res;
    try {
      res = await doFetch(currentToken, currentCookie);
    } catch (firstErr) {
      if (firstErr.response?.status === 401 || firstErr.response?.status === 403) {
        console.log('⚠️ Token expired (401), mencoba auto-refresh...');
        const refreshed = await refreshAccessToken(currentCookie);
        if (refreshed) {
          currentToken = refreshed.token;
          currentCookie = refreshed.cookie;
          res = await doFetch(currentToken, currentCookie);
        } else {
          throw firstErr;
        }
      } else {
        throw firstErr;
      }
    }

    const items = res.data?.data || [];
    console.log(`📊 Ditemukan ${items.length} riwayat absensi dalam rentang ${startDate} s/d ${endDate}.`);

    todayRecord = items.find((item) => item.date === targetDate);
    apiSuccess = true;

    if (todayRecord) {
      const { status, approval_status, reviewed_at } = todayRecord;
      console.log(`📋 Status kehadiran: ${status} | Approval: ${approval_status}`);

      // NOTIFIKASI APPROVAL MENTOR
      if (approval_status === 'APPROVED' && (!state.notified || state.date !== targetDate)) {
        console.log('🎉 Status APPROVED terdeteksi! Mengirim notifikasi Telegram...');

        const formattedReviewTime = reviewed_at
          ? new Date(reviewed_at).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB'
          : '-';

        await sendTelegramNotification(
          `✅ <b>Jurnal & Absensi Disetujui!</b>\n\n` +
          `📅 <b>Tanggal:</b> <code>${targetDate}</code>\n` +
          `🕒 <b>Kehadiran:</b> ${status}\n` +
          `✨ <b>Status Approval:</b> <b>APPROVED</b>\n` +
          `👤 <b>Waktu Review:</b> ${formattedReviewTime}\n\n` +
          `<i>Mantap, jurnal kamu sudah di-acc mentor! 🎉</i>`
        );
        console.log('✅ Notifikasi Telegram sukses terkirim.');

        state.date = targetDate;
        state.attendanceId = todayRecord.id;
        state.status = status;
        state.approval_status = 'APPROVED';
        state.reviewed_at = reviewed_at;
        state.notified = true;
        state.tokenExpiredWarned = false;
        state.updatedAt = new Date().toISOString();
        saveState(state);
      } else {
        console.log(`ℹ️ Status saat ini: ${approval_status || 'PENDING'}.`);
        state.date = targetDate;
        state.attendanceId = todayRecord.id;
        state.status = status;
        state.approval_status = approval_status || 'PENDING';
        state.tokenExpiredWarned = false;
        state.updatedAt = new Date().toISOString();
        saveState(state);
      }
    } else {
      console.log(`⚠️ Belum ada catatan absensi untuk tanggal ${targetDate}.`);
    }
  } catch (error) {
    if (error.response) {
      if (error.response.status === 401 || error.response.status === 403) {
        console.error('❌ Token kedaluwarsa atau tidak valid (HTTP 401/403)! Harap perbarui AUTH_TOKEN.');
        if (!state.tokenExpiredWarned) {
          try {
            await sendTelegramNotification(
              `⚠️ <b>Peringatan Bot Absensi:</b>\nToken MagangHub kamu sudah expired (401 Unauthorized).\nSilakan sync ulang sesi dari browser kamu!`
            );
            state.tokenExpiredWarned = true;
            saveState(state);
          } catch (_) {}
        }
      } else {
        console.error(`❌ API error (HTTP ${error.response.status}):`, error.response.data || error.message);
      }
    } else {
      console.error('❌ Gagal menghubungi server MagangHub:', error.message);
    }
  }

  // FITUR: REMINDER JAM 15:00 WIB
  // Dijalankan SETELAH try/catch — tetap jalan meski token expired / API error.
  // Logika: kalau di window jam 15-18, hari kerja, belum diingatkan hari ini,
  // DAN (API berhasil & tidak ada record ATAU API gagal sama sekali).
  if (shouldCheckReminder && (!apiSuccess || !todayRecord)) {
    console.log('📢 Jam 15:00+ terdeteksi dan jurnal belum diisi. Mengirim reminder Telegram...');
    const reminderText =
      `🚨 <b>Last call - isi laporan harian sebelum jam 4, jangan ketinggalan!</b>\n` +
      `📅 Tanggal: <code>${targetDate}</code>\n\n` +
      `👉 <b>Langsung isi di sini:</b>\n` +
      `https://monev.maganghub.kemnaker.go.id/dashboard/riwayat\n\n` +
      `💡 <i>Males mikir kata-katanya? Ketik aja:</i>\n` +
      `<code>/draft &lt;apa yang lo kerjain hari ini&gt;</code>\n` +
      `<i>(Nanti gue yang ubah jadi bahasa korporat formal buat lo copas)</i>`;

    const inlineButton = {
      inline_keyboard: [
        [
          {
            text: '🌐 Buka Portal MagangHub',
            url: 'https://monev.maganghub.kemnaker.go.id/dashboard/riwayat',
          },
        ],
      ],
    };

    await sendTelegramNotification(reminderText, CHAT_ID, inlineButton);
    state.reminderDate = targetDate;
    saveState(state);
  }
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
  const session = await getSession();
  const activeToken = session.token || AUTH_TOKEN;

  const isRunOnce = process.argv.includes('--once') || process.env.GITHUB_ACTIONS === 'true';

  // Validasi env — tapi jangan exit diam-diam tanpa notif kalau TG sudah tersedia
  if (!TELEGRAM_TOKEN || !CHAT_ID) {
    console.error('❌ TG_TOKEN dan TG_CHAT_ID wajib diset!');
    process.exit(1);
  }

  if (!activeToken) {
    console.error('❌ Tidak ada token — kirim notif peringatan ke Telegram...');
    await sendTelegramNotification(
      `🔴 <b>Bot Absensi: Token Tidak Tersedia!</b>\n\n` +
      `Workflow jalan tapi tidak ada token MagangHub.\n` +
      `Silakan kirim token via <code>/token eyJ...</code> atau kirim /sync untuk panduan.`
    );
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
