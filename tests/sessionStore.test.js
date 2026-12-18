import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import axios from 'axios';
import { mergeCookies, saveSession, getSession, refreshAccessToken, getRefreshStatus, resetRefreshCooldown } from '../sessionStore.js';

function withIsolatedDir(fn) {
  return async () => {
    const original = process.cwd();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-test-'));
    try {
      process.chdir(dir);
      await fn(dir);
    } finally {
      process.chdir(original);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('mergeCookies preserves existing cookies and updates or deletes targeted cookies', () => {
  const existing = 'cf_clearance=cf123; acw_tc=old; monev_refresh_token=ref1';
  const merged = mergeCookies(existing, [
    'acw_tc=new_acw; Path=/; HttpOnly',
    'cf_clearance=; Max-Age=0; Path=/',
  ]);
  assert.equal(merged, 'acw_tc=new_acw; monev_refresh_token=ref1');

  const rotated = mergeCookies(existing, ['monev_refresh_token=ref2; HttpOnly; Secure']);
  assert.equal(rotated, 'cf_clearance=cf123; acw_tc=old; monev_refresh_token=ref2');
});

test('refreshAccessToken merges cookies, updates .env safely, and enforces cooldown after failure', async t => {
  await withIsolatedDir(async () => {
    fs.writeFileSync('.env', 'AUTH_TOKEN=old\nCOOKIE=old\n', 'utf8');
    resetRefreshCooldown();

    let mode = 'success';
    t.mock.method(axios, 'post', async () => {
      if (mode === 'fail') {
        const err = new Error('upstream 502');
        err.response = { status: 502, data: { error_code: 'SSO_UPSTREAM_UNAVAILABLE', message: 'down' } };
        throw err;
      }
      return {
        status: 200,
        data: { access_token: 'tok$new' },
        headers: { 'set-cookie': ['acw_tc=fresh_acw; Path=/'] },
      };
    });

    const ok = await refreshAccessToken('cf_clearance=cf1; monev_refresh_token=ref1', { force: true });
    assert.equal(ok.token, 'tok$new');
    assert.equal(ok.cookie, 'cf_clearance=cf1; monev_refresh_token=ref1; acw_tc=fresh_acw');

    const envText = fs.readFileSync('.env', 'utf8');
    assert.match(envText, /^AUTH_TOKEN=tok\$new$/m);
    assert.match(envText, /^COOKIE=cf_clearance=cf1; monev_refresh_token=ref1; acw_tc=fresh_acw$/m);
    assert.equal((await getSession()).token, 'tok$new');

    mode = 'fail';
    const fail1 = await refreshAccessToken(ok.cookie, { force: true });
    assert.equal(fail1, null);
    assert.equal(getRefreshStatus().lastError.status, 502);

    const callsAfterFail1 = axios.post.mock.calls.length;
    const skipped = await refreshAccessToken(ok.cookie);
    assert.equal(skipped, null);
    assert.equal(axios.post.mock.calls.length, callsAfterFail1);

    await saveSession({ cookie: 'monev_refresh_token=ref_fresh' });
    mode = 'success';
    const afterCookieUpdate = await refreshAccessToken('monev_refresh_token=ref_fresh');
    assert.equal(afterCookieUpdate.token, 'tok$new');
  })();
});
