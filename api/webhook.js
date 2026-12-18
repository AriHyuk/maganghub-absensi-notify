import { readAttendance, describeAttendance, todayWIB, verifyAccessToken } from '../attendance.js';
import { handleReminderMessage, hermesReply } from '../reminderChat.js';
import { isAuthorizedTelegramMessage } from '../telegramAuth.js';
import axios from 'axios';
import { generateJournalDraft, generateMorningMotivation } from '../ai.js';
import { getMonthlyRekap, calculateInternshipProgress } from '../rekap.js';
import { getGajianReadiness, getGajianCycleInfo, calculateDaysRemaining } from '../gajian.js';
import { buildMorningDigest } from '../morningDigest.js';
import { getSession, saveSession, refreshAccessToken, getRefreshStatus } from '../sessionStore.js';

const TELEGRAM_TOKEN = process.env.TG_TOKEN;
const ALLOWED_CHAT_ID = process.env.TG_CHAT_ID;


async function sendTelegram(chatId, text, replyMarkup = null, { disableWebPagePreview = false } = {}) {
  const tgUrl = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;
  await axios.post(tgUrl, {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    ...(disableWebPagePreview ? { disable_web_page_preview: true } : {}),
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

async function handleRekap() {
  const session = await getSession();
  let token = session.token;
  let cookie = session.cookie;

  try {
    try {
      return await getMonthlyRekap(token, cookie);
    } catch (firstErr) {
      if (firstErr.response?.status === 401 || firstErr.response?.status === 403) {
        const refreshed = await refreshAccessToken(cookie);
        if (refreshed) {
          return await getMonthlyRekap(refreshed.token, refreshed.cookie);
        }
      }
      throw firstErr;
    }
  } catch (err) {
    return `❌ <b>Gagal memuat rekap:</b> ${err.response?.data?.message || err.message}`;
  }
}

async function handleGajian() {
  const session = await getSession();
  let token = session.token;
  let cookie = session.cookie;

  try {
    try {
      return await getGajianReadiness(token, cookie);
    } catch (firstErr) {
      if (firstErr.response?.status === 401 || firstErr.response?.status === 403) {
        const refreshed = await refreshAccessToken(cookie);
        if (refreshed) {
          return await getGajianReadiness(refreshed.token, refreshed.cookie);
        }
      }
      throw firstErr;
    }
  } catch (err) {
    return `❌ <b>Gagal memuat status gajian:</b> ${err.response?.data?.message || err.message}`;
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatDraftForTelegram(raw) {
  if (!raw) return '';
  // Pola regex pemisah 3 bagian: 1. Uraian..., 2. Pembelajaran..., 3. Kendala...
  const p1 = /(?:^|\n)(?:#*\s*1\.?\s*(?:Uraian Aktivitas|Aktivitas|Kegiatan)[^\n]*)([\s\S]*?)(?=(?:\n#*\s*2\.?\s*(?:Pembelajaran|Insight)|$))/i;
  const p2 = /(?:^|\n)(?:#*\s*2\.?\s*(?:Pembelajaran(?: yang Diperoleh)?|Insight)[^\n]*)([\s\S]*?)(?=(?:\n#*\s*3\.?\s*(?:Kendala(?: yang Dialami)?|Tantangan)|$))/i;
  const p3 = /(?:^|\n)(?:#*\s*3\.?\s*(?:Kendala(?: yang Dialami)?|Tantangan)[^\n]*)([\s\S]*)$/i;

  const m1 = raw.match(p1);
  const m2 = raw.match(p2);
  const m3 = raw.match(p3);

  if (m1 && m2 && m3) {
    const s1 = escapeHtml(m1[1].trim());
    const s2 = escapeHtml(m2[1].trim());
    const s3 = escapeHtml(m3[1].trim());

    return (
      `📝 <b>Draf Jurnal Magang (Format Resmi Kemnaker):</b>\n` +
      `<i>💡 Tip: Tap/klik pada kotak teks di bawah untuk langsung menyalin per kolom form!</i>\n\n` +
      `1️⃣ <b>Uraian Aktivitas:</b>\n` +
      `<pre><code>${s1}</code></pre>\n\n` +
      `2️⃣ <b>Pembelajaran yang Diperoleh:</b>\n` +
      `<pre><code>${s2}</code></pre>\n\n` +
      `3️⃣ <b>Kendala yang Dialami:</b>\n` +
      `<pre><code>${s3}</code></pre>`
    );
  }

  return (
    `📝 <b>Draf Jurnal Magang:</b>\n` +
    `<i>💡 Tip: Tap/klik pada kotak teks di bawah untuk menyalin:</i>\n\n` +
    `<pre><code>${escapeHtml(raw.trim())}</code></pre>`
  );
}

export default function handler(req, res) {
  if (req.method === 'POST') return res.status(410).json({ error: 'Bot uses private polling on the lab server.' });
  return handleTelegramUpdate(req, res);
}

export async function handleTelegramUpdate(req, res) {
  if (req.method === 'GET') {
    return res.status(200).json({ status: 'ok', service: 'MagangHub Bot Vercel Webhook' });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const update = req.body;
  const isCallback = !!update?.callback_query;
  const message = isCallback ? update.callback_query.message : update?.message;
  const senderChatId = isCallback ? update.callback_query.from.id : message?.chat?.id;
  const text = (isCallback ? update.callback_query.data : message?.text)?.trim();
  const callbackQueryId = update?.callback_query?.id;

  const sender = isCallback ? { chat: message?.chat, from: update.callback_query.from } : message;
  if (!text || !isAuthorizedTelegramMessage(sender, ALLOWED_CHAT_ID)) {
    return res.status(200).json({ ok: true });
  }

  // Jawab callback query Telegram agar animasi loading di tombol berhenti
  if (callbackQueryId) {
    try {
      await axios.post(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/answerCallbackQuery`, {
        callback_query_id: callbackQueryId,
      });
    } catch (_) {}
  }

  try {
    if (text.startsWith('/start') || text.startsWith('/help')) {
      const helpButtons = {
        inline_keyboard: [
          [
            { text: '🔍 Status Hari Ini', callback_data: '/status' },
            { text: '📊 Rekap Bulanan', callback_data: '/rekap' },
          ],
          [
            { text: '💸 Info Uang Saku', callback_data: '/gajian' },
            { text: '🌐 Buka MagangHub', url: 'https://monev.maganghub.kemnaker.go.id/dashboard/riwayat' },
          ],
        ],
      };
      await sendTelegram(
        senderChatId,
        `👋 <b>Halo! Asisten Absensi, Jurnal & Gajian MagangHub siap membantu saat server aktif.</b>\n\n` +
        `Perintah yang tersedia:\n` +
        `• <code>/status</code> - Cek status kehadiran & persetujuan hari ini\n` +
        `• <code>/rekap</code> - Dashboard statistik bulanan, progress bar & countdown\n` +
        `• <code>/gajian</code> - Tracking kesiapan pengajuan uang saku & blocker mentor\n` +
        `• <code>/draft [kegiatan]</code> - Generate narasi jurnal formal (3 kolom siap copas)\n` +
        `• <code>/pagi</code> - Briefing pagi (salam, berita Tech/AI &amp; Finance, plus loker)\n` +
        `• <code>/berita</code> - Ringkasan berita Tech, AI &amp; Finance terbaru\n` +
        `• <code>/loker</code> - Info loker IT (BE, FE, Fullstack, DevOps, Engineer, Architect)\n` +
        `• <code>/token [token]</code> - Update token sesi MagangHub langsung dari chat\n` +
        `• <code>/sync</code> - Panduan memperbarui sesi\n` +
        `• <code>/help</code> - Panduan bantuan`,
        helpButtons
      );
    } else if (text.startsWith('/status')) {
      await sendTelegram(senderChatId, '🔍 <i>Sedang mengambil data absensi terbaru dari MagangHub...</i>');
      const date = todayWIB();
      const statusText = describeAttendance(await readAttendance(date), date);
      const statusButtons = {
        inline_keyboard: [
          [
            { text: '📊 Rekap Bulanan', callback_data: '/rekap' },
            { text: '💸 Info Gajian', callback_data: '/gajian' },
          ],
          [
            { text: '🌐 Buka Portal MagangHub', url: 'https://monev.maganghub.kemnaker.go.id/dashboard/riwayat' },
          ],
        ],
      };
      await sendTelegram(senderChatId, `📊 <b>Status Absensi MagangHub:</b>\n\n${statusText}`, statusButtons);
    } else if (text.startsWith('/rekap')) {
      await sendTelegram(senderChatId, '📊 <i>Sedang mengkalkulasi rekapitulasi kehadiran dan progress magang...</i>');
      const rekapText = await handleRekap();
      const rekapButtons = {
        inline_keyboard: [
          [
            { text: '🔍 Cek Status Hari Ini', callback_data: '/status' },
            { text: '💸 Info Gajian', callback_data: '/gajian' },
          ],
          [
            { text: '🌐 Buka Riwayat MagangHub', url: 'https://monev.maganghub.kemnaker.go.id/dashboard/riwayat' },
          ],
        ],
      };
      await sendTelegram(senderChatId, rekapText, rekapButtons);
    } else if (text.startsWith('/gajian')) {
      await sendTelegram(senderChatId, '💸 <i>Sedang memeriksa kesiapan pengajuan uang saku ke server Kemnaker...</i>');
      const gajianText = await handleGajian();
      const inlineButton = {
        inline_keyboard: [
          [
            { text: '🔍 Cek Status', callback_data: '/status' },
            { text: '📊 Rekap Bulanan', callback_data: '/rekap' },
          ],
          [
            {
              text: '🌐 Buka Portal Uang Saku',
              url: 'https://monev.maganghub.kemnaker.go.id/dashboard/stipend',
            },
          ],
        ],
      };
      await sendTelegram(senderChatId, gajianText, inlineButton);
    } else if (text.startsWith('/token') || (text.startsWith('eyJ') && text.length > 100)) {
      const rawToken = text.replace(/^\/token\s*/i, '').trim();
      if (!rawToken) {
        await sendTelegram(
          senderChatId,
          '⚠️ <b>Format salah:</b>\nKetik: <code>/token [token_jwt_kamu]</code>\n\n<i>Atau cukup copas langsung token JWT yang diawali eyJ... ke chat ini.</i>'
        );
      } else {
        const check = await verifyAccessToken(rawToken);
        if (check.valid === false && check.reason === 'format') {
          await sendTelegram(
            senderChatId,
            '⚠️ <b>Format token tidak valid.</b>\n' +
            'Token harus berupa JWT 3 segmen (<code>eyJ... . ... . ...</code>) dari header <code>Authorization: Bearer ...</code>.\n\n' +
            '<i>Jika yang kamu salin itu cookie sesi/refresh token, gunakan perintah <code>/cookie ...</code>.</i>'
          );
        } else if (check.valid === false) {
          await sendTelegram(
            senderChatId,
            `❌ <b>Token ditolak portal MagangHub (${escapeHtml(String(check.status || 401))}).</b>\n` +
            `${escapeHtml(check.message || 'Token sudah tidak berlaku atau kepotong.')}\n\n` +
            'Silakan ambil token baru dari tab Network setelah login ulang di browser.'
          );
        } else if (check.valid === true) {
          await saveSession({ token: check.token });
          await sendTelegram(
            senderChatId,
            '✅ <b>Token Terverifikasi &amp; Aktif!</b> 🎉\n\n' +
            'Sesi MagangHub berhasil dites ke portal. Silakan cek dengan <code>/status</code> atau <code>/gajian</code>!'
          );
        } else {
          await saveSession({ token: check.token });
          await sendTelegram(
            senderChatId,
            `⚠️ <b>Format JWT valid dan disimpan</b>, tapi portal belum bisa diverifikasi (${escapeHtml(String(check.status || check.message || 'network error'))}).\n\n` +
            'Coba tes lagi dengan <code>/status</code> sebentar lagi.'
          );
        }
      }
    } else if (text.startsWith('/cookie')) {
      const rawCookie = text.replace(/^\/cookie\s*/i, '').trim();
      if (!rawCookie) {
        await sendTelegram(senderChatId, '⚠️ Format salah. Ketik: <code>/cookie [cookie_string]</code>');
      } else {
        await saveSession({ cookie: rawCookie });
        const refreshed = await refreshAccessToken(rawCookie, { force: true });
        if (refreshed?.token) {
          await sendTelegram(
            senderChatId,
            '✅ <b>Cookie disimpan &amp; token berhasil di-refresh!</b> 🎉\n\n' +
            'Sesi MagangHub sekarang aktif dan keep-alive berjalan otomatis. Tes dengan <code>/status</code>.'
          );
        } else {
          const { lastError } = getRefreshStatus();
          const detail = lastError ? ` (${escapeHtml(String(lastError.status || lastError.code || 'error'))}: ${escapeHtml(lastError.message || 'gagal')})` : '';
          await sendTelegram(
            senderChatId,
            `⚠️ <b>Cookie berhasil disimpan</b>, tapi auto-refresh token langsung gagal${detail}.\n\n` +
            'Pastikan cookie menyertakan <code>monev_refresh_token</code> atau kirim juga <code>/token [jwt]</code>.'
          );
        }
      }
    } else if (text.startsWith('/sync')) {
      await sendTelegram(
        senderChatId,
        `🔐 <b>Perbarui sesi MagangHub</b>\n\n` +
        `Kirim <code>/cookie COOKIE_BARU</code> dari browser agar auto-refresh token berjalan otomatis, atau <code>/token TOKEN_BARU</code> jika butuh cepat. Jangan bagikan data sesi kepada orang lain.`
      );
    } else if (text.startsWith('/draft')) {
      const rawContent = text.replace(/^\/draft\s*/i, '').trim();
      if (!rawContent) {
        await sendTelegram(
          senderChatId,
          '⚠️ <b>Format draft:</b>\nKetik: <code>/draft [apa yang lo kerjain hari ini]</code>\n\nContoh:\n<code>/draft membuat fitur export excel dan testing endpoint</code>'
        );
      } else {
        await sendTelegram(senderChatId, '⏳ <i>Sedang meracik draf jurnal formal dengan Gemini AI...</i>');
        const draft = await generateJournalDraft(rawContent);
        const formattedDraft = formatDraftForTelegram(draft);
        const draftButtons = {
          inline_keyboard: [
            [{ text: '🌐 Buka Form Jurnal MagangHub', url: 'https://monev.maganghub.kemnaker.go.id/dashboard/riwayat' }],
          ],
        };
        await sendTelegram(senderChatId, formattedDraft, draftButtons);
      }
    } else if (text.startsWith('/pagi')) {
      await sendTelegram(senderChatId, '🌅 <i>Menyusun briefing pagi (berita Tech/AI, Finance &amp; loker)...</i>');
      const gajianInfo = getGajianCycleInfo();
      const daysUntilGajian = calculateDaysRemaining(gajianInfo.targetOpensAt);
      const greeting = await generateMorningMotivation(daysUntilGajian, gajianInfo.targetDateFormatted);
      const digest = await buildMorningDigest();
      await sendTelegram(
        senderChatId,
        digest ? `${greeting}\n\n${digest}` : greeting,
        null,
        { disableWebPagePreview: true }
      );
    } else if (text.startsWith('/berita')) {
      await sendTelegram(senderChatId, '📰 <i>Mengambil berita Tech, AI &amp; Finance terbaru...</i>');
      const digest = await buildMorningDigest({ includeNews: true, includeJobs: false, newsLimit: 6 });
      await sendTelegram(
        senderChatId,
        digest || '⚠️ Berita belum bisa diambil dari feed saat ini. Coba lagi nanti.',
        null,
        { disableWebPagePreview: true }
      );
    } else if (text.startsWith('/loker')) {
      await sendTelegram(senderChatId, '💼 <i>Mencari info loker IT terbaru (BE, FE, Fullstack, DevOps, Engineer, Architect)...</i>');
      const digest = await buildMorningDigest({ includeNews: false, includeJobs: true, jobLimit: 6 });
      await sendTelegram(
        senderChatId,
        digest || '⚠️ Info loker belum bisa diambil saat ini. Coba lagi nanti.',
        null,
        { disableWebPagePreview: true }
      );
    } else if (!await handleReminderMessage({ text, callback: isCallback, message, send: (body, buttons) => sendTelegram(senderChatId, body, buttons) })) {
      const reply = !isCallback && !text.startsWith('/') ? await hermesReply(text) : null;
      await sendTelegram(
        senderChatId,
        reply ? escapeHtml(reply) : 'Coba “cek absenku”, “udah absen”, atau “ingetin 30 menit lagi”. Ketik <code>/status</code>, <code>/rekap</code>, <code>/gajian</code>, <code>/token [jwt]</code>, atau <code>/draft [kegiatan]</code>.'
      );
    }
  } catch (error) {
    console.error('Gagal memproses pesan Telegram:', error.response?.status || error.name);
    try {
      await sendTelegram(senderChatId, `❌ Terjadi kesalahan pada server bot: ${error.message}`);
    } catch (_) {}
  }

  return res.status(200).json({ ok: true });
}

