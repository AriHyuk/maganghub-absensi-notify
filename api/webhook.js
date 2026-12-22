import { readAttendance, describeAttendance, todayWIB, verifyAccessToken, submitAttendanceWithDailyLog } from '../attendance.js';
import { handleReminderMessage, hermesReply } from '../reminderChat.js';
import { markPortalDone } from '../reminders.js';
import { isAuthorizedTelegramMessage } from '../telegramAuth.js';
import axios from 'axios';
import { generateJournalDraft, generateMorningMotivation, generateNarrativeJournal } from '../ai.js';
import { getMonthlyRekap, calculateInternshipProgress } from '../rekap.js';
import { getGajianReadiness, getGajianCycleInfo, calculateDaysRemaining, getActivePaymentClaim } from '../gajian.js';
import { buildMorningDigestPayload } from '../morningDigest.js';
import {
  loadJobProfile,
  saveJobProfile,
  saveJobById,
  skipJobById,
  unsaveJobById,
  getSavedJobs,
  buildSavedActionButtons,
} from '../jobStore.js';
import { getSession, saveSession, refreshAccessToken, getRefreshStatus } from '../sessionStore.js';
import {
  MIN_FIELD_CHARS,
  loadJournalMemory,
  addJournalMemoryNote,
  appendJournalHistory,
  validateJournalLengths,
  getPendingAttendance,
  savePendingAttendance,
  updatePendingAttendance,
  clearPendingAttendance,
} from '../journalStore.js';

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

