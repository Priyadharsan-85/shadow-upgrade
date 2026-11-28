import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRedactor, isSensitiveKey, looksLikeSecret, passesLuhn, splitWords } from '../src/redact';
import { encode } from '../src/serialize';

describe('redaction', () => {
  it('splits keys into words', () => {
    assert.deepEqual(splitWords('apiKey'), ['api', 'key']);
    assert.deepEqual(splitWords('API_KEY'), ['api', 'key']);
    assert.deepEqual(splitWords('X-Auth-Token'), ['x', 'auth', 'token']);
    assert.deepEqual(splitWords('HTTPHeader'), ['http', 'header']);
  });

  it('detects sensitive keys by whole words', () => {
    for (const key of ['password', 'userPassword', 'csrfToken', 'api_key', 'Authorization', 'sessionId', 'client_secret', 'cardNumber']) {
      assert.equal(isSensitiveKey(key), true, key);
    }
    for (const key of ['author', 'tokenizer', 'keyboard', 'rapiKey', 'spinner', 'name', 'date']) {
      assert.equal(isSensitiveKey(key), false, key);
    }
  });

  it('detects well-known secret formats inside strings', () => {
    const samples = [
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlX2hlcmU',
      'AKIAIOSFODNN7EXAMPLE',
      `token=ghp_${'a'.repeat(36)}`,
      'Bearer abcdefghijklmnop',
      'postgres://admin:hunter2@db.internal:5432/app',
      '-----BEGIN RSA PRIVATE KEY-----',
      'card 4111 1111 1111 1111',
    ];
    for (const sample of samples) assert.equal(looksLikeSecret(sample), true, sample);
  });

  it('leaves ordinary strings alone', () => {
    for (const sample of ['hello world', '2026-12-05', 'order #12345678', 'https://example.com/page', '1234567890123']) {
      assert.equal(looksLikeSecret(sample), false, sample);
    }
  });

  it('validates card numbers with the Luhn checksum', () => {
    assert.equal(passesLuhn('4111111111111111'), true);
    assert.equal(passesLuhn('4111111111111112'), false);
  });

  it('plugs into the encoder', () => {
    const redactor = createRedactor();
    const result = encode({ user: 'priya', password: 'hunter2', note: 'Bearer abcdefghijklmnop' }, { redactor });
    assert.deepEqual(result.value, {
      $t: 'object',
      v: { user: 'priya', password: { $t: 'redacted' }, note: { $t: 'redacted' } },
    });
    assert.equal(result.flags.redacted, true);
  });

  it('supports extra keys, phrases and patterns', () => {
    const redactor = createRedactor({ extraKeys: ['aadhaar', 'pan number'], extraPatterns: [/^EMP-\d{6}$/] });
    assert.ok(redactor);
    assert.equal(redactor.key('aadhaarNo'), true);
    assert.equal(redactor.key('panNumber'), true);
    assert.equal(redactor.key('phoneNumber'), false);
    assert.equal(redactor.value('EMP-123456'), true);
  });

  it('can be disabled', () => {
    assert.equal(createRedactor({ disabled: true }), undefined);
  });
});
