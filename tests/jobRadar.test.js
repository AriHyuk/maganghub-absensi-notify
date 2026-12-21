import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  makeJobId,
  loadJobProfile,
  saveJobProfile,
  loadJobsState,
  recordShownJobs,
  saveJobById,
  skipJobById,
  unsaveJobById,
  getSavedJobs,
  buildJobActionButtons,
  buildSavedActionButtons,
} from '../jobStore.js';
import { filterAndPickJobs, buildMorningDigestPayload } from '../morningDigest.js';

function withTmp(fn) {
  return async () => {
    const orig = process.cwd();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-radar-test-'));
    try {
      process.chdir(dir);
      await fn(dir);
    } finally {
      process.chdir(orig);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('jobStore tracks profile, seen, saved, skipped and keeps Telegram callback_data within 64 bytes', withTmp(async () => {
  assert.equal(loadJobProfile(), '');
  saveJobProfile('Backend Go & Node.js, PostgreSQL, Docker, AWS');
  assert.match(loadJobProfile(), /Backend Go/);

  const job = {
    title: 'Backend Engineer (Go)',
    company: 'Acme Corp',
    url: 'https://example.com/very/long/path/job-posting-backend-engineer-go-remote?utm_source=api&ref=123456',
    roleTag: 'Backend',
    score: 92,
  };
  const id = makeJobId(job);
  assert.equal(id.length, 8);

  recordShownJobs([{ ...job, id }]);
  assert.ok(loadJobsState().seen.includes(id));

  const buttons = buildJobActionButtons([{ ...job, id }]);
  for (const row of buttons.inline_keyboard) {
    for (const btn of row) {
      assert.ok(Buffer.byteLength(btn.callback_data, 'utf8') <= 64);
    }
  }

  const saved = saveJobById(id);
  assert.equal(saved.ok, true);
  assert.equal(saved.alreadySaved, false);
  assert.equal(saveJobById(id).alreadySaved, true);
  assert.equal(getSavedJobs().length, 1);

  const savedButtons = buildSavedActionButtons(getSavedJobs());
  assert.ok(Buffer.byteLength(savedButtons.inline_keyboard[0][0].callback_data, 'utf8') <= 64);

  assert.equal(unsaveJobById(id).ok, true);
  assert.equal(getSavedJobs().length, 0);

  saveJobById(id);
  assert.equal(skipJobById(id).ok, true);
  assert.ok(loadJobsState().skipped.includes(id));
  assert.equal(getSavedJobs().length, 0);
}));

test('filterAndPickJobs hides seen jobs by default and filters by keyword', () => {
  const jobs = [
    { title: 'Backend Node.js Developer', company: 'A', url: 'https://a.test/1', tags: 'node api', publishedAt: 10 },
    { title: 'Frontend React Developer', company: 'B', url: 'https://a.test/2', tags: 'react ui', publishedAt: 9 },
  ];
  const nodeId = makeJobId(jobs[0]);
  const reactId = makeJobId(jobs[1]);

  const unseenOnly = filterAndPickJobs(jobs, 5, { excludeIds: new Set([nodeId]) });
  assert.equal(unseenOnly.length, 1);
  assert.equal(unseenOnly[0].id, reactId);

  const keywordMatch = filterAndPickJobs(jobs, 5, { keyword: 'node', excludeIds: new Set([nodeId]) });
  assert.equal(keywordMatch.length, 1);
  assert.equal(keywordMatch[0].id, nodeId);

  const skippedMatch = filterAndPickJobs(jobs, 5, { keyword: 'node', skippedIds: new Set([nodeId]) });
  assert.equal(skippedMatch.length, 0);
});

test('buildMorningDigestPayload scores by profile, sorts descending, deduplicates across runs, and builds buttons', withTmp(async () => {
  saveJobProfile('Backend Node.js & Go');
  const mockGet = async (url) => {
    if (url.includes('remotive.com/api/remote-jobs?category=software-dev')) {
      return {
        data: {
          jobs: [
            { title: 'Frontend Engineer', company_name: 'UI Co', url: 'https://jobs.test/fe', publication_date: '2026-12-21T07:00:00Z' },
            { title: 'Backend Node.js Engineer', company_name: 'API Co', url: 'https://jobs.test/be', publication_date: '2026-12-21T06:00:00Z' },
          ],
        },
      };
    }
    throw new Error('skip');
  };

  const first = await buildMorningDigestPayload({
    includeNews: false,
    includeJobs: true,
    trackState: true,
    httpGet: mockGet,
    summarizeFn: async (prompt) => {
      const beIsFirst = /J1:.*Backend Node\.js Engineer/.test(prompt);
      return JSON.stringify({
        news: [],
        jobs: [
          { id: beIsFirst ? 'J1' : 'J2', score: 92, note: 'Cocok Node.js backend' },
          { id: beIsFirst ? 'J2' : 'J1', score: 45, note: 'Fokus frontend React' },
        ],
      });
    },
  });

  assert.equal(first.jobs.length, 2);
  assert.equal(first.jobs[0].title, 'Backend Node.js Engineer');
  assert.equal(first.jobs[0].score, 92);
  assert.match(first.text, /1\. <b>\[Backend\]<\/b> <b>92%<\/b>/);
  assert.ok(first.replyMarkup.inline_keyboard[0][0].callback_data.endsWith(first.jobs[0].id));

  const second = await buildMorningDigestPayload({
    includeNews: false,
    includeJobs: true,
    trackState: true,
    httpGet: mockGet,
    summarizeFn: async () => '',
  });
  assert.equal(second.jobs.length, 0);
  assert.equal(second.text, '');
}));
