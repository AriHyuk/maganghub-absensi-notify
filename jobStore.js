import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_SEEN = 300;
const MAX_SKIPPED = 300;
const MAX_SAVED = 50;
const MAX_CATALOG = 100;
const MAX_PROFILE_CHARS = 2500;

const profilePath = () => path.resolve('job-profile.md');
const statePath = () => path.resolve('.jobs-state.json');

function atomicWrite(filePath, content) {
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, content, { mode: 0o600, encoding: 'utf8' });
  fs.renameSync(tmp, filePath);
}

export function makeJobId(job = {}) {
  const basis = String(job.url || `${job.title || ''}|${job.company || ''}`).trim().toLowerCase();
  return crypto.createHash('sha1').update(basis).digest('hex').slice(0, 8);
}

export function loadJobProfile() {
  try {
    const content = fs.readFileSync(profilePath(), 'utf8').trim();
    return content.slice(0, MAX_PROFILE_CHARS);
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
}

export function saveJobProfile(text) {
  const clean = String(text || '').trim().slice(0, MAX_PROFILE_CHARS);
  if (!clean) return false;
  atomicWrite(profilePath(), clean + '\n');
  return true;
}

function emptyState() {
  return { seen: [], skipped: [], saved: [], catalog: {} };
}

export function loadJobsState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath(), 'utf8'));
    return {
      seen: Array.isArray(parsed.seen) ? parsed.seen : [],
      skipped: Array.isArray(parsed.skipped) ? parsed.skipped : [],
      saved: Array.isArray(parsed.saved) ? parsed.saved : [],
      catalog: parsed.catalog && typeof parsed.catalog === 'object' ? parsed.catalog : {},
    };
  } catch (err) {
    if (err.code === 'ENOENT') return emptyState();
    return emptyState();
  }
}

function persistState(state) {
  const catalogEntries = Object.entries(state.catalog).slice(-MAX_CATALOG);
  const next = {
    seen: [...new Set(state.seen)].slice(-MAX_SEEN),
    skipped: [...new Set(state.skipped)].slice(-MAX_SKIPPED),
    saved: state.saved.slice(-MAX_SAVED),
    catalog: Object.fromEntries(catalogEntries),
  };
  atomicWrite(statePath(), JSON.stringify(next, null, 2));
  return next;
}

export function recordShownJobs(jobs = []) {
  if (!Array.isArray(jobs) || jobs.length === 0) return;
  const state = loadJobsState();
  for (const job of jobs) {
    const id = job.id || makeJobId(job);
    state.seen.push(id);
    state.catalog[id] = {
      id,
      title: job.title,
      company: job.company || '',
      url: job.url,
      roleTag: job.roleTag || '',
      location: job.location || 'Remote',
      score: Number.isFinite(job.score) ? job.score : null,
      note: job.note || '',
    };
  }
  persistState(state);
}

export function saveJobById(id) {
  const state = loadJobsState();
  const job = state.catalog[id];
  if (!job) return { ok: false, reason: 'not_found' };
  const exists = state.saved.some((j) => j.id === id);
  if (exists) return { ok: true, alreadySaved: true, job };
  state.saved.push({ ...job, savedAt: new Date().toISOString() });
  state.skipped = state.skipped.filter((x) => x !== id);
  persistState(state);
  return { ok: true, alreadySaved: false, job };
}

export function skipJobById(id) {
  const state = loadJobsState();
  const job = state.catalog[id];
  if (!job) return { ok: false, reason: 'not_found' };
  state.skipped.push(id);
  state.saved = state.saved.filter((j) => j.id !== id);
  persistState(state);
  return { ok: true, job };
}

export function unsaveJobById(id) {
  const state = loadJobsState();
  const target = state.saved.find((j) => j.id === id);
  if (!target) return { ok: false, reason: 'not_found' };
  state.saved = state.saved.filter((j) => j.id !== id);
  persistState(state);
  return { ok: true, job: target };
}

export function getSavedJobs() {
  return [...loadJobsState().saved].reverse();
}

export function buildJobActionButtons(jobs = []) {
  if (!Array.isArray(jobs) || jobs.length === 0) return null;
  const rows = [];
  const slice = jobs.slice(0, 6);
  for (let i = 0; i < slice.length; i += 2) {
    const row = [];
    for (let j = i; j < Math.min(i + 2, slice.length); j++) {
      const id = slice[j].id || makeJobId(slice[j]);
      row.push(
        { text: `⭐ #${j + 1}`, callback_data: `job:save:${id}` },
        { text: `⏭ #${j + 1}`, callback_data: `job:skip:${id}` }
      );
    }
    rows.push(row);
  }
  return { inline_keyboard: rows };
}

export function buildSavedActionButtons(savedJobs = []) {
  if (!Array.isArray(savedJobs) || savedJobs.length === 0) return null;
  const rows = [];
  const slice = savedJobs.slice(0, 8);
  for (let i = 0; i < slice.length; i += 2) {
    rows.push(
      slice.slice(i, i + 2).map((job, offset) => ({
        text: `🗑 Hapus #${i + offset + 1}`,
        callback_data: `job:unsave:${job.id}`,
      }))
    );
  }
  return { inline_keyboard: rows };
}
