import fs from 'node:fs';
import path from 'node:path';
import { todayWIB, describeAttendance } from './attendance.js';

const REPEAT_INTERVAL_MS = 5 * 60_000;
const SNOOZE_INTERVAL_MS = 30 * 60_000;
const storePath = () => path.resolve('.reminders.json');

export function dayState(date) {
  try {
    const saved = JSON.parse(fs.readFileSync(storePath(), 'utf8'));
    if (saved.date === date) return saved;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return { date };
}

function update(date, patch) {
  const file = storePath();
  const next = { ...dayState(date), ...patch };
  fs.writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
  return next;
}

export function canRemind(state, now) {
  const date = todayWIB(now);
  const day = new Date(date + 'T00:00:00Z').getUTCDay();
  const opens = Date.parse(date + 'T15:00:00+07:00');
  return day >= 1 && day <= 5 && +now >= opens && +now < opens + 3 * 3600_000
    && !state.confirmed && !state.portalDone && +now >= (state.nextAt || 0);
}

export function reminderButtons(date) {
  return { inline_keyboard: [
    [{ text: 'Udah absen', callback_data: 'rem:done:' + date },
     { text: 'Ingetin 30 menit lagi', callback_data: 'rem:later:' + date }],
    [{ text: 'Buka portal', url: 'https://monev.maganghub.kemnaker.go.id/dashboard/riwayat' }],
  ] };
}

export function reminderAction(action, date, now = new Date(), { portalResult } = {}) {
  if (date !== todayWIB(now)) return 'Reminder itu untuk hari lain. Ketik /status untuk hari ini.';
  const state = dayState(date);

  if (action === 'done') {
    if (portalResult?.kind === 'record') {
      update(date, { confirmed: true, portalDone: true });
      return `✅ <b>Mantap! Absensimu sudah tercatat di portal.</b>\n${describeAttendance(portalResult, date)}\n\nReminder hari ini resmi berhenti. 🎉`;
    }
    if (state.portalDone) {
      return '✅ Absensimu hari ini sudah tercatat di portal. Reminder hari ini sudah selesai.';
    }
    if (state.confirmed) {
      if (portalResult?.kind === 'missing') {
        return `ℹ️ Kamu sudah konfirmasi absen hari ini, tapi portal belum menampilkan catatan untuk ${date}. Ketik <code>/status</code> untuk cek ulang nanti.`;
      }
      if (portalResult?.kind === 'unknown') {
        return `ℹ️ Kamu sudah konfirmasi absen hari ini (portal belum bisa dicek: ${describeAttendance(portalResult, date)}).`;
      }
      return 'ℹ️ Kamu sudah konfirmasi absen hari ini. Ketik <code>/status</code> untuk cek portal.';
    }
    update(date, { confirmed: true });
    if (portalResult?.kind === 'missing') {
      return `📝 <b>Konfirmasimu dicatat &amp; reminder hari ini berhenti.</b>\n⚠️ Aku udah cek portal, tapi catatan absensi untuk ${date} masih belum muncul — pastikan sudah tersimpan ya (cek ulang via <code>/status</code>).`;
    }
    if (portalResult?.kind === 'unknown') {
      return `📝 <b>Konfirmasimu dicatat &amp; reminder hari ini berhenti.</b>\nℹ️ ${describeAttendance(portalResult, date)}`;
    }
    return 'Oke, aku catat konfirmasimu. Reminder hari ini berhenti.';
  }

  if (state.portalDone) return '✅ Absensimu hari ini sudah tercatat di portal. Reminder hari ini sudah berhenti.';
  if (state.confirmed) return 'ℹ️ Kamu sudah konfirmasi absen hari ini. Reminder hari ini sudah berhenti.';

  const nextAt = +now + SNOOZE_INTERVAL_MS;
  update(date, { nextAt });
  return canRemind({}, new Date(nextAt)) ? 'Siap. Aku cek portal lagi dalam 30 menit.' : 'Siap. Reminder berikutnya di luar jam pengingat hari ini.';
}

export function markPortalDone(date) {
  return update(date, { confirmed: true, portalDone: true });
}

export async function processReminder(date, result, send, now = new Date()) {
  if (todayWIB(now) !== date) return;
  if (result.kind === 'record' && result.status === 'PRESENT' && ['SUBMITTED', 'APPROVED'].includes(result.approval)) {
    if (!dayState(date).portalDone) update(date, { portalDone: true });
    return;
  }
  const state = dayState(date);
  if (!canRemind(state, now) || result.kind === 'record') return;
  if (result.kind === 'unknown') {
    if (!state.warned) {
      update(date, { warned: true });
      try { await send('Aku belum bisa cek absensi di portal hari ini. Kalau sudah absen, kamu bisa konfirmasi di sini.', reminderButtons(date)); }
      catch (error) { update(date, { warned: false, nextAt: +now + REPEAT_INTERVAL_MS }); throw error; }
    }
    return;
  }
  update(date, { nextAt: +now + REPEAT_INTERVAL_MS });
  await send('Belum ada catatan absensimu di portal untuk ' + date + '. Sudah sempat isi? (Aku ingatkan lagi 5 menit kalau belum)', reminderButtons(date));
}
