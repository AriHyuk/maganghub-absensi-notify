import axios from 'axios';
import { generateMorningMotivation } from '../ai.js';
import { calculateDaysRemaining, getGajianCycleInfo } from '../gajian.js';
import { calculateInternshipProgress } from '../rekap.js';
import { getSession, refreshAccessToken } from '../sessionStore.js';

const TELEGRAM_TOKEN = process.env.TG_TOKEN;
const CHAT_ID = process.env.TG_CHAT_ID;
const PARTICIPANT_ID = process.env.PARTICIPANT_ID || '57aaeb80-9724-4ecd-a89e-e7ad2abbf8ca';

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

function isWeekdayWIB() {
  const dateStr = new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' });
  const day = new Date(dateStr).getDay();
  return day >= 1 && day <= 5;
}

async function sendTelegramNotification(text, targetChatId = CHAT_ID, replyMarkup = null) {
  if (!TELEGRAM_TOKEN || !targetChatId) return 'No token or chat ID';
  const tgUrl = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;
  try {
    await axios.post(tgUrl, {
      chat_id: targetChatId,
      text,
      parse_mode: 'HTML',
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    return 'Success';
  } catch (err) {
    console.error('❌ Gagal mengirim notifikasi Telegram:', err.message);
    return err.response?.data?.description || err.message;
  }
}

function getKvCreds() {
  const url =
    process.env.UPSTASH_REDIS_REST_URL ||
    process.env.KV_REST_API_URL ||
    process.env.REDIS_REST_API_URL;
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.KV_REST_API_TOKEN ||
    process.env.REDIS_REST_API_TOKEN;
  return { url, token };
}

// Baca key dari Vercel KV
async function kvGet(key) {
  const { url, token } = getKvCreds();
  if (!url || !token) return null;
  try {
    const res = await axios.get(`${url}/get/${key}`, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: 3000,
    });
    return res.data?.result || null;
  } catch (_) { return null; }
}

// Simpan key ke Vercel KV dengan TTL (detik)
async function kvSet(key, value, exSeconds = 86400) {
  const { url, token } = getKvCreds();
  if (!url || !token) return;
  try {
    await axios.post(`${url}/set/${key}/${encodeURIComponent(value)}`, null, {
      headers: { Authorization: `Bearer ${token}` },
      params: { ex: exSeconds },
      timeout: 3000,
    });
  } catch (_) {}
}

export default async function handler(req, res) {
  const targetDate = getTodayWIB();
  const currentHour = getCurrentHourWIB();
  const timeStr = new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' });
  console.log(`[${timeStr} WIB] ⏰ Vercel Cron triggered untuk tanggal: ${targetDate}, jam: ${currentHour}`);

  const session = await getSession();
  let currentToken = session.token;
  let currentCookie = session.cookie;

  // Proactive keep-alive: perpanjang masa aktif sesi MagangHub di storage setiap kali cron jam 15:00 berjalan
  if (currentCookie) {
    try {
      const refreshed = await refreshAccessToken(currentCookie);
      if (refreshed?.token) {
        currentToken = refreshed.token;
        currentCookie = refreshed.cookie;
        console.log('🔄 Sesi MagangHub berhasil diperpanjang secara proaktif.');
      }
    } catch (err) {
      console.warn('⚠️ Proactive refresh dilewati:', err.message);
    }
  }

  const gajianInfo = getGajianCycleInfo();

  // FITUR 1: ALARM MOTIVASI PAGI JAM 05:00 WIB
  // Pakai window >= 5 && <= 6 supaya tidak miss kalau Vercel sedikit delay
  if (currentHour >= 5 && currentHour <= 6) {
    const alarmKey = `morning_alarm_sent_${targetDate}`;
    const alreadySent = await kvGet(alarmKey);
    if (!alreadySent) {
      console.log('🌅 Alarm pagi terdeteksi! Mengirim motivasi...');
      const daysUntilGajian = calculateDaysRemaining(gajianInfo.targetOpensAt);
      const motivationMessage = await generateMorningMotivation(daysUntilGajian, gajianInfo.targetDateFormatted);
      await sendTelegramNotification(motivationMessage, CHAT_ID);
      await kvSet(alarmKey, '1', 86400); // lock 24 jam
    } else {
      console.log('⏭️ Alarm pagi sudah dikirim hari ini, skip.');
    }
  }

  // FITUR 2: ALERT PEMBUKAAN JENDELA PENGAJUAN (Setiap Tanggal 20 Jam 16:00 WIB)
  if (targetDate === gajianInfo.targetDateOnly && currentHour >= 16) {
    const alertKey = `submission_open_alert_sent_${gajianInfo.targetDateOnly}`;
    const alreadySent = await kvGet(alertKey);
    if (!alreadySent) {
      await sendTelegramNotification(
        `🚨 <b>PERHATIAN: JENDELA PENGAJUAN UANG SAKU RESMI DIBUKA!</b> 🚨\n\n` +
        `Periode pengajuan uang saku bulan ini telah dibuka mulai <b>pukul 16:00 WIB hari ini</b> (${gajianInfo.periodStr}).\n` +
        `⏳ <b>Batas Akhir:</b> 22 ${gajianInfo.targetMonthName} pukul 23:59 WIB (HANYA 2 HARI!).\n\n` +
        `Segera hubungi dan ingatkan <b>Mentor</b> kamu untuk mengklik tombol <b>Ajukan Pembayaran</b> di portal MagangHub sekarang juga!`,
        CHAT_ID,
        {
          inline_keyboard: [
            [{ text: '🌐 Buka Portal Uang Saku', url: 'https://monev.maganghub.kemnaker.go.id/dashboard/stipend' }],
          ],
        }
      );
      await kvSet(alertKey, '1', 86400 * 3); // lock 3 hari
    }
  }

  if (!currentToken) {
    console.warn('⚠️ Tidak ada token yang tersedia di Database KV.');
    return res.status(200).json({ status: 'no_token', message: 'Token belum disinkronkan' });
  }

  const [year, month, day] = targetDate.split('-').map(Number);
  const startDateObj = new Date(Date.UTC(year, month - 1, day - 7));
  const startDate = startDateObj.toISOString().split('T')[0];
  const endDate = targetDate;

  const apiUrl = `https://monev-api.maganghub.kemnaker.go.id/api/v1/attendances?participant_id=${PARTICIPANT_ID}&start_date=${startDate}&end_date=${endDate}`;

  const doFetch = async (tok, cook) => {
    const bearerHeader = tok.startsWith('Bearer ') ? tok : `Bearer ${tok}`;
    return await axios.get(apiUrl, {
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

  try {
    let apiRes;
    try {
      apiRes = await doFetch(currentToken, currentCookie);
    } catch (firstErr) {
      if (firstErr.response?.status === 401 || firstErr.response?.status === 403) {
        console.log('🔄 Token expired (401), mencoba auto-refresh...');
        const refreshed = await refreshAccessToken(currentCookie);
        if (refreshed) {
          currentToken = refreshed.token;
          currentCookie = refreshed.cookie;
          apiRes = await doFetch(currentToken, currentCookie);
        } else {
          throw firstErr;
        }
      } else {
        throw firstErr;
      }
    }

    const items = apiRes.data?.data || [];
    const todayRecord = items.find((item) => item.date === targetDate);
    const progress = calculateInternshipProgress(targetDate);

    // FITUR 3: REMINDER ABSEN JAM 15:00 WIB (dengan deduplication via KV)
    let telegram_debug_msg = 'Not sent';
    if (!todayRecord) {
      if (isWeekdayWIB() && currentHour >= 15 && currentHour < 23) {
        const reminderKey = `reminder_sent_${targetDate}`;
        const alreadySent = await kvGet(reminderKey);
        if (!alreadySent) {
          console.log('⏰ Jam 15:00+ terdeteksi dan jurnal belum diisi. Mengirim reminder...');
          const reminderText =
            `👤 <b>${progress.name}</b> — <code>${progress.role}</code>\n` +
            `🎯 <b>HARI KE-${progress.currentDay} DARI ${progress.totalDays}</b> (Sisa ${progress.remainingDays} hari · ${progress.batch})\n` +
            `📈 Progress: ${progress.progressBar}\n\n` +
            `⚠️ <b>Last call - isi laporan harian sebelum jam 4, jangan ketinggalan!</b>\n` +
            `📅 Tanggal: <code>${targetDate}</code>\n\n` +
            `🔗 <b>Langsung isi di sini:</b>\n` +
            `https://monev.maganghub.kemnaker.go.id/dashboard/riwayat\n\n` +
            `💡 <i>Males mikir kata-katanya? Ketik aja di bot Telegram:</i>\n` +
            `<code>/draft [apa yang lo kerjain hari ini]</code>\n` +
            `<i>(Nanti gue yang ubah jadi bahasa korporat formal buat lo copas)</i>`;

          telegram_debug_msg = await sendTelegramNotification(reminderText, CHAT_ID, {
            inline_keyboard: [
              [{ text: '🌐 Buka Portal MagangHub', url: 'https://monev.maganghub.kemnaker.go.id/dashboard/riwayat' }],
            ],
          });
          if (telegram_debug_msg === 'Success') {
            await kvSet(reminderKey, '1', 86400); // lock 24 jam only if success
          }
        } else {
          console.log('⏭️ Reminder hari ini sudah dikirim, skip.');
          telegram_debug_msg = 'Skipped due to cache';
        }
      } else if (!isWeekdayWIB() && currentHour >= 15 && currentHour < 23) {
        // [BARU] Kalo weekend, kirim notif liburan 1x aja buat gantiin reminder
        const weekendKey = `weekend_sent_${targetDate}`;
        const alreadySent = await kvGet(weekendKey);
        if (!alreadySent) {
          console.log('🏖️ Weekend terdeteksi! Mengirim pesan liburan...');
          const weekendText = 
            `🏖️ <b>Weekend Vibe Check!</b>\n\n` +
            `Hari ini libur bosku (Sabtu/Minggu). Gak usah mikirin absen atau jurnal MagangHub!\n\n` +
            `<i>"Rebahan adalah jalan ninjaku."</i> Selamat beristirahat! 🎮🍕😴`;
          telegram_debug_msg = await sendTelegramNotification(weekendText, CHAT_ID);
          if (telegram_debug_msg === 'Success') await kvSet(weekendKey, '1', 86400); // lock 24 jam
        }
      }
      return res.status(200).json({ 
        status: 'ok', 
        attendance: 'none',
        debug: {
          has_tg_token: !!TELEGRAM_TOKEN,
          has_chat_id: !!CHAT_ID,
          chat_id_value: CHAT_ID,
          telegram_error: telegram_debug_msg
        }
      });
    }

    // FITUR 4: NOTIFIKASI APPROVAL & REJEKSI MENTOR (dengan deduplication via KV)
    const { status, approval_status, reviewed_at } = todayRecord || {};
    let approval_debug_msg = 'Not approved or already notified';

    if (approval_status === 'APPROVED') {
      const approvedKey = `approved_notif_${targetDate}`;
      const alreadyNotified = await kvGet(approvedKey);

      if (!alreadyNotified) {
        console.log('🎉 Status APPROVED terdeteksi! Mengirim notifikasi Telegram...');
        const formattedReviewTime = reviewed_at
          ? new Date(reviewed_at).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB'
          : '-';

        const approvalText =
          `✅ <b>Jurnal & Absensi Disetujui!</b> 🎉\n\n` +
          `👤 <b>${progress.name}</b> — <code>${progress.role}</code>\n` +
          `🎯 <b>HARI KE-${progress.currentDay} DARI ${progress.totalDays}</b> (Sisa ${progress.remainingDays} hari · ${progress.batch})\n` +
          `📈 Progress: ${progress.progressBar}\n\n` +
          `📅 <b>Tanggal:</b> <code>${targetDate}</code>\n` +
          `🕒 <b>Kehadiran:</b> ${status}\n` +
          `✨ <b>Status Approval:</b> <b>APPROVED</b>\n` +
          `⏱️ <b>Waktu Review:</b> ${formattedReviewTime}\n\n` +
          `<i>Mantap, jurnal kamu sudah di-acc mentor! Data sudah aman tercatat di portal. 🚀</i>`;

        approval_debug_msg = await sendTelegramNotification(approvalText, CHAT_ID, {
          inline_keyboard: [
            [{ text: '🌐 Buka Portal MagangHub', url: 'https://monev.maganghub.kemnaker.go.id/dashboard/riwayat' }],
          ],
        });

        if (approval_debug_msg === 'Success') {
          await kvSet(approvedKey, '1', 86400 * 2); // lock 48 jam
        }
      } else {
        console.log('⏭️ Notif APPROVED sudah dikirim sebelumnya hari ini, skip.');
        approval_debug_msg = 'Skipped due to cache';
      }
    } else if (approval_status === 'REJECTED') {
      const rejectedKey = `rejected_notif_${targetDate}`;
      const alreadyNotified = await kvGet(rejectedKey);

      if (!alreadyNotified) {
        console.log('⚠️ Status REJECTED terdeteksi! Mengirim notifikasi Telegram...');
        const rejectText =
          `⚠️ <b>PERHATIAN: Jurnal Magang Ditolak Mentor!</b> ⚠️\n\n` +
          `📅 <b>Tanggal:</b> <code>${targetDate}</code>\n` +
          `❌ <b>Status Approval:</b> <b>REJECTED</b>\n\n` +
          `Mentor meminta revisi untuk jurnal hari ini. Segera cek portal MagangHub dan perbaiki catatan aktivitasmu sebelum hari berganti!`;

        const rejectResult = await sendTelegramNotification(rejectText, CHAT_ID, {
          inline_keyboard: [
            [{ text: '🌐 Buka Riwayat & Edit Jurnal', url: 'https://monev.maganghub.kemnaker.go.id/dashboard/riwayat' }],
          ],
        });

        if (rejectResult === 'Success') {
          await kvSet(rejectedKey, '1', 86400 * 2);
        }
        approval_debug_msg = rejectResult;
      }
    }

    return res.status(200).json({
      status: 'ok',
      attendance: status || 'none',
      approval: approval_status,
      debug: {
        has_tg_token: !!TELEGRAM_TOKEN,
        has_chat_id: !!CHAT_ID,
        chat_id_value: CHAT_ID,
        approval_debug: approval_debug_msg,
      }
    });
  } catch (err) {
    console.error('❌ Error cron handler:', err.message);
    return res.status(500).json({ error: err.message });
  }
}
