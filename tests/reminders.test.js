import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import axios from 'axios';
import { attendanceResult, todayWIB, describeAttendance, normalizeJwt, verifyAccessToken } from '../attendance.js';
import { dayState, processReminder, reminderAction } from '../reminders.js';
import { simpleIntent, hermesIntent, hermesReply, handleReminderMessage } from '../reminderChat.js';

const date = '2026-12-09';
const at = time => new Date(date + 'T' + time + ':00+07:00');
const missing = { kind: 'missing' };
const unknown = { kind: 'unknown' };

test('validates the date, participant and response before calling attendance missing', () => {
  const record = { participant_id: 'p', date, status: 'PRESENT', approval_status: 'SUBMITTED' };
  for (const data of [null, {}, {data:[null]}, {data:[{...record, participant_id:'other'}]}, {data:[], total:2}]) {
    assert.equal(attendanceResult(data,date,'p').kind,'unknown');
  }
  assert.deepEqual(attendanceResult({data:[],total:0},date,'p'),missing);
  assert.equal(attendanceResult({data:[record]},date,'p').approval,'SUBMITTED');
  assert.match(describeAttendance(unknown,date),/belum bisa cek/);
});

function isolatedDay(fn) {
  return async () => {
    const original = process.cwd();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'reminder-test-'));
    try { process.chdir(dir); await fn(); }
    finally { process.chdir(original); fs.rmSync(dir, { recursive:true, force:true }); }
  };
}

test('workday, 5-minute follow-ups, 30-minute persisted snooze, confirmation and stale buttons', isolatedDay(async () => {
  const messages = [];
  const send = async (...args) => messages.push(args);
  for (const time of ['14:59','15:00','15:04','15:05']) await processReminder(date,missing,send,at(time));
  assert.equal(messages.length,2);
  reminderAction('later',date,at('15:06'));
  await processReminder(date,missing,send,at('15:35'));
  await processReminder(date,missing,send,at('15:36'));
  assert.equal(messages.length,3);
  assert.equal(messages[0][1].inline_keyboard[0][0].callback_data,'rem:done:'+date);
  reminderAction('done','2026-12-08',at('16:06'));
  assert.ok(!dayState(date).confirmed);
  reminderAction('done',date,at('16:07'));
  await processReminder(date,missing,send,at('17:00'));
  assert.equal(messages.length,3);
  assert.ok(JSON.parse(fs.readFileSync('.reminders.json')).confirmed);
  for (const now of [new Date('2026-12-12T15:00:00+07:00'),new Date('2026-12-10T18:00:00+07:00')]) {
    await processReminder(todayWIB(now),missing,send,now);
  }
  assert.equal(messages.length,3);
}));

test('API failure is reported once; portal submission stops later reminders', isolatedDay(async () => {
  const messages = [];
  const send = async body => messages.push(body);
  await processReminder(date,unknown,send,at('15:00'));
  await processReminder(date,unknown,send,at('15:01'));
  assert.equal(messages.length,1);
  assert.match(messages[0],/belum bisa cek/);
  await processReminder(date,{kind:'record',status:'PRESENT',approval:'SUBMITTED'},send,at('15:02'));
  await processReminder(date,missing,send,at('16:00'));
  assert.equal(messages.length,1);
  assert.ok(dayState(date).portalDone);
}));

test('questions and negation never match a quick confirmation; Hermes receives bounded plain text', async t => {
  assert.equal(simpleIntent('udah absen belum?'),'check');
  assert.equal(simpleIntent('aku udah absen belum?'),'check');
  assert.equal(simpleIntent('belum absen'),null);
  assert.equal(simpleIntent('udah tadi kok'),'done');
  assert.equal(simpleIntent('nanti setengah jam lagi'),'later');
  assert.equal(simpleIntent('ingetin setengah jam lagi'),'later');
  t.mock.method(axios,'post',async (_url,body) => {
    assert.equal(body.messages[1].content,'tolong periksa kehadiranku');
    return {data:{choices:[{message:{content:'check'}}]}};
  });
  process.env.HERMES_API_KEY='fixture';
  try {
    assert.equal(await hermesIntent('tolong periksa kehadiranku'),'check');
    assert.equal(await hermesIntent('cookie=fixture'),null);
    assert.equal(axios.post.mock.calls.length,1);
  } finally { delete process.env.HERMES_API_KEY; }
});

