import axios from 'axios';
import { getSession, refreshAccessToken } from './sessionStore.js';

const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function todayWIB(now = new Date()) {
  return dateFormat.format(now);
}

export function attendanceResult(data, date, participant) {
  if (!Array.isArray(data?.data) || data.data.some(item => !item || typeof item.date !== 'string')) {
    return { kind: 'unknown' };
  }
  const record = data.data.find(item => item.date === date && item.participant_id === participant);
  if (!record) {
    if (data.data.some(item => item.participant_id !== participant) || Number(data.total) > data.data.length) return { kind: 'unknown' };
    return { kind: 'missing' };
  }
  return { kind: 'record', status: record.status, approval: record.approval_status,
    createdAt: record.created_at, reviewedAt: record.reviewed_at };
}

async function fetchAttendancePage({ token, cookie, date, participant }) {
  return axios.get('https://monev-api.maganghub.kemnaker.go.id/api/v1/attendances', {
    params: { participant_id: participant, start_date: date, end_date: date },
    headers: {
      Authorization: token.startsWith('Bearer ') ? token : 'Bearer ' + token,
      ...(cookie ? { Cookie: cookie } : {}),
      Origin: 'https://monev.maganghub.kemnaker.go.id',
      Referer: 'https://monev.maganghub.kemnaker.go.id/',
    },
    timeout: 15000,
  });
}

export function normalizeJwt(raw) {
  const token = String(raw || '').trim().replace(/^Bearer\s+/i, '').trim();
  return /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) ? token : null;
}

export async function verifyAccessToken(rawToken, date = todayWIB()) {
  const token = normalizeJwt(rawToken);
  if (!token) return { valid: false, reason: 'format' };
  const participant = process.env.PARTICIPANT_ID;
  if (!participant) return { valid: null, token, message: 'PARTICIPANT_ID belum diset' };
  try {
    await fetchAttendancePage({ token, cookie: null, date, participant });
    return { valid: true, token };
  } catch (error) {
    const status = error.response?.status;
    const message = error.response?.data?.message || error.message;
    if ([401, 403].includes(status)) return { valid: false, reason: 'auth', status, message };
    return { valid: null, token, status, message };
  }
}

export async function readAttendance(date = todayWIB()) {
  const participant = process.env.PARTICIPANT_ID;
  try {
    const session = await getSession();
    if (!participant || !session.token) return { kind: 'unknown', auth: true };
    try {
      return attendanceResult((await fetchAttendancePage({ ...session, date, participant })).data, date, participant);
    } catch (error) {
      if (![401, 403].includes(error.response?.status)) throw error;
      const renewed = await refreshAccessToken(session.cookie);
      if (!renewed) return { kind: 'unknown', auth: true };
      return attendanceResult((await fetchAttendancePage({ ...renewed, date, participant })).data, date, participant);
    }
  } catch (error) {
    return { kind: 'unknown', auth: [401, 403].includes(error.response?.status) };
  }
}

export function describeAttendance(result, date) {
  if (result.kind === 'unknown') return result.auth ? 'Aku belum bisa cek portal. Sesi perlu diperbarui.' : 'Aku belum bisa cek portal sekarang. Coba lagi nanti.';
  if (result.kind === 'missing') return 'Portal belum menampilkan catatan absensi untuk ' + date + '.';
  const time = new Date(result.createdAt);
  const stamp = Number.isFinite(time.getTime()) ? ' pukul ' + time.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' }) + ' WIB' : '';
  const labels = { SUBMITTED: 'terkirim', APPROVED: 'disetujui', REJECTED: 'ditolak' };
  const status = String(result.status || '').replace(/[^A-Z_]/g, '');
  return 'Portal mencatat absensimu untuk ' + date + stamp + '. Kehadiran: ' + status + '. Status pengajuan: ' + (labels[result.approval] || 'menunggu pembaruan') + '.';
}
