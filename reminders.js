import fs from 'node:fs';
import path from 'node:path';
import { todayWIB } from './attendance.js';

const interval = 30 * 60_000;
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

export function reminderAction(action, date, now = new Date()) {
  if (date !== todayWIB(now)) return 'Reminder itu untuk hari lain. Ketik /status untuk hari ini.';
  const state = dayState(date);
  if (state.confirmed || state.portalDone) return 'Reminder hari ini sudah berhenti.';
  if (action === 'done') {
    update(date, { confirmed: true });
    return 'Oke, aku catat konfirmasimu. Reminder hari ini berhenti.';
  }
  const nextAt = +now + interval;
  update(date, { nextAt });
  return canRemind({}, new Date(nextAt)) ? 'Siap. Aku cek portal lagi dalam 30 menit.' : 'Siap. Reminder berikutnya di luar jam pengingat hari ini.';
}

export async function processReminder(date, result, send, now = new Date()) {
  if (todayWIB(now) !== date) return;
  if (result.kind === 'record' && result.status === 'PRESENT' && ['SUBMITTED','APPROVED'].includes(result.approval)) {
    if (!dayState(date).portalDone) update(date, { portalDone: true });
    return;
  }
  const state = dayState(date);
  if (!canRemind(state, now) || result.kind === 'record') return;
  if (result.kind === 'unknown') {
    if (!state.warned) {
      update(date, { warned: true });
      try { await send('Aku belum bisa cek absensi di portal hari ini. Kalau sudah absen, kamu bisa konfirmasi di sini.', reminderButtons(date)); }
      catch (error) { update(date, { warned: false, nextAt: +now + interval }); throw error; }
    }
    return;
  }
  update(date, { nextAt: +now + interval });
  await send('Belum ada catatan absensimu di portal untuk ' + date + '. Sudah sempat isi?', reminderButtons(date));
}