test('hermesIntent normalizes boundary punctuation and handles provider errors safely', async t => {
  const outputs = [
    { data: { choices: [{ message: { content: ' Check. ' } }] } },
    { data: { choices: [{ message: { content: '**done**' } }] } },
    { data: { choices: [{ message: { content: 'OpenRouter rejected your API key' } }] } },
    { data: { choices: [{ message: { content: 'check or done' } }] } },
  ];
  let idx = 0;
  t.mock.method(axios, 'post', async () => {
    if (idx >= outputs.length) throw new Error('ECONNREFUSED');
    return outputs[idx++];
  });
  process.env.HERMES_API_KEY = 'fixture';
  try {
    assert.equal(await hermesIntent('cek dong'), 'check');
    assert.equal(await hermesIntent('sudah beres'), 'done');
    assert.equal(await hermesIntent('tes error text'), null);
    assert.equal(await hermesIntent('ambigu'), null);
    assert.equal(await hermesIntent('server mati'), null);
  } finally {
    delete process.env.HERMES_API_KEY;
  }
});

test('hermesReply answers free-form plain chat and ignores provider error banners or secrets', async t => {
  const outputs = [
    { data: { choices: [{ message: { content: '  Halo! Ada yang bisa aku bantu?  ' } }] } },
    { data: { choices: [{ message: { content: 'OpenRouter rejected your API key' } }] } },
  ];
  let idx = 0;
  t.mock.method(axios, 'post', async () => {
    if (idx >= outputs.length) throw new Error('ECONNREFUSED');
    return outputs[idx++];
  });
  process.env.HERMES_API_KEY = 'fixture';
  try {
    assert.equal(await hermesReply('halo'), 'Halo! Ada yang bisa aku bantu?');
    assert.equal(await hermesReply('token=secret'), null);
    assert.equal(await hermesReply('tes banner'), null);
    assert.equal(await hermesReply('offline'), null);
  } finally {
    delete process.env.HERMES_API_KEY;
  }
});

test('the Telegram handler respects callback dates, delayed replies, and checks portal on done', isolatedDay(async () => {
  const replies=[];
  let portal = missing;
  const base={now:at('15:00'),send:async msg=>replies.push(msg),checkPortal:async ()=>portal};
  await handleReminderMessage({...base,callback:true,text:'rem:done:2026-12-08'});
  await handleReminderMessage({...base,text:'udah absen',message:{date:Date.parse('2026-12-08T15:00:00+07:00')/1000}});
  assert.ok(!dayState(date).confirmed);

  await handleReminderMessage({...base,callback:true,text:'rem:done:'+date});
  assert.ok(dayState(date).confirmed);
  assert.ok(!dayState(date).portalDone);
  assert.match(replies[2], /belum muncul/);

  portal = { kind: 'record', status: 'PRESENT', approval: 'SUBMITTED', createdAt: '2026-12-09T08:00:00Z' };
  await handleReminderMessage({...base,callback:true,text:'rem:done:'+date});
  assert.ok(dayState(date).portalDone);
  assert.match(replies[3], /sudah tercatat di portal/);
}));

test('normalizeJwt and verifyAccessToken reject non-JWT strings and verify against portal', async t => {
  assert.equal(normalizeJwt('not-a-jwt-392-chars'), null);
  assert.equal(normalizeJwt('Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig'), 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig');

  const formatFail = await verifyAccessToken('opaque_cookie_string');
  assert.deepEqual(formatFail, { valid: false, reason: 'format' });

  const prevParticipant = process.env.PARTICIPANT_ID;
  process.env.PARTICIPANT_ID = 'p-test';
  let mode = 'ok';
  t.mock.method(axios, 'get', async () => {
    if (mode === '401') {
      const err = new Error('401');
      err.response = { status: 401, data: { message: 'Sesi tidak valid' } };
      throw err;
    }
    if (mode === '502') {
      const err = new Error('502');
      err.response = { status: 502, data: { message: 'Upstream down' } };
      throw err;
    }
    return { status: 200, data: { data: [] } };
  });

  try {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig';
    assert.equal((await verifyAccessToken('Bearer ' + jwt)).valid, true);
    mode = '401';
    const rejected = await verifyAccessToken(jwt);
    assert.equal(rejected.valid, false);
    assert.equal(rejected.status, 401);
    mode = '502';
    const unknownRes = await verifyAccessToken(jwt);
    assert.equal(unknownRes.valid, null);
    assert.equal(unknownRes.status, 502);
  } finally {
    if (prevParticipant === undefined) delete process.env.PARTICIPANT_ID;
    else process.env.PARTICIPANT_ID = prevParticipant;
  }
});