async function handleRekap(target = 'current') {
  const session = await getSession();
  let token = session.token;
  let cookie = session.cookie;

  try {
    try {
      return await getMonthlyRekap(token, cookie, { target });
    } catch (firstErr) {
      if (firstErr.response?.status === 401 || firstErr.response?.status === 403) {
        const refreshed = await refreshAccessToken(cookie);
        if (refreshed) {
          return await getMonthlyRekap(refreshed.token, refreshed.cookie, { target });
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

function formatAttendancePreview(draft) {
  const lenBadge = (val) => {
    const len = String(val || '').trim().length;
    return len >= MIN_FIELD_CHARS ? `${len} char` : `⚠️ ${len}/${MIN_FIELD_CHARS} char`;
  };
  const assumption = draft.assumptions
    ? `💡 <i>Catatan: ${escapeHtml(draft.assumptions)}</i>\n\n`
    : '';
  const body =
    `📝 <b>Preview Absensi &amp; Jurnal (${escapeHtml(draft.date)})</b>\n` +
    `${assumption}` +
    `1️⃣ <b>Uraian Aktivitas</b> <i>(${lenBadge(draft.activity_log)})</i>\n` +
    `<pre><code>${escapeHtml(draft.activity_log)}</code></pre>\n\n` +
    `2️⃣ <b>Pembelajaran yang Diperoleh</b> <i>(${lenBadge(draft.lesson_learned)})</i>\n` +
    `<pre><code>${escapeHtml(draft.lesson_learned)}</code></pre>\n\n` +
    `3️⃣ <b>Kendala yang Dialami</b> <i>(${lenBadge(draft.obstacles)})</i>\n` +
    `<pre><code>${escapeHtml(draft.obstacles)}</code></pre>\n\n` +
    `Kirim laporan ini ke portal MagangHub?`;

  const buttons = {
    inline_keyboard: [
      [
        { text: '✅ Kirim ke Portal', callback_data: `abs:send:${draft.date}` },
        { text: '✏️ Revisi', callback_data: `abs:revise:${draft.date}` },
      ],
      [
        { text: '❌ Batal', callback_data: `abs:cancel:${draft.date}` },
        { text: '🌐 Buka Portal', url: 'https://monev.maganghub.kemnaker.go.id/dashboard/riwayat' },
      ],
    ],
  };
  return { body, buttons };
}

async function executeAttendanceSubmit(senderChatId, draft, { latitude, longitude, removeKeyboard = false, submitFn = submitAttendanceWithDailyLog } = {}) {
  const lengthCheck = validateJournalLengths(draft);
  if (!lengthCheck.ok) {
    const detail = lengthCheck.short.map((f) => `${f.label} (${f.len}/${MIN_FIELD_CHARS})`).join(', ');
    await sendTelegram(
      senderChatId,
      `⚠️ <b>Belum bisa dikirim — ada kolom kurang dari ${MIN_FIELD_CHARS} karakter:</b>\n${escapeHtml(detail)}\n\nKlik <b>✏️ Revisi</b> supaya AI memperpanjang paragrafnya.`,
      formatAttendancePreview(draft).buttons
    );
    return;
  }

  await sendTelegram(senderChatId, '⏳ <i>Mengirim absensi &amp; jurnal ke portal MagangHub...</i>', removeKeyboard ? { remove_keyboard: true } : null);
  const res = await submitFn({
    date: draft.date,
    activity_log: draft.activity_log,
    lesson_learned: draft.lesson_learned,
    obstacles: draft.obstacles,
    latitude,
    longitude,
  });

  if (res.ok) {
    clearPendingAttendance();
    if (draft.date === todayWIB()) markPortalDone(draft.date);
    appendJournalHistory(draft.date, draft.memory_note || draft.story);
    const verifyText = res.verified
      ? `✅ <b>Absensi ${escapeHtml(draft.date)} berhasil dikirim &amp; terverifikasi di portal!</b> 🎉\n${escapeHtml(describeAttendance(res.verification, draft.date))}\n\nReminder hari ini resmi berhenti.`
      : `✅ <b>Request kirim absensi ${escapeHtml(draft.date)} diterima portal!</b>\nℹ️ Verifikasi otomatis belum menampilkan record (mungkin delay). Coba cek sebentar lagi dengan <code>/status</code>.`;
    await sendTelegram(senderChatId, verifyText);
    return;
  }

  if (res.reason === 'already_submitted') {
    clearPendingAttendance();
    if (draft.date === todayWIB()) markPortalDone(draft.date);
    await sendTelegram(
      senderChatId,
      `ℹ️ <b>Tidak dikirim ulang — absensi ${escapeHtml(draft.date)} sudah ada di portal.</b>\n${escapeHtml(describeAttendance(res.existing, draft.date))}`
    );
    return;
  }

  if (res.reason === 'location_required') {
    updatePendingAttendance({ mode: 'waiting_location' }, draft.date);
    await sendTelegram(
      senderChatId,
      `📍 <b>Portal mewajibkan lokasi GPS asli untuk absen hadir.</b>\nTap tombol <b>📍 Kirim Lokasi Sekarang</b> di bawah untuk melanjutkan pengiriman draft ${escapeHtml(draft.date)} (atau tap <b>Batal</b>).`,
      {
        keyboard: [
          [{ text: '📍 Kirim Lokasi Sekarang', request_location: true }],
          [{ text: 'Batal' }],
        ],
        resize_keyboard: true,
        one_time_keyboard: true,
      }
    );
    return;
  }

  await sendTelegram(
    senderChatId,
    `❌ <b>Gagal mengirim absensi (${escapeHtml(String(res.status || res.reason || 'error'))}).</b>\n${escapeHtml(res.message || 'Terjadi kesalahan saat menghubungi portal.')}\n\n<i>Draft masih tersimpan 30 menit — lo bisa coba klik kirim lagi setelah masalah teratasi.</i>`,
    formatAttendancePreview(draft).buttons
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
  const location = !isCallback ? message?.location : null;
  const text = ((isCallback ? update.callback_query.data : message?.text) || '').trim();
  const callbackQueryId = update?.callback_query?.id;

  const sender = isCallback ? { chat: message?.chat, from: update.callback_query.from } : message;
  if ((!text && !location) || !isAuthorizedTelegramMessage(sender, ALLOWED_CHAT_ID)) {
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
            { text: '📊 Rekap Periode', callback_data: '/rekap' },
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
        `• <code>/rekap [lalu|nomor]</code> - Statistik kehadiran per periode (tgl 21–20), progress bar & countdown\n` +
        `• <code>/gajian</code> - Tracking kesiapan pengajuan uang saku & blocker mentor\n` +
        `• <code>/absen [cerita]</code> - Susun jurnal naratif bermemori + kirim ke portal setelah konfirmasi\n` +
        `• <code>/memori [catatan]</code> - Lihat atau tambah konteks project untuk jurnal\n` +
        `• <code>/draft [kegiatan]</code> - Generate narasi jurnal formal (3 kolom siap copas)\n` +
        `• <code>/pagi</code> - Briefing pagi (salam, berita Tech/AI &amp; Finance, plus loker)\n` +
        `• <code>/berita</code> - Ringkasan berita Tech, AI &amp; Finance terbaru\n` +
        `• <code>/loker [kata]</code> - Info loker IT anti-duplikat + skor AI (atau <code>/loker saved</code>)\n` +
        `• <code>/profil [catatan]</code> - Lihat atau atur profil skill untuk skor kecocokan loker\n` +
        `• <code>/saved</code> - Lihat daftar loker yang kamu simpan\n` +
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
            { text: '📊 Rekap Periode', callback_data: '/rekap' },
            { text: '💸 Info Gajian', callback_data: '/gajian' },
          ],
          [
            { text: '🌐 Buka Portal MagangHub', url: 'https://monev.maganghub.kemnaker.go.id/dashboard/riwayat' },
          ],
        ],
      };
      await sendTelegram(senderChatId, `📊 <b>Status Absensi MagangHub:</b>\n\n${statusText}`, statusButtons);
    } else if (text.startsWith('/rekap')) {
      const arg = text.replace(/^\/rekap\s*/i, '').trim().toLowerCase();
      let target = 'current';
      if (['lalu', 'prev', 'sebelumnya'].includes(arg)) target = 'previous';
      else if (/^\d+$/.test(arg)) target = parseInt(arg, 10);

      await sendTelegram(senderChatId, '📊 <i>Sedang mengkalkulasi rekapitulasi kehadiran per periode...</i>');
      const rekapText = await handleRekap(target);
      const toggleBtn = target === 'current'
        ? { text: '⬅️ Periode Lalu', callback_data: '/rekap lalu' }
        : { text: '➡️ Periode Aktif', callback_data: '/rekap' };
      const rekapButtons = {
        inline_keyboard: [
          [
            { text: '🔍 Cek Status Hari Ini', callback_data: '/status' },
            { text: '💸 Info Gajian', callback_data: '/gajian' },
          ],
          [
            toggleBtn,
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
            { text: '📊 Rekap Periode', callback_data: '/rekap' },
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
    } else if (location) {
      const pending = getPendingAttendance(todayWIB());
      if (!pending || pending.mode !== 'waiting_location') {
        await sendTelegram(senderChatId, 'ℹ️ Tidak ada draft absensi yang sedang menunggu lokasi. Gunakan <code>/absen [cerita]</code> untuk mulai.', { remove_keyboard: true });
      } else if (Number.isFinite(location.latitude) && Number.isFinite(location.longitude)) {
        await executeAttendanceSubmit(senderChatId, pending, {
          latitude: location.latitude,
          longitude: location.longitude,
          removeKeyboard: true,
        });
      } else {
        await sendTelegram(senderChatId, '⚠️ Koordinat lokasi tidak terbaca. Coba kirim ulang lewat tombol lokasi.');
      }
    } else if (isCallback && /^abs:(send|revise|cancel):(\d{4}-\d{2}-\d{2})$/.test(text)) {
      const [, action, targetDate] = /^abs:(send|revise|cancel):(\d{4}-\d{2}-\d{2})$/.exec(text);
      const pending = getPendingAttendance(targetDate);
      if (targetDate !== todayWIB()) {
        await sendTelegram(senderChatId, 'Draft itu untuk hari lain. Gunakan <code>/absen [cerita]</code> untuk hari ini.');
      } else if (!pending) {
        await sendTelegram(senderChatId, 'ℹ️ Draft absensi sudah kedaluwarsa atau sudah dibatalkan. Kirim <code>/absen [cerita]</code> lagi ya.');
      } else if (action === 'cancel') {
        clearPendingAttendance();
        await sendTelegram(senderChatId, '🗑️ Draft absensi dibatalkan. Tidak ada data yang dikirim ke portal.', { remove_keyboard: true });
      } else if (action === 'revise') {
        updatePendingAttendance({ mode: 'waiting_revision' }, targetDate);
        await sendTelegram(senderChatId, '✏️ Kirim catatan revisimu sekarang (mis. <i>"yang dimaksud WAF bukan WAP"</i> atau <i>"tambahkan koordinasi dengan mentor"</i>).\nKetik <code>batal</code> untuk membatalkan.');
      } else {
        await executeAttendanceSubmit(senderChatId, pending);
      }
    } else if (text.startsWith('/absen')) {
      const story = text.replace(/^\/absen\s*/i, '').trim();
      if (!story) {
        await sendTelegram(
          senderChatId,
          '📝 <b>Format absen otomatis:</b>\nKetik: <code>/absen [cerita kegiatan hari ini]</code>\n\nContoh:\n<code>/absen tadi pagi rapat evaluasi anggaran, lanjut benerin issue WAF di halaman konten</code>'
        );
      } else {
        const date = todayWIB();
        const current = await readAttendance(date);
        if (current.kind === 'record') {
          markPortalDone(date);
          await sendTelegram(
            senderChatId,
            `ℹ️ <b>Absensi ${escapeHtml(date)} sudah tercatat di portal.</b>\n${escapeHtml(describeAttendance(current, date))}`
          );
        } else {
          await sendTelegram(senderChatId, '✍️ <i>Menyusun draft absensi &amp; jurnal naratif dari ceritamu...</i>');
          const memory = loadJournalMemory();
          const generated = await generateNarrativeJournal(story, { memory, date });
          const pending = savePendingAttendance({ date, story, ...generated, mode: 'confirm' });
          const preview = formatAttendancePreview(pending);
          await sendTelegram(senderChatId, preview.body, preview.buttons);
        }
      }
    } else if (text.startsWith('/memori')) {
      const note = text.replace(/^\/memori\s*/i, '').trim();
      if (!note) {
        const mem = loadJournalMemory();
        await sendTelegram(
          senderChatId,
          mem
            ? `🧠 <b>Memori Konteks Magang:</b>\n<pre><code>${escapeHtml(mem)}</code></pre>\n\n<i>Tambah catatan: <code>/memori [catatan baru]</code></i>`
            : '🧠 Memori konteks masih kosong.\n\nTambah konteks project/istilah dengan: <code>/memori [catatan]</code>\nContoh: <code>/memori mengerjakan Website Diklat; istilah wap biasanya maksudnya WAF</code>'
        );
      } else {
        addJournalMemoryNote(note);
        await sendTelegram(senderChatId, `✅ Catatan ditambahkan ke memori magang:\n<i>${escapeHtml(note)}</i>`);
      }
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
    } else if (isCallback && /^job:(save|skip|unsave):([a-f0-9]{8})$/.test(text)) {
      const [, action, id] = /^job:(save|skip|unsave):([a-f0-9]{8})$/.exec(text);
      if (action === 'save') {
        const res = saveJobById(id);
        await sendTelegram(
          senderChatId,
          !res.ok
            ? 'ℹ️ Loker itu sudah tidak ada di daftar terbaru.'
            : res.alreadySaved
              ? `⭐ <b>${escapeHtml(res.job.title)}</b> sudah ada di <code>/saved</code>.`
              : `⭐ Disimpan ke <code>/saved</code>: <b>${escapeHtml(res.job.title)}</b>${res.job.company ? ` — ${escapeHtml(res.job.company)}` : ''}`
        );
      } else if (action === 'skip') {
        const res = skipJobById(id);
        await sendTelegram(
          senderChatId,
          res.ok
            ? `⏭ Di-skip (tidak akan ditampilkan lagi): <b>${escapeHtml(res.job.title)}</b>`
            : 'ℹ️ Loker itu sudah tidak ada di daftar terbaru.'
        );
      } else {
        const res = unsaveJobById(id);
        await sendTelegram(
          senderChatId,
          res.ok
            ? `🗑 Dihapus dari <code>/saved</code>: <b>${escapeHtml(res.job.title)}</b>`
            : 'ℹ️ Loker itu sudah tidak ada di <code>/saved</code>.'
        );
      }
    } else if (text.startsWith('/profil')) {
      const profileText = text.replace(/^\/profil\s*/i, '').trim();
      if (!profileText) {
        const current = loadJobProfile();
        await sendTelegram(
          senderChatId,
          current
            ? `🎯 <b>Profil Pencarian Kerja:</b>\n<pre><code>${escapeHtml(current)}</code></pre>\n\n<i>Perbarui dengan <code>/profil [stack, pengalaman, target level]</code></i>`
            : '🎯 Profil pencarian kerja belum diisi.\n\nIsi sekali agar AI bisa memberi skor kecocokan 0–100 pada loker:\n<code>/profil Backend/Fullstack Junior-Mid. Stack: Go, Node.js, Laravel, PostgreSQL, Docker, AWS. Prefer remote atau Jakarta.</code>'
        );
      } else {
        saveJobProfile(profileText);
        await sendTelegram(senderChatId, '✅ Profil pencarian kerja berhasil disimpan! Berikutnya <code>/loker</code> dan <code>/pagi</code> akan menghitung skor kecocokan AI berdasarkan profil ini.');
      }
    } else if (text === '/saved' || /^\/loker\s+saved$/i.test(text)) {
      const saved = getSavedJobs();
      if (saved.length === 0) {
        await sendTelegram(senderChatId, '📭 Belum ada loker tersimpan. Ketik <code>/loker</code> lalu klik tombol <b>⭐ #1</b> untuk menyimpan.');
      } else {
        const lines = saved.slice(0, 8).map((job, idx) => {
          const score = job.score !== null && job.score !== undefined ? ` <b>${job.score}%</b>` : '';
          const company = job.company ? ` — ${escapeHtml(job.company)}` : '';
          return `${idx + 1}. <b>[${escapeHtml(job.roleTag || 'IT')}]</b>${score} <a href="${escapeHtml(job.url)}">${escapeHtml(job.title)}</a>${company}`;
        });
        await sendTelegram(
          senderChatId,
          `⭐ <b>Loker Tersimpan (${saved.length}):</b>\n${lines.join('\n')}`,
          buildSavedActionButtons(saved),
          { disableWebPagePreview: true }
        );
      }
    } else if (text.startsWith('/pagi')) {
      await sendTelegram(senderChatId, '🌅 <i>Menyusun briefing pagi (berita Tech/AI, Finance &amp; loker)...</i>');
      const gajianInfo = getGajianCycleInfo();
      const daysUntilGajian = calculateDaysRemaining(gajianInfo.targetOpensAt);
      const { claim, status: claimStatus } = await getActivePaymentClaim(gajianInfo.checkClaimPeriodStart);
      const greeting = await generateMorningMotivation(daysUntilGajian, gajianInfo.targetDateFormatted, {
        gajianInfo,
        claim,
        claimStatus,
      });
      const payload = await buildMorningDigestPayload({ trackState: true });
      await sendTelegram(
        senderChatId,
        payload.text ? `${greeting}\n\n${payload.text}` : greeting,
        payload.replyMarkup,
        { disableWebPagePreview: true }
      );
    } else if (text.startsWith('/berita')) {
      await sendTelegram(senderChatId, '📰 <i>Mengambil berita Tech, AI &amp; Finance terbaru...</i>');
      const payload = await buildMorningDigestPayload({ includeNews: true, includeJobs: false, newsLimit: 6, trackState: false });
      await sendTelegram(
        senderChatId,
        payload.text || '⚠️ Berita belum bisa diambil dari feed saat ini. Coba lagi nanti.',
        null,
        { disableWebPagePreview: true }
      );
    } else if (text.startsWith('/loker')) {
      const keyword = text.replace(/^\/loker\s*/i, '').trim();
      await sendTelegram(
        senderChatId,
        keyword
          ? `💼 <i>Mencari loker IT dengan filter "<b>${escapeHtml(keyword)}</b>"...</i>`
          : '💼 <i>Mencari loker IT terbaru yang belum pernah ditampilkan...</i>'
      );
      const payload = await buildMorningDigestPayload({
        includeNews: false,
        includeJobs: true,
        jobLimit: 6,
        keyword,
        trackState: true,
      });
      await sendTelegram(
        senderChatId,
        payload.text || (keyword
          ? `ℹ️ Belum ada loker cocok dengan filter "<b>${escapeHtml(keyword)}</b>". Coba kata kunci lain atau <code>/saved</code>.`
          : 'ℹ️ Belum ada loker baru yang belum pernah dikirim. Coba <code>/loker [keyword]</code> untuk cari spesifik atau <code>/saved</code>.'),
        payload.replyMarkup,
        { disableWebPagePreview: true }
      );
    } else if (!isCallback && !text.startsWith('/') && getPendingAttendance(todayWIB())?.mode === 'waiting_revision') {
      const date = todayWIB();
      const pending = getPendingAttendance(date);
      if (/^batal$/i.test(text)) {
        clearPendingAttendance();
        await sendTelegram(senderChatId, '🗑️ Draft &amp; revisi dibatalkan. Tidak ada data yang dikirim ke portal.');
      } else {
        await sendTelegram(senderChatId, '✍️ <i>Merevisi draft sesuai catatanmu...</i>');
        const memory = loadJournalMemory();
        const revised = await generateNarrativeJournal(pending.story, {
          memory,
          previousDraft: pending,
          revisionNote: text,
          date,
        });
        const nextPending = savePendingAttendance({ ...pending, ...revised, mode: 'confirm' });
        const preview = formatAttendancePreview(nextPending);
        await sendTelegram(senderChatId, preview.body, preview.buttons);
      }
    } else if (!isCallback && !text.startsWith('/') && getPendingAttendance(todayWIB())?.mode === 'waiting_location' && /^batal$/i.test(text)) {
      clearPendingAttendance();
      await sendTelegram(senderChatId, '🗑️ Pengiriman absensi dibatalkan. Tidak ada data yang dikirim ke portal.', { remove_keyboard: true });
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

