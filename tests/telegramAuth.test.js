import test from 'node:test';
import assert from 'node:assert/strict';
import { isAuthorizedTelegramMessage } from '../telegramAuth.js';

test('only the configured owner in a private chat is allowed', () => {
  const owner = { chat: { id: 123, type: 'private' }, from: { id: 123 } };
  assert.equal(isAuthorizedTelegramMessage(owner, '123'), true);
  assert.equal(isAuthorizedTelegramMessage(owner, ''), false);
  assert.equal(isAuthorizedTelegramMessage({ ...owner, from: { id: 456 } }, '123'), false);
  assert.equal(isAuthorizedTelegramMessage({ ...owner, chat: { id: 456, type: 'private' } }, '123'), false);
  assert.equal(isAuthorizedTelegramMessage({ ...owner, chat: { id: 123, type: 'group' } }, '123'), false);
  assert.equal(isAuthorizedTelegramMessage(null, '123'), false);
});
