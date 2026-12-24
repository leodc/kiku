import assert from 'node:assert/strict';
import test from 'node:test';
import { containsSecret, redactPartial, redactSecrets } from '../extension/lib/secrets.js';

const sample = 'sk-' + 'proj-synthetic_sample';
const key = 'configured.offline';

test('recognizes credential-shaped strings next to Japanese and repeated literal keys', () => {
  const text = '鍵' + sample + 'です。' + key + ' ' + key + ' ' + 'ek_' + 'synthetic_example';
  assert.equal(containsSecret(text), true);
  assert.equal(redactSecrets(text, ' ' + key + ' '), '鍵[redacted]です。[redacted] [redacted] [redacted]');
  assert.equal(containsSecret('token=' + key, key), true);
  assert.equal(containsSecret('token=' + key), false);
  assert.equal(containsSecret('configured-offline', key), false);
});

test('leaves ordinary words, ticket identifiers and short fixtures untouched', () => {
  for (const text of ['task-1234567890123456', 'mask-recommendation', 'QA-123', 'sk-12', 'private', '', null]) {
    assert.equal(containsSecret(text, 'private'), false);
    assert.equal(redactSecrets(text, 'private'), text);
  }
});

test('checks each accumulated preview before a probable key reaches full length', () => {
  for (const value of [sample, key]) {
    for (let length = 3; length < value.length; length++) {
      const partial = value.slice(0, length);
      assert.ok(!redactPartial('鍵 ' + partial, key).includes(partial));
    }
    assert.equal(redactPartial('鍵 ' + value, key), '鍵 [redacted]');
  }
  assert.equal(redactPartial('task-planning', key), 'task-planning');
  assert.equal(redactPartial('gracias', sample), 'gracias');
});
