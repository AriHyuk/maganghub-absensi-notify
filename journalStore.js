import fs from 'node:fs';
import path from 'node:path';

export const MIN_FIELD_CHARS = 100;
const PENDING_TTL_MS = 30 * 60_000;
const MAX_HISTORY_ENTRIES = 10;
const MAX_MEMORY_PROMPT_CHARS = 2500;

const memoryPath = () => path.resolve('journal-memory.md');
const pendingPath = () => path.resolve('.pending-attendance.json');

const INITIAL_MEMORY = `# Konteks Magang\n\n## Riwayat Ringkas\n`;

function atomicWrite(filePath, content) {
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, content, { mode: 0o600, encoding: 'utf8' });
  fs.renameSync(tmp, filePath);
}

export function loadJournalMemory() {
  try {
    const content = fs.readFileSync(memoryPath(), 'utf8').trim();
    return content.length > MAX_MEMORY_PROMPT_CHARS
      ? content.slice(content.length - MAX_MEMORY_PROMPT_CHARS)
      : content;
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
}

export function addJournalMemoryNote(note) {
  const clean = String(note || '').replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  let current = INITIAL_MEMORY;
  try {
    current = fs.readFileSync(memoryPath(), 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const marker = '## Riwayat Ringkas';
  const bullet = `- ${clean}`;
  let next;
  if (current.includes(marker)) {
    const [head, tail] = current.split(marker);
    next = `${head.trimEnd()}\n${bullet}\n\n${marker}${tail}`;
  } else {
    next = `${current.trimEnd()}\n${bullet}\n`;
  }
  atomicWrite(memoryPath(), next.trimEnd() + '\n');
  return true;
}

export function appendJournalHistory(date, summary) {
  const clean = String(summary || '').replace(/\s+/g, ' ').trim().slice(0, 220);
  if (!date || !clean) return false;
  let current = INITIAL_MEMORY;
  try {
    current = fs.readFileSync(memoryPath(), 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const marker = '## Riwayat Ringkas';
  if (!current.includes(marker)) {
    current = `${current.trimEnd()}\n\n${marker}\n`;
  }
  const idx = current.indexOf(marker);
  const head = current.slice(0, idx + marker.length);
  const existing = current
    .slice(idx + marker.length)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- ') && !l.startsWith(`- ${date}:`));
  existing.push(`- ${date}: ${clean}`);
  const capped = existing.slice(-MAX_HISTORY_ENTRIES);
  atomicWrite(memoryPath(), `${head}\n${capped.join('\n')}\n`);
  return true;
}

export function validateJournalLengths(draft = {}) {
  const fields = [
    ['activity_log', 'Uraian Aktivitas'],
    ['lesson_learned', 'Pembelajaran yang Diperoleh'],
    ['obstacles', 'Kendala yang Dialami'],
  ];
  const short = [];
  for (const [key, label] of fields) {
    const len = String(draft[key] || '').trim().length;
    if (len < MIN_FIELD_CHARS) short.push({ key, label, len });
  }
  return { ok: short.length === 0, short };
}

export function getPendingAttendance(expectedDate = null, now = Date.now()) {
  try {
    const saved = JSON.parse(fs.readFileSync(pendingPath(), 'utf8'));
    if (!saved || !saved.date || Number(saved.expiresAt || 0) <= now) {
      clearPendingAttendance();
      return null;
    }
    if (expectedDate && saved.date !== expectedDate) return null;
    return saved;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    return null;
  }
}

export function savePendingAttendance(draft, now = Date.now()) {
  const next = {
    ...draft,
    mode: draft.mode || 'confirm',
    createdAt: draft.createdAt || now,
    expiresAt: now + PENDING_TTL_MS,
  };
  atomicWrite(pendingPath(), JSON.stringify(next, null, 2));
  return next;
}

export function updatePendingAttendance(patch, expectedDate = null, now = Date.now()) {
  const current = getPendingAttendance(expectedDate, now);
  if (!current) return null;
  return savePendingAttendance({ ...current, ...patch }, now);
}

export function clearPendingAttendance() {
  try {
    fs.unlinkSync(pendingPath());
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}
